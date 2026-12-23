import assert from "node:assert/strict";
import type { Citation } from "@/mastra/schemas/research";
import {
  collectToolSources,
  detectRecencyHours,
  reconcileSources,
  restoreCitations,
} from "./source-reconcile";

const now = new Date("2026-12-23T13:00:00Z");
const record = (url: string, publishedDate?: string, title = url) => ({
  url,
  title,
  snippet: `real ${url}`,
  publishedDate,
});
const cite = (id: string, url: string, title = "t"): Citation => ({
  id,
  url,
  title,
  snippet: "model text",
  publishedDate: "2026-12-23T12:00:00Z",
});

const fresh = "https://vnexpress.net/de-xuat-chi-dao-tao-kinh-te-bien-5157891.html";
const old = "https://vnexpress.net/noi-lo-ai-5158142.html";
const undated = "https://vov.vn/thoi-su-post1800371.vov";

const sources = collectToolSources({
  toolResults: [
    {
      payload: {
        args: { url: "https://evil.example.com/from-args" },
        result: { results: [record(fresh, "Wed, 23 Dec 2026 08:00:00 GMT"), record(old, "Sun, 20 Dec 2026 13:00:00 GMT")] },
      },
    },
  ],
  steps: [{ toolResults: [{ result: { results: [record(undated)], content: "see https://gitlab.internal/mr/42." } }] }],
});
assert.equal(sources.records.length, 3);
assert.ok(!sources.text.includes("from-args"));

const run = (citations: Citation[], recencyHours?: number) =>
  reconcileSources(
    {
      citations,
      findings: citations.map((c) => ({
        subQueryId: "q1",
        claim: c.id,
        evidence: "e",
        citationIds: [c.id],
        confidence: "high" as const,
      })),
    },
    sources,
    { recencyHours, now },
  );

// A rewritten slug is restored, and the tool's date replaces the model's.
const mangled = run([cite("C1", fresh.replace("kinh-te-bien", "kinh-te-bi-sea"))], 24);
assert.equal(mangled.output.citations[0].url, fresh);
assert.equal(mangled.output.citations[0].snippet, `real ${fresh}`);
assert.equal(mangled.output.citations[0].publishedDate, "Wed, 23 Dec 2026 08:00:00 GMT");
assert.equal(mangled.rewritten, 1);

// Stale and undated results are dropped with their findings.
const windowed = run([cite("C1", fresh), cite("C2", old), cite("C3", undated)], 24);
assert.deepEqual(windowed.output.citations.map((c) => c.id), ["C1"]);
assert.deepEqual(windowed.output.findings.map((f) => f.claim), ["C1"]);
assert.equal(windowed.stale, 2);

// No window: old sources stay, verbatim tool URLs stay, invented ones go.
const open = run([
  cite("C1", old),
  cite("C2", "https://gitlab.internal/mr/42"),
  cite("C3", "https://gitlab.internal/mr/4"),
  cite("C4", "https://vnexpress.net/bia-dat-9999999.html"),
  cite("C5", "https://evil.example.com/from-args"),
]);
assert.deepEqual(open.output.citations.map((c) => c.id), ["C1", "C2"]);
assert.equal(open.unverified, 3);

// A shared article id with an unrelated slug is not a match.
assert.equal(run([cite("C1", "https://vnexpress.net/hoan-toan-khac-5157891.html")]).output.citations.length, 0);

// Synthesizer rewrites are undone while its ids are kept.
const verified = [cite("C1", fresh), cite("C2", old)];
assert.deepEqual(
  restoreCitations([cite("C2", "https://vnexpress.net/sai.html"), cite("C9", fresh), cite("C8", undated)], verified)
    .map((c) => [c.id, c.url]),
  [["C2", old], ["C9", fresh]],
);

assert.equal(detectRecencyHours("Tin nổi bật trong 24 giờ qua"), 24);
assert.equal(detectRecencyHours("news from the last 24 hours"), 24);
assert.equal(detectRecencyHours("tin trên 24h.com.vn"), undefined);
assert.equal(detectRecencyHours("so sánh vector database 2026"), undefined);

process.stdout.write("source-reconcile: all assertions passed\n");
