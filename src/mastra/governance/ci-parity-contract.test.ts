import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const repoRoot = process.cwd();
const pkgPath = path.join(repoRoot, "package.json");
const ciPath = path.join(repoRoot, ".github", "workflows", "ci.yml");

const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
  scripts: Record<string, string>;
};
const ciYml = fs.readFileSync(ciPath, "utf8");

function expandNpmRunRefs(scriptName: string, seen = new Set<string>()): Set<string> {
  if (seen.has(scriptName)) return new Set();
  seen.add(scriptName);
  const covered = new Set<string>([scriptName]);
  const cmd = pkg.scripts[scriptName];
  if (!cmd) return covered;
  for (const match of cmd.matchAll(/npm\s+run\s+([a-zA-Z0-9:_-]+)/g)) {
    const child = match[1];
    for (const item of expandNpmRunRefs(child, seen)) {
      covered.add(item);
    }
  }
  return covered;
}

const ciDirectScripts = new Set<string>();
for (const line of ciYml.split(/\r?\n/)) {
  const m = line.match(/^\s*-\s*run:\s*npm\s+run\s+([a-zA-Z0-9:_-]+)/);
  if (m) ciDirectScripts.add(m[1]);
}

const ciCoveredScripts = new Set<string>();
for (const script of ciDirectScripts) {
  for (const item of expandNpmRunRefs(script)) {
    ciCoveredScripts.add(item);
  }
}

const allTestScripts = Object.keys(pkg.scripts).filter((k) => k.startsWith("test:"));
const missingFromCi = allTestScripts.filter((k) => !ciCoveredScripts.has(k));

console.log("=== CI Test Parity Contract Test ===");
assert.equal(
  missingFromCi.length,
  0,
  `package.json test:* scripts missing from .github/workflows/ci.yml: ${missingFromCi.join(", ")}`,
);
console.log(
  `PASS | 100% (${allTestScripts.length}/${allTestScripts.length}) package.json test:* scripts are covered by blocking CI`,
);

assert.equal(
  /continue-on-error\s*:\s*true|allow_failure\s*:\s*true/i.test(ciYml),
  false,
  "CI workflow must not allow failures on verification gates",
);
console.log("PASS | CI workflow contains no continue-on-error / allow_failure bypasses");

function collectTestFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTestFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith(".test.ts")) {
      results.push(path.relative(repoRoot, fullPath).replace(/\\/g, "/"));
    }
  }
  return results;
}

const ciExecutedTestFiles = new Set<string>();
for (const script of ciCoveredScripts) {
  const cmd = pkg.scripts[script];
  if (!cmd) continue;
  for (const match of cmd.matchAll(/\btsx\s+([^\s&|;]+\.test\.ts)\b/g)) {
    ciExecutedTestFiles.add(match[1].replace(/\\/g, "/").replace(/^\.\//, ""));
  }
}

const allTestFiles = collectTestFiles(path.join(repoRoot, "src")).sort();
const orphanTestFiles = allTestFiles.filter((file) => !ciExecutedTestFiles.has(file));

assert.equal(
  orphanTestFiles.length,
  0,
  `Orphan src/**/*.test.ts files not executed by .github/workflows/ci.yml: ${orphanTestFiles.join(", ")}`,
);
console.log(
  `PASS | 100% (${allTestFiles.length}/${allTestFiles.length}) src/**/*.test.ts files are executed by blocking CI`,
);
console.log("Summary: 3/3 CI parity contract tests passed.");
