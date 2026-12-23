const BLOCKED_METADATA_HOSTS = new Set([
  "169.254.169.254",
  "169.254.170.2",
  "100.100.100.200",
  "metadata.google.internal",
  "metadata.goog",
  "metadata.internal",
  "fd00:ec2::254",
]);

function normalizeHost(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "").trim().toLowerCase().replace(/\.+$/, "");
}

function parseIpv4Octets(host: string): [number, number, number, number] | null {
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

function isLinkLocalIpv4(octets: [number, number, number, number]): boolean {
  return octets[0] === 169 && octets[1] === 254;
}

function isLoopbackOrPrivateIpv4(octets: [number, number, number, number]): boolean {
  const [a, b] = octets;
  if (a === 127) return true; // Loopback
  if (a === 10) return true; // RFC1918
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

function isBlockedMetadataHost(host: string): boolean {
  if (BLOCKED_METADATA_HOSTS.has(host)) return true;
  if (host.startsWith("fe80:")) return true; // IPv6 link-local
  if (host.startsWith("::ffff:")) {
    const mapped = parseIpv4Octets(host.slice("::ffff:".length));
    if (mapped && isLinkLocalIpv4(mapped)) return true;
  }
  const v4 = parseIpv4Octets(host);
  if (v4 && isLinkLocalIpv4(v4)) return true;
  return false;
}

function isLoopbackOrPrivateHost(host: string): boolean {
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "::1" || host === "::") return true;
  if (host.startsWith("fc") || host.startsWith("fd")) return true; // IPv6 ULA
  if (host.startsWith("::ffff:")) {
    const mapped = parseIpv4Octets(host.slice("::ffff:".length));
    if (mapped && isLoopbackOrPrivateIpv4(mapped)) return true;
  }
  const v4 = parseIpv4Octets(host);
  if (v4 && isLoopbackOrPrivateIpv4(v4)) return true;
  return false;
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
 * - Cloud metadata and link-local hosts (169.254.0.0/16, fe80::/10,
 *   metadata.google.internal, fd00:ec2::254, etc.) are ALWAYS blocked.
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

  if (isBlockedMetadataHost(host)) {
    return {
      ok: false,
      reason: "ssrf_blocked",
      error: "Base URL target is blocked (cloud metadata / link-local address).",
    };
  }

  if (!options?.allowLocal && isLoopbackOrPrivateHost(host)) {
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
