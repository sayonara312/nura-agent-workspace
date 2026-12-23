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
console.log("Summary: 2/2 CI parity contract tests passed.");
