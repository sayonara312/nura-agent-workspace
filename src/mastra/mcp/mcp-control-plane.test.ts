import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listMcpPlatformCatalog } from "@/mastra/mcp/catalog";
import {
  summarizeMcpProvenance,
  validateMcpRegistrationEntry,
} from "@/mastra/mcp/control-access";
import {
  MCP_PLATFORMS,
  REDACTED_SECRET_PLACEHOLDER,
  classifyToolRisk,
  createMcpServer,
  deleteMcpServer,
  exportRedactedMcpConfig,
  importMcpConfig,
  invokeMcpToolSafe,
  listMcpServerSummaries,
  loadMcpRegistryConfig,
  probeMcpServerDraft,
  resetMcpHealthMetrics,
  setMcpToolPolicy,
  updateMcpServer,
  validateMcpHttpUrl,
} from "@/mastra/mcp/registry";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nura-mcp-cp-test-"));
const tempMcpPath = path.join(tempDir, "mcp.servers.json");
process.env.MCP_CONFIG_PATH = tempMcpPath;

async function main() {
  let passed = 0;
  let failed = 0;

  async function check(name: string, fn: () => void | Promise<void>) {
    try {
      await fn();
      passed += 1;
      process.stdout.write(`PASS | ${name}\n`);
    } catch (err) {
      failed += 1;
      const msg = err instanceof Error ? err.message : String(err);
      process.stdout.write(`FAIL | ${name} -> ${msg}\n`);
    }
  }

  process.stdout.write("\n=== Nura MCP Control Plane Contract Tests ===\n");

  await check("catalog templates cover all 9 platforms and never pollute empty registry", () => {
    const catalog = listMcpPlatformCatalog();
    assert.ok(catalog.length >= 10);
    const platforms = new Set(catalog.map((t) => t.platform));
    for (const p of MCP_PLATFORMS) {
      assert.ok(platforms.has(p), `Missing catalog template for platform: ${p}`);
    }
    const empty = loadMcpRegistryConfig();
    assert.equal(empty.sourcePath, null);
    assert.deepEqual(empty.servers, {});
  });

  await check("validateMcpHttpUrl blocks unsafe schemes and cloud metadata SSRF targets", () => {
    const blocked = [
      "file:///etc/passwd",
      "ftp://example.com/mcp",
      "javascript:alert(1)",
      "data:text/plain,hello",
      "http://169.254.169.254/latest/meta-data/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://0.0.0.0:8080/mcp",
      "http://[fe80::1]/mcp",
    ];
    for (const url of blocked) {
      assert.throws(() => validateMcpHttpUrl(url), `Expected SSRF block for ${url}`);
    }

    assert.ok(validateMcpHttpUrl("https://mcp.notion.com/mcp"));
    assert.ok(validateMcpUrlOrPlaceholder("http://localhost:3001/mcp"));
    assert.equal(validateMcpHttpUrl("${CUSTOM_MCP_URL}"), null);
  });

  await check("classifyToolRisk accurately classifies read, write, and delete tools", () => {
    assert.equal(classifyToolRisk("list_channels", "List workspace channels"), "read");
    assert.equal(classifyToolRisk("get_merge_request", "Fetch MR details"), "read");
    assert.equal(classifyToolRisk("post_message", "Send a reply to a thread"), "write");
    assert.equal(classifyToolRisk("update_issue", "Modify ticket title"), "write");
    assert.equal(classifyToolRisk("delete_branch", "Remove git branch"), "delete");
    assert.equal(classifyToolRisk("drop_table", "Permanently destroy table"), "delete");
  });

  await check("CRUD + tool policy + redacted export + secret-preserving import", () => {
    resetMcpHealthMetrics();
    const literalSecret = "Bearer sk-MCPLITERALSECRET9876543210";

    const created = createMcpServer("notion_test", {
      label: "Notion Test",
      platform: "notion",
      transport: "http",
      url: "https://mcp.notion.com/mcp",
      enabled: true,
      headers: {
        Authorization: literalSecret,
        "X-Env-Ref": "Bearer ${NOTION_API_KEY}",
      },
    });
    assert.equal(created.id, "notion_test");
    assert.equal(created.platform, "notion");
    assert.ok(created.missingEnvVars.includes("NOTION_API_KEY"));
    assert.ok(!JSON.stringify(created).includes(literalSecret));

    // Duplicate ID rejected
    assert.throws(() =>
      createMcpServer("notion_test", {
        label: "Dup",
        platform: "notion",
        transport: "http",
        url: "https://mcp.notion.com/mcp",
        enabled: false,
      }),
    );

    // Export redacts literal secrets, keeps ${ENV_VAR} placeholders
    const exported = exportRedactedMcpConfig();
    const expServer = exported.servers.notion_test;
    assert.equal(expServer.transport, "http");
    assert.equal(expServer.headers?.Authorization, REDACTED_SECRET_PLACEHOLDER);
    assert.equal(expServer.headers?.["X-Env-Ref"], "Bearer ${NOTION_API_KEY}");

    // Update with __REDACTED__ keeps existing secret
    updateMcpServer("notion_test", {
      label: "Notion Renamed",
      headers: {
        Authorization: REDACTED_SECRET_PLACEHOLDER,
        "X-Env-Ref": "Bearer ${NOTION_API_KEY}",
      },
    });
    const rawAfterUpdate = loadMcpRegistryConfig();
    assert.equal(
      rawAfterUpdate.servers.notion_test.transport === "http" &&
        rawAfterUpdate.servers.notion_test.headers?.Authorization,
      literalSecret,
    );

    // Import with __REDACTED__ preserves existing secret and adds a second server
    const importRes = importMcpConfig(
      {
        servers: {
          notion_test: {
            label: "Notion Imported",
            platform: "notion",
            transport: "http",
            url: "https://mcp.notion.com/mcp",
            enabled: true,
            headers: {
              Authorization: REDACTED_SECRET_PLACEHOLDER,
            },
          },
          slack_test: {
            label: "Slack Test",
            platform: "slack",
            transport: "stdio",
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-slack"],
            enabled: false,
            env: {
              SLACK_BOT_TOKEN: "${SLACK_BOT_TOKEN}",
            },
          },
        },
      },
      { merge: true },
    );
    assert.equal(importRes.importedCount, 2);
    const rawAfterImport = loadMcpRegistryConfig();
    assert.equal(
      rawAfterImport.servers.notion_test.transport === "http" &&
        rawAfterImport.servers.notion_test.headers?.Authorization,
      literalSecret,
    );

    // Tool policy persists
    const withPolicy = setMcpToolPolicy("notion_test", "delete_page", {
      enabled: false,
      requireApproval: true,
    });
    assert.deepEqual(withPolicy.toolPolicies.delete_page, {
      enabled: false,
      requireApproval: true,
    });

    // Summary never leaks raw secrets
    const summary = listMcpServerSummaries();
    assert.ok(!JSON.stringify(summary).includes(literalSecret));

    // Cleanup Slack server
    const delSlack = deleteMcpServer("slack_test");
    assert.equal(delSlack.deleted, true);
  });

  await check("probeMcpServerDraft fails safely on SSRF URL and missing env vars", async () => {
    const ssrfProbe = await probeMcpServerDraft({
      label: "SSRF Probe",
      platform: "custom",
      transport: "http",
      url: "http://169.254.169.254/latest/meta-data/",
      enabled: false,
    });
    assert.equal(ssrfProbe.ok, false);
    assert.ok(ssrfProbe.error?.includes("Invalid") || ssrfProbe.error?.includes("SSRF"));

    const missingEnvProbe = await probeMcpServerDraft({
      label: "Missing Env",
      platform: "linear",
      transport: "http",
      url: "https://mcp.linear.app/mcp",
      enabled: false,
      headers: { Authorization: "Bearer ${DEFINITELY_MISSING_MCP_TOKEN_XYZ}" },
    });
    assert.equal(missingEnvProbe.ok, false);
    assert.deepEqual(missingEnvProbe.missingEnvVars, ["DEFINITELY_MISSING_MCP_TOKEN_XYZ"]);
  });

  await check("invokeMcpToolSafe blocks disabled tool policy and returns health status", async () => {
    const res = await invokeMcpToolSafe("notion_test", "delete_page", {});
    assert.equal(res.ok, false);
    assert.equal(res.isError, true);
    assert.ok(res.error?.includes("disabled"));

    // Clean up test server
    deleteMcpServer("notion_test");
  });

  await check("ASI04 blocks credentialed/malformed URLs, unsafe STDIO commands, bad pins without leaking secrets", () => {
    const urlSecret = "sk-mcp-url-sentinel-9876543210abcd";
    const validHash = `sha256:${"a".repeat(64)}`;

    // Embedded credentials in HTTP URL must fail closed without echoing the secret.
    assert.throws(
      () => validateMcpHttpUrl(`https://bot:${urlSecret}@mcp.example.com/mcp`),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        return msg.includes("embedded credentials") && !msg.includes(urlSecret);
      },
    );

    // Malformed URL with secret in query must not leak the secret in the error.
    assert.throws(
      () => validateMcpHttpUrl(`not-a-url?token=${urlSecret}`),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        return msg.includes("Invalid MCP HTTP URL") && !msg.includes(urlSecret);
      },
    );

    // Registration boundary helper returns error without leaking secret.
    const regErr = validateMcpRegistrationEntry({
      label: "Cred URL",
      platform: "custom",
      transport: "http",
      enabled: false,
      url: `https://bot:${urlSecret}@mcp.example.com/mcp`,
    });
    assert.ok(regErr && !regErr.includes(urlSecret));

    // Unsafe STDIO command with shell control chars must fail closed.
    for (const badCmd of ["npx; rm -rf /", "node | cat /etc/passwd", "cmd\nwhoami", "sh $(id)"]) {
      assert.throws(() =>
        createMcpServer("bad_stdio_cmd", {
          label: "Bad STDIO",
          platform: "custom",
          transport: "stdio",
          enabled: false,
          command: badCmd,
          args: [],
        }),
      );
    }

    // Invalid version or checksum format must fail closed.
    assert.throws(() =>
      createMcpServer("bad_version", {
        label: "Bad Version",
        platform: "custom",
        transport: "http",
        enabled: false,
        url: "https://mcp.example.com/mcp",
        version: "1.0.0;drop",
      }),
    );
    assert.throws(() =>
      createMcpServer("bad_checksum", {
        label: "Bad Checksum",
        platform: "custom",
        transport: "http",
        enabled: false,
        url: "https://mcp.example.com/mcp",
        checksum: "md5:1234",
      }),
    );

    // Valid pinned metadata is recorded on create and surfaced in summaries & provenance helper.
    const pinned = createMcpServer("pinned_srv", {
      label: "Pinned Server",
      platform: "notion",
      transport: "http",
      enabled: false,
      url: "https://mcp.notion.com/mcp",
      version: "1.4.2",
      checksum: validHash,
    });
    assert.equal(pinned.source, "manual");
    assert.equal(pinned.version, "1.4.2");
    assert.equal(pinned.checksum, validHash);
    assert.deepEqual(
      summarizeMcpProvenance({
        label: "Pinned Server",
        platform: "notion",
        transport: "http",
        enabled: false,
        url: "https://mcp.notion.com/mcp",
        version: "1.4.2",
        checksum: validHash,
      }),
      { source: "manual", version: "1.4.2", hasChecksum: true },
    );

    deleteMcpServer("pinned_srv");
  });

  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Ignore transient cleanup error on Windows.
  }

  process.stdout.write(`\nSummary: ${passed}/${passed + failed} MCP control plane contract tests passed.\n\n`);
  process.exit(failed > 0 ? 1 : 0);
}

function validateMcpUrlOrPlaceholder(url: string) {
  return validateMcpHttpUrl(url);
}

void main();
