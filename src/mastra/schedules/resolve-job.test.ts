import assert from "node:assert/strict";
import {
  expandScheduleQueryTemplate,
  parseScheduleParams,
  validateScheduleTemplate,
} from "./resolve-job";

let passed = 0;

function check(_name: string, fn: () => void) {
  fn();
  passed += 1;
}

check("expands built-in system variables in schedule timezone", () => {
  // 2026-12-25T18:00:00Z is already 2026-12-26 01:00 in Asia/Ho_Chi_Minh (UTC+7)
  const now = new Date("2026-12-25T18:00:00.000Z");
  const out = expandScheduleQueryTemplate(
    "Tin tức từ {{startDate}} đến {{endDate}} ({{timeZone}}, {{runAt}})",
    { timeZone: "Asia/Ho_Chi_Minh", now },
  );
  assert.equal(
    out,
    "Tin tức từ 2026-12-25 đến 2026-12-26 (Asia/Ho_Chi_Minh, 2026-12-25T18:00:00.000Z)",
  );
});

check("merges custom params and allows one-level system var references", () => {
  const now = new Date("2026-12-26T01:00:00.000Z");
  const out = expandScheduleQueryTemplate(
    "[Brief] {{topic}} từ {{from}} đến {{endDate}}",
    {
      timeZone: "UTC",
      now,
      params: {
        topic: "AI & Fintech",
        from: "{{yesterday}}",
        endDate: "2026-12-27",
      },
    },
  );
  assert.equal(out, "[Brief] AI & Fintech từ 2026-12-25 đến 2026-12-27");
});

check("fails closed when any template key is unresolved", () => {
  assert.throws(
    () => expandScheduleQueryTemplate("Chạy {{missingA}} và {{missingB}}"),
    /\{\{missingA\}\}.*\{\{missingB\}\}/,
  );
  const checkRes = validateScheduleTemplate("{{startDate}} {{topic}} {{unknown}}", {
    topic: "AI",
  });
  assert.deepEqual(checkRes, { ok: false, missingKeys: ["unknown"] });
});

check("leaves literal square brackets and plain text untouched", () => {
  const out = expandScheduleQueryTemplate("Tổng hợp [C1] và [C2] hôm nay");
  assert.equal(out, "Tổng hợp [C1] và [C2] hôm nay");
});

check("parseScheduleParams safely ignores malformed JSON and non-strings", () => {
  assert.deepEqual(parseScheduleParams(null), {});
  assert.deepEqual(parseScheduleParams("{bad json"), {});
  assert.deepEqual(
    parseScheduleParams('{"topic":"AI","count":3,"ok":true,"empty":""}'),
    { topic: "AI", empty: "" },
  );
});

check("falls back to UTC on invalid timezone", () => {
  const now = new Date("2026-12-26T01:00:00.000Z");
  const out = expandScheduleQueryTemplate("{{today}} ({{timeZone}})", {
    timeZone: "Invalid/Zone",
    now,
  });
  assert.equal(out, "2026-12-26 (UTC)");
});

console.log(`resolve-job.test.ts: ${passed} passed`);
