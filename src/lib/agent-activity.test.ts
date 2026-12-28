import assert from "node:assert/strict";
import { buildRunActivity } from "./agent-activity";

let passed = 0;

function check(_name: string, fn: () => void) {
  fn();
  passed += 1;
}

check("collapses append-only running+done researcher rows by subQueryId", () => {
  const activity = buildRunActivity({
    id: "run-1",
    status: "completed",
    plan: {
      subQueries: [{ id: "sq1" }, { id: "sq2" }, { id: "sq3" }],
    },
    steps: [
      { stepName: "plan", status: "done" },
      { stepName: "researcher", subQueryId: "sq1", status: "running" },
      { stepName: "researcher", subQueryId: "sq2", status: "running" },
      { stepName: "researcher", subQueryId: "sq3", status: "running" },
      { stepName: "researcher", subQueryId: "sq1", status: "done" },
      { stepName: "researcher", subQueryId: "sq2", status: "done" },
      { stepName: "researcher", subQueryId: "sq3", status: "done" },
      { stepName: "critique", status: "done" },
      { stepName: "synthesize", status: "done" },
    ],
    critique: { score: 95 },
    report: { sections: [{}, {}], citations: [{}, {}] },
  });

  const research = activity.steps.find((s) => s.label === "Tìm kiếm & thu thập nguồn");
  assert.ok(research, "research step should exist");
  assert.equal(research.status, "done");
  assert.equal(research.detail, "3/3 nhánh");
  assert.equal(activity.status, "completed");
});

check("keeps running status during active run when a subQuery is still running", () => {
  const activity = buildRunActivity({
    id: "run-2",
    status: "researching",
    plan: {
      subQueries: [{ id: "sq1" }, { id: "sq2" }, { id: "sq3" }],
    },
    steps: [
      { stepName: "plan", status: "done" },
      { stepName: "researcher", subQueryId: "sq1", status: "running" },
      { stepName: "researcher", subQueryId: "sq1", status: "done" },
      { stepName: "researcher", subQueryId: "sq2", status: "running" },
      { stepName: "researcher", subQueryId: "sq2", status: "done" },
      { stepName: "researcher", subQueryId: "sq3", status: "running" },
    ],
  });

  const research = activity.steps.find((s) => s.label === "Tìm kiếm & thu thập nguồn");
  assert.ok(research);
  assert.equal(research.status, "running");
  assert.equal(research.detail, "2/3 nhánh");
});

check("never leaves steps spinning when run is terminal even with orphaned running row", () => {
  const completed = buildRunActivity({
    id: "run-3",
    status: "completed",
    steps: [
      { stepName: "researcher", subQueryId: "sq1", status: "running" },
    ],
  });
  const research = completed.steps.find((s) => s.label === "Tìm kiếm & thu thập nguồn");
  assert.ok(research);
  assert.equal(research.status, "warn");

  const failed = buildRunActivity({
    id: "run-4",
    status: "failed",
    steps: [
      { stepName: "researcher", subQueryId: "sq1", status: "running" },
    ],
  });
  const failedResearch = failed.steps.find((s) => s.label === "Tìm kiếm & thu thập nguồn");
  assert.ok(failedResearch);
  assert.equal(failedResearch.status, "failed");
});

check("failed row overrides earlier running row for same subQueryId", () => {
  const activity = buildRunActivity({
    id: "run-5",
    status: "completed",
    plan: { subQueries: [{ id: "sq1" }, { id: "sq2" }] },
    steps: [
      { stepName: "researcher", subQueryId: "sq1", status: "running" },
      { stepName: "researcher", subQueryId: "sq1", status: "failed" },
      { stepName: "researcher", subQueryId: "sq2", status: "running" },
      { stepName: "researcher", subQueryId: "sq2", status: "done" },
    ],
  });
  const research = activity.steps.find((s) => s.label === "Tìm kiếm & thu thập nguồn");
  assert.ok(research);
  assert.equal(research.status, "warn");
  assert.equal(research.detail, "1/2 nhánh · 1 lỗi");
});

console.log(`agent-activity.test.ts: ${passed} passed`);
