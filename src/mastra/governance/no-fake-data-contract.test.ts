import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadMcpRegistryConfig } from "@/mastra/mcp/registry";
import { checkLiveResearchReadiness } from "@/mastra/models/credentials";

interface Violation {
  file: string;
  line: number;
  rule: string;
  snippet: string;
}

const BANNED_PATTERNS: ReadonlyArray<{ rule: string; regex: RegExp }> = [
  {
    rule: "no-run-demo-job",
    regex: /\brunDemoJob\b/,
  },
  {
    rule: "no-local-has-live-keys",
    regex: /\bfunction\s+hasLiveKeys\b/,
  },
  {
    rule: "no-runtime-demo-fallback",
    regex: /(?:mode\s*[:=]\s*|:\s*\?|\?\s*[^:\n]+:\s*)["']demo["']|:\s*["']demo["']/,
  },
  {
    rule: "no-simulated-report-copy",
    regex: /Chế độ background worker mô phỏng|chạy nhánh mô phỏng an toàn/,
  },
  {
    rule: "no-example-config-fallback",
    regex: /\.example\.json/,
  },
];

const EXCLUDED_FILES = new Set([
  path.normalize("src/mastra/evals/golden-suite.ts"),
]);

function scanSourceText(relativePath: string, content: string): Violation[] {
  const violations: Violation[] = [];
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*")) continue;

    for (const pattern of BANNED_PATTERNS) {
      if (pattern.regex.test(line)) {
        violations.push({
          file: relativePath,
          line: i + 1,
          rule: pattern.rule,
          snippet: trimmed.slice(0, 120),
        });
      }
    }
  }
  return violations;
}

function collectProductionFiles(rootDir: string, currentDir: string, out: string[]) {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectProductionFiles(rootDir, fullPath, out);
      continue;
    }
    if (!/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name)) continue;
    if (/\.test\.(ts|tsx|js|jsx)$/.test(entry.name)) continue;

    const rel = path.normalize(path.relative(rootDir, fullPath));
    if (EXCLUDED_FILES.has(rel)) continue;
    out.push(fullPath);
  }
}

async function main() {
  const rootDir = process.cwd();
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

  process.stdout.write("\n=== Nura No-Fake-Data Shift-Left Contract Tests ===\n");

  await check("scanner catches synthetic runDemoJob / hasLiveKeys / demo fallback injections", () => {
    const badDemoJob = scanSourceText("src/worker/fake.ts", "async function runDemoJob() {}");
    assert.equal(badDemoJob.some((v) => v.rule === "no-run-demo-job"), true);

    const badHelper = scanSourceText("src/app/api/x/route.ts", "function hasLiveKeys() { return false; }");
    assert.equal(badHelper.some((v) => v.rule === "no-local-has-live-keys"), true);

    const badFallback = scanSourceText("src/app/api/x/route.ts", 'const mode = ok ? "live" : "demo";');
    assert.equal(badFallback.some((v) => v.rule === "no-runtime-demo-fallback"), true);

    const badObj = scanSourceText("src/worker/x.ts", 'emit({ type: "report", mode: "demo" });');
    assert.equal(badObj.some((v) => v.rule === "no-runtime-demo-fallback"), true);

    const badExample = scanSourceText("src/mastra/mcp/registry.ts", 'const p = "mcp.servers.example.json";');
    assert.equal(badExample.some((v) => v.rule === "no-example-config-fallback"), true);

    // Legitimate union type reading legacy DB rows must remain allowed
    const allowedUnion = scanSourceText("src/db/schema.ts", 'mode: text("mode").$type<"live" | "demo">().notNull(),');
    assert.equal(allowedUnion.length, 0);
  });

  await check("production src/ contains zero fake/demo runtime fallbacks", () => {
    const files: string[] = [];
    collectProductionFiles(rootDir, path.join(rootDir, "src"), files);
    assert.ok(files.length > 0, "Expected production source files under src/");

    const allViolations: Violation[] = [];
    for (const fullPath of files) {
      const rel = path.relative(rootDir, fullPath).replace(/\\/g, "/");
      const content = fs.readFileSync(fullPath, "utf8");
      allViolations.push(...scanSourceText(rel, content));
    }

    assert.equal(
      allViolations.length,
      0,
      `Found banned fake/demo runtime patterns:\n${allViolations
        .map((v) => `  - ${v.file}:${v.line} [${v.rule}] ${v.snippet}`)
        .join("\n")}`,
    );
  });

  await check("loadMcpRegistryConfig returns empty registry when config file is absent (no example fallback)", () => {
    const prev = process.env.MCP_CONFIG_PATH;
    const missingPath = path.join(os.tmpdir(), `nura-missing-mcp-${Date.now()}.json`);
    process.env.MCP_CONFIG_PATH = missingPath;
    try {
      const result = loadMcpRegistryConfig();
      assert.equal(result.sourcePath, null);
      assert.deepEqual(result.servers, {});
    } finally {
      if (prev === undefined) delete process.env.MCP_CONFIG_PATH;
      else process.env.MCP_CONFIG_PATH = prev;
    }
  });

  await check("checkLiveResearchReadiness fails closed when credentials are unset (ignores default Ollama URL)", () => {
    const keys = [
      "OPENAI_API_KEY",
      "ANTHROPIC_API_KEY",
      "GOOGLE_API_KEY",
      "OPENROUTER_API_KEY",
      "OLLAMA_BASE_URL",
      "TAVILY_API_KEY",
    ] as const;
    const backup = new Map<string, string | undefined>();
    for (const k of keys) {
      backup.set(k, process.env[k]);
      delete process.env[k];
    }

    try {
      const empty = checkLiveResearchReadiness();
      assert.equal(empty.ready, false);
      assert.equal(empty.hasLlm, false);
      assert.equal(empty.hasSearch, false);
      assert.deepEqual(empty.missing, ["llm_provider", "tavily"]);

      process.env.OPENAI_API_KEY = "sk-test-only";
      const llmOnly = checkLiveResearchReadiness();
      assert.equal(llmOnly.ready, false);
      assert.equal(llmOnly.hasLlm, true);
      assert.equal(llmOnly.hasSearch, false);
      assert.deepEqual(llmOnly.missing, ["tavily"]);

      process.env.TAVILY_API_KEY = "tvly-test-only";
      const ready = checkLiveResearchReadiness();
      assert.equal(ready.ready, true);
      assert.deepEqual(ready.missing, []);
    } finally {
      for (const k of keys) {
        const val = backup.get(k);
        if (val === undefined) delete process.env[k];
        else process.env[k] = val;
      }
    }
  });

  process.stdout.write(`\nSummary: ${passed}/${passed + failed} no-fake-data contract tests passed.\n\n`);
  process.exit(failed > 0 ? 1 : 0);
}

void main();
