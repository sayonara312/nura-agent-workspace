import { runGoldenEvalSuite } from "./golden-suite";

const printLine = (line: string = "") => {
  process.stdout.write(`${line}\n`);
};

const suite = runGoldenEvalSuite();

printLine("\n=== Nura L4 Golden Eval Suite ===");
for (const scenario of suite.scenarios) {
  printLine(
    `${scenario.ok ? "PASS" : "FAIL"} | ${scenario.id} | ${scenario.category.padEnd(16)} | ${scenario.name.padEnd(48)} | ${scenario.detail}`,
  );
}

printLine("\n--- Summary by Category ---");
for (const [cat, stats] of Object.entries(suite.byCategory)) {
  printLine(`${cat.padEnd(18)}: ${stats.pass}/${stats.pass + stats.fail} passed`);
}
printLine();

if (suite.failed > 0) {
  process.stderr.write(
    `Eval suite failed: ${suite.failed}/${suite.total} scenario(s) failed.\n`,
  );
  process.exit(1);
}
printLine(`All ${suite.total} golden eval scenarios passed.\n`);
