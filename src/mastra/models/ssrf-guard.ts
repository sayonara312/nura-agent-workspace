const BLOCKED_METADATA_HOSTS = new Set([
  "169.254.169.254",
  "169.254.170.2",
  "100.100.100.200",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "metadata.internal",
]);

type Ipv4Octets = [number, number, number, number];
/** `blocked` is never reachable; `private` only with `allowLocal`. */
type HostClass = "blocked" | "private" | "public";

function normalizeHost(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "").trim().toLowerCase().replace(/\.+$/, "");
}

function parseIpv4Octets(host: string): Ipv4Octets | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

/** Expands an IPv6 literal (without brackets) into eight 16-bit groups. */
function parseIpv6Groups(host: string): number[] | null {
  if (!host.includes(":")) return null;
  let text = host.split("%")[0];

  const dotted = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) {
    const v4 = parseIpv4Octets(dotted[2]);
    if (!v4) return null;
    const high = ((v4[0] << 8) | v4[1]).toString(16);
    const low = ((v4[2] << 8) | v4[3]).toString(16);
    text = `${dotted[1]}${high}:${low}`;
  }

  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves[1] ? halves[1].split(":") : [];
  const gap = 8 - head.length - tail.length;
  if (halves.length === 1 ? gap !== 0 : gap < 1) return null;

  const groups = [...head, ...Array<string>(gap).fill("0"), ...tail];
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => Number.parseInt(g, 16));
}

function classifyIpv4(octets: Ipv4Octets): HostClass {
  const [a, b] = octets;
  if (a === 169 && b === 254) return "blocked"; // Link-local
  if (a === 0) return "blocked"; // 0.0.0.0/8
  if (BLOCKED_METADATA_HOSTS.has(octets.join("."))) return "blocked";
  if (a === 127) return "private"; // Loopback
  if (a === 10) return "private"; // RFC1918
  if (a === 172 && b >= 16 && b <= 31) return "private"; // RFC1918
  if (a === 192 && b === 168) return "private"; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return "private"; // CGNAT
  return "public";
}

function classifyIpv6(g: number[]): HostClass {
  const zeros = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  if (zeros(0, 7) && g[7] === 0) return "blocked"; // ::
  if (zeros(0, 7) && g[7] === 1) return "private"; // ::1

  // IPv4 embedded in ::ffff:0:0/96, ::/96 or 64:ff9b::/96 follows the IPv4 rules.
  const mapped = zeros(0, 5) && g[5] === 0xffff;
  const compatible = zeros(0, 6);
  const nat64 = g[0] === 0x64 && g[1] === 0xff9b && zeros(2, 6);
  if (mapped || compatible || nat64) {
    return classifyIpv4([g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff]);
  }

  if ((g[0] & 0xffc0) === 0xfe80) return "blocked"; // fe80::/10 link-local
  if (g[0] === 0xfd00 && g[1] === 0x0ec2 && zeros(2, 7) && g[7] === 0x254) {
    return "blocked"; // AWS IPv6 metadata
  }
  if ((g[0] & 0xfe00) === 0xfc00) return "private"; // fc00::/7 ULA
  return "public";
}

function classifyHost(host: string): HostClass {
  const v6 = parseIpv6Groups(host);
  if (v6) return classifyIpv6(v6);
  // A colon that does not parse as IPv6 is not a hostname: fail closed.
  if (host.includes(":")) return "blocked";
  const v4 = parseIpv4Octets(host);
  if (v4) return classifyIpv4(v4);
  if (BLOCKED_METADATA_HOSTS.has(host) || host.endsWith(".metadata.google.internal")) {
    return "blocked";
  }
  if (host === "localhost" || host.endsWith(".localhost")) return "private";
  return "public";
}

export type BaseUrlValidationResult =
  | {
      ok: true;
      url: URL;
      normalized: string;
      origin: string;
    }
  | {
      ok: false;
      reason: "invalid_url" | "unsupported_scheme" | "ssrf_blocked" | "control_chars";
      error: string;
    };

/**
 * Validates provider base URLs against SSRF and unsafe schemes.
 * - Cloud metadata, link-local and unspecified hosts (169.254.0.0/16, fe80::/10,
 *   0.0.0.0/8, ::, metadata.google.internal, fd00:ec2::254) are ALWAYS blocked,
 *   including when the IPv4 address is embedded in an IPv6 literal.
 * - Loopback/RFC1918/ULA private hosts are blocked unless `allowLocal` is true.
 * - Embedded URL credentials (`user:pass@host`) are rejected.
 */
export function validateProviderBaseUrl(
  raw: string,
  options?: { allowLocal?: boolean },
): BaseUrlValidationResult {
  if (/[\r\n\0]/.test(raw)) {
    return {
      ok: false,
      reason: "control_chars",
      error: "Base URL contains invalid control characters.",
    };
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      reason: "invalid_url",
      error: "Base URL must not be empty.",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      reason: "invalid_url",
      error: "Base URL must be a valid http:// or https:// URL.",
    };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      reason: "unsupported_scheme",
      error: "Base URL must use http:// or https:// scheme.",
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      reason: "invalid_url",
      error: "Base URL must not contain embedded credentials.",
    };
  }

  const host = normalizeHost(parsed.hostname);
  if (!host) {
    return {
      ok: false,
      reason: "invalid_url",
      error: "Base URL must specify a valid hostname.",
    };
  }

  const hostClass = classifyHost(host);
  if (hostClass === "blocked") {
    return {
      ok: false,
      reason: "ssrf_blocked",
      error: "Base URL target is blocked (cloud metadata / link-local address).",
    };
  }

  if (!options?.allowLocal && hostClass === "private") {
    return {
      ok: false,
      reason: "ssrf_blocked",
      error: "Base URL target is blocked (private or loopback address not allowed for this provider).",
    };
  }

  return {
    ok: true,
    url: parsed,
    normalized: trimmed.replace(/\/+$/, ""),
    origin: parsed.origin,
  };
}
