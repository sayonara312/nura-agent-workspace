import assert from "node:assert/strict";
import {
  getRolePolicy,
  resolveAllowedMcpServers,
  resolveRoleFromHeaders,
  type AgentRole,
} from "../auth/scopes";
import {
  AGENT_ROLES,
  MODEL_TIERS,
  getDefaultModelRouting,
  getProviderIdFromModel,
  isModelConfigured,
  resolveExecutionChain,
  type ModelRoutingConfig,
} from "../models/config";
import {
  citationSchema,
  critiqueResultSchema,
  researchPlanSchema,
  researchReportSchema,
  researcherOutputSchema,
  type ResearchReport,
} from "../schemas/research";
import { evaluateReport } from "./report-scorer";

/**
 * Deterministic Mulberry32 PRNG so every fuzz failure is 100% reproducible.
 */
function createRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)];
}

const ENV_KEYS = [
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GOOGLE_API_KEY",
  "OPENROUTER_API_KEY",
  "OLLAMA_BASE_URL",
] as const;

function withEnv(
  overrides: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>,
  fn: () => void,
) {
  const snapshot = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) {
    snapshot.set(key, process.env[key]);
    delete process.env[key];
  }
  for (const [key, val] of Object.entries(overrides)) {
    if (val !== undefined) process.env[key] = val;
  }
  try {
    fn();
  } finally {
    for (const key of ENV_KEYS) {
      const prev = snapshot.get(key);
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
    }
  }
}

interface SummaryRow {
  invariant: string;
  cases: number;
  failures: number;
}

const rows: SummaryRow[] = [];

function recordSuite(invariant: string, fn: () => number) {
  const cases = fn();
  rows.push({ invariant, cases, failures: 0 });
  console.log(`PASS | ${invariant} (${cases} cases)`);
}

function makeBaseReport(overrides?: Partial<ResearchReport>): ResearchReport {
  return {
    title: "Kiến trúc Deep Research 2026",
    executiveSummary:
      "Báo cáo tổng hợp bằng chứng đa nguồn với trích dẫn ổn định và kiểm định tự động [C1].",
    sections: [
      {
        heading: "1. Tổng quan",
        bodyMarkdown: "Nội dung đã kiểm chứng từ kho nguồn chuẩn [C1].",
      },
    ],
    keyTakeaways: ["Mọi kết luận phải gắn nguồn thật [C1]."],
    limitations: ["Chưa kiểm tra semantic entailment bằng verifier độc lập."],
    citations: [
      {
        id: "C1",
        title: "Primary Source",
        url: "https://example.com/primary",
        snippet: "Verified snippet supporting the claim.",
      },
    ],
    ...overrides,
  };
}

console.log("\n=== Nura Invariant & Adversarial Fuzz Suite ===");

// ---------------------------------------------------------------------------
// 1. Report Scorer & Citation Integrity (Trap #2)
// ---------------------------------------------------------------------------
recordSuite("citation-integrity-and-dedup", () => {
  const rng = createRng(20261222);
  let cases = 0;

  // Explicit adversarial proofs (must FAIL)
  const hallucinatedInTakeaway = evaluateReport(
    makeBaseReport({
      keyTakeaways: ["Kết luận bịa đặt trong keyTakeaways [C99]."],
    }),
  );
  assert.equal(hallucinatedInTakeaway.verdict, "fail");
  assert.deepEqual(hallucinatedInTakeaway.hallucinatedIds, ["C99"]);
  cases += 1;

  const hallucinatedInLimitation = evaluateReport(
    makeBaseReport({
      limitations: ["Hạn chế chứa mã nguồn giả [C42]."],
    }),
  );
  assert.equal(hallucinatedInLimitation.verdict, "fail");
  assert.deepEqual(hallucinatedInLimitation.hallucinatedIds, ["C42"]);
  cases += 1;

  const groupedAndLowercase = evaluateReport(
    makeBaseReport({
      executiveSummary:
        "Bản tóm tắt có trích dẫn gộp và chữ thường để thử bypass gate [c1, C77].",
    }),
  );
  assert.equal(groupedAndLowercase.verdict, "fail");
  assert.deepEqual(groupedAndLowercase.hallucinatedIds, ["C77"]);
  cases += 1;

  const duplicateCitationIds = evaluateReport(
    makeBaseReport({
      citations: [
        {
          id: "C1",
          title: "First",
          url: "https://example.com/one",
          snippet: "Snippet one.",
        },
        {
          id: "c1",
          title: "Second conflicting ID",
          url: "https://example.com/two",
          snippet: "Snippet two.",
        },
      ],
    }),
  );
  assert.equal(duplicateCitationIds.verdict, "fail");
  assert.deepEqual(duplicateCitationIds.duplicateCitationIds, ["C1"]);
  cases += 1;

  const normalizedUrlDup = evaluateReport(
    makeBaseReport({
      citations: [
        {
          id: "C1",
          title: "Canonical",
          url: "https://example.com/doc",
          snippet: "Canonical source.",
        },
        {
          id: "C2",
          title: "Tracking variant",
          url: "https://EXAMPLE.COM/doc/?utm_source=twitter#section-2",
          snippet: "Same page with noise.",
        },
      ],
    }),
  );
  assert.equal(normalizedUrlDup.duplicateUrls.length, 1);
  cases += 1;

  const invalidAndDupNoDoublePenalty = evaluateReport(
    makeBaseReport({
      citations: [
        { id: "C1", title: "Bad 1", url: "ftp://bad.example/file", snippet: "a" },
        { id: "C2", title: "Bad 2", url: "ftp://bad.example/file", snippet: "b" },
      ],
    }),
  );
  const hygiene = invalidAndDupNoDoublePenalty.metrics.find(
    (m) => m.id === "url_hygiene",
  );
  assert.ok(hygiene && hygiene.score >= 0 && hygiene.score <= 100);
  assert.equal(invalidAndDupNoDoublePenalty.invalidUrls.length, 2);
  assert.equal(invalidAndDupNoDoublePenalty.duplicateUrls.length, 1);
  cases += 1;

  // 300 property-based fuzz cases
  for (let i = 0; i < 300; i++) {
    const sourceCount = 1 + Math.floor(rng() * 5);
    const citations = Array.from({ length: sourceCount }, (_, idx) => ({
      id: `C${idx + 1}`,
      title: `Source ${idx + 1}`,
      url:
        rng() < 0.25 && idx > 0
          ? `https://EXAMPLE.COM/s/1/?utm_medium=social#p${idx}`
          : `https://example.com/s/${idx + 1}`,
      snippet: `Evidence snippet #${idx + 1}`,
    }));

    const injectFake = rng() < 0.5;
    const fakeId = `C${10 + Math.floor(rng() * 90)}`;
    const validRef = `[C${1 + Math.floor(rng() * sourceCount)}]`;
    const slot = pick(rng, ["summary", "section", "takeaway", "limitation"] as const);
    const refToken = injectFake
      ? rng() < 0.5
        ? `[${validRef.slice(1, -1)}, ${fakeId.toLowerCase()}]`
        : `[${fakeId}]`
      : validRef;

    const report = makeBaseReport({
      executiveSummary:
        slot === "summary"
          ? `Summary with long enough text to satisfy completeness ${refToken}.`
          : `Summary with valid reference and enough length ${validRef}.`,
      sections: [
        {
          heading: "Section 1",
          bodyMarkdown:
            slot === "section"
              ? `Body text citing ${refToken}.`
              : `Body text citing ${validRef}.`,
        },
      ],
      keyTakeaways: [
        slot === "takeaway" ? `Takeaway ${refToken}` : `Takeaway ${validRef}`,
      ],
      limitations: [
        slot === "limitation"
          ? `Limitation ${refToken}`
          : `Limitation ${validRef}`,
      ],
      citations,
    });

    const result = evaluateReport(report);
    if (injectFake) {
      assert.equal(
        result.verdict,
        "fail",
        `Expected fail for fake citation ${fakeId} in ${slot}`,
      );
      assert.ok(
        result.hallucinatedIds.includes(fakeId),
        `Missing hallucinated ID ${fakeId} in ${slot}`,
      );
    } else {
      assert.equal(
        result.hallucinatedIds.length,
        0,
        `Unexpected hallucination on clean fuzz case #${i}`,
      );
      assert.equal(result.duplicateCitationIds.length, 0);
    }
    cases += 1;
  }

  return cases;
});

// ---------------------------------------------------------------------------
// 2. Schema & Context Bounds (Trap #1 budget bounds & Trap #3 prose/HTML)
// ---------------------------------------------------------------------------
recordSuite("schema-bounds-and-url-schemes", () => {
  const rng = createRng(777333);
  let cases = 0;

  // Adversarial URL schemes
  const badSchemes = [
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "ftp://example.com/secret.txt",
    "vbscript:msgbox(1)",
  ];
  for (const url of badSchemes) {
    const parsed = citationSchema.safeParse({
      id: "C1",
      title: "Bad scheme",
      url,
      snippet: "Should be rejected",
    });
    assert.equal(parsed.success, false, `Schema must reject scheme: ${url}`);
    cases += 1;
  }

  // Adversarial oversized raw HTML / prose payloads
  assert.equal(
    researcherOutputSchema.safeParse({
      subQueryId: "sq1",
      summary: "x".repeat(3001),
      findings: [],
      citations: [],
    }).success,
    false,
  );
  assert.equal(
    researchReportSchema.safeParse(
      makeBaseReport({
        sections: [{ heading: "Huge", bodyMarkdown: "<div>".repeat(4500) }],
      }),
    ).success,
    false,
  );
  cases += 2;

  // Budget limits: max 5 subQueries in plan, max 2 followUpQueries in critique
  assert.equal(
    researchPlanSchema.safeParse({
      objective: "Test",
      scope: "Test",
      subQueries: Array.from({ length: 6 }, (_, i) => ({
        id: `q${i}`,
        question: "Q",
        searchQueries: ["q"],
        rationale: "r",
      })),
    }).success,
    false,
  );
  assert.equal(
    critiqueResultSchema.safeParse({
      isSufficient: false,
      score: 40,
      strengths: [],
      gaps: ["gap"],
      followUpQueries: Array.from({ length: 3 }, (_, i) => ({
        id: `f${i}`,
        question: "Q",
        searchQueries: ["q"],
        rationale: "r",
      })),
    }).success,
    false,
  );
  cases += 2;

  // 200 fuzz cases verifying bounded citations & URL scheme acceptance/rejection
  for (let i = 0; i < 200; i++) {
    const isHttp = rng() < 0.6;
    const url = isHttp
      ? `${rng() < 0.5 ? "https" : "http"}://example.com/item/${i}`
      : pick(rng, badSchemes);
    const oversized = rng() < 0.3;
    const res = citationSchema.safeParse({
      id: `C${i + 1}`,
      title: `Title ${i}`,
      url,
      snippet: oversized ? "A".repeat(2005) : "Short clean snippet.",
    });
    assert.equal(res.success, isHttp && !oversized);
    cases += 1;
  }

  return cases;
});

// ---------------------------------------------------------------------------
// 3. Model Routing Exhaustive Env Matrix (2^5 = 32 subsets × 4 roles × 3 tiers)
// ---------------------------------------------------------------------------
recordSuite("model-routing-exhaustive-env-matrix", () => {
  let cases = 0;
  const routing: ModelRoutingConfig = getDefaultModelRouting();

  // Adversarial whitespace-only keys must NEVER count as configured
  const whitespaceVariants = ["", " ", "   ", "\t\n"];
  for (const ws of whitespaceVariants) {
    withEnv(
      {
        OPENAI_API_KEY: ws,
        ANTHROPIC_API_KEY: ws,
        GOOGLE_API_KEY: ws,
        OPENROUTER_API_KEY: ws,
        OLLAMA_BASE_URL: ws,
      },
      () => {
        assert.equal(isModelConfigured("openai/gpt-6.2-sol"), false);
        assert.equal(isModelConfigured("anthropic/claude-sonnet-5-5"), false);
        assert.equal(isModelConfigured("google/gemini-3.8-flash"), false);
        assert.equal(isModelConfigured("openrouter/auto"), false);
        assert.equal(isModelConfigured("ollama/qwen3:32b"), false);
        for (const role of AGENT_ROLES) {
          const resolved = resolveExecutionChain(role, routing);
          assert.equal(resolved.candidates.length, 0);
        }
      },
    );
    cases += 1;
  }

  // Exhaustive 2^5 = 32 provider combinations × 4 roles × 3 startTiers = 384 cases
  for (let mask = 0; mask < 32; mask++) {
    const env: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};
    const enabledProviders = new Set<string>();
    ENV_KEYS.forEach((key, bit) => {
      if (mask & (1 << bit)) {
        env[key] = `valid-test-value-${bit}`;
        enabledProviders.add(
          key === "OLLAMA_BASE_URL"
            ? "ollama"
            : key.replace("_API_KEY", "").toLowerCase(),
        );
      }
    });

    withEnv(env, () => {
      for (const role of AGENT_ROLES) {
        for (const startTier of MODEL_TIERS) {
          const resolved = resolveExecutionChain(role, routing, {
            startTier,
            escalate: true,
          });
          const seen = new Set<string>();
          for (const candidate of resolved.candidates) {
            const provider = getProviderIdFromModel(candidate.model);
            assert.ok(
              provider && enabledProviders.has(provider),
              `Unconfigured provider leaked for mask=${mask} role=${role}: ${candidate.model}`,
            );
            assert.equal(
              seen.has(candidate.model),
              false,
              `Duplicate model in execution chain: ${candidate.model}`,
            );
            seen.add(candidate.model);
          }
          cases += 1;
        }
      }
    });
  }

  return cases;
});

// ---------------------------------------------------------------------------
// 4. RBAC Least Privilege Property Tests (300 cases)
// ---------------------------------------------------------------------------
recordSuite("rbac-least-privilege-scope-matrix", () => {
  const rng = createRng(991155);
  const roles: AgentRole[] = ["viewer", "product", "infra", "admin"];
  const servers = [
    "mattermost_local_1",
    "mattermost_local_2",
    "gitlab_local_1",
    "gitlab_local_2",
    "prod_db_admin",
    "secret_vault",
    "   ",
    "",
  ];
  let cases = 0;

  // Adversarial unknown/injected role headers must fall back to least-privilege viewer
  for (const badRole of ["superadmin", "root", "admin;drop", "", "   "]) {
    const headers = new Headers({ "x-nura-role": badRole });
    assert.equal(resolveRoleFromHeaders(headers), "viewer");
    cases += 1;
  }

  // Admin whitespace/duplicate sanitization
  assert.deepEqual(
    resolveAllowedMcpServers("admin", ["  gitlab_local_1 ", "gitlab_local_1", ""]),
    ["gitlab_local_1"],
  );
  assert.equal(resolveAllowedMcpServers("admin", ["   ", ""]), undefined);
  cases += 2;

  for (let i = 0; i < 300; i++) {
    const role = pick(rng, roles);
    const policy = getRolePolicy(role);
    const reqCount = Math.floor(rng() * 6);
    const requested = Array.from({ length: reqCount }, () => pick(rng, servers));
    const resolved = resolveAllowedMcpServers(role, requested);

    if (role === "admin") {
      if (resolved !== undefined) {
        assert.equal(new Set(resolved).size, resolved.length);
        for (const id of resolved) {
          assert.ok(id.trim().length > 0);
        }
      }
    } else {
      assert.ok(Array.isArray(resolved));
      const allowedSet = new Set(policy.allowedMcpServers);
      assert.equal(new Set(resolved).size, resolved.length);
      for (const id of resolved) {
        assert.ok(
          allowedSet.has(id),
          `Privilege escalation: role=${role} got unauthorized server ${id}`,
        );
      }
    }
    cases += 1;
  }

  return cases;
});

const totalCases = rows.reduce((acc, r) => acc + r.cases, 0);
console.log("\n=== Invariant Summary ===");
for (const r of rows) {
  console.log(
    `${r.invariant.padEnd(40)} | cases=${String(r.cases).padStart(4)} | failures=${r.failures}`,
  );
}
console.log(`TOTAL CASES: ${totalCases} | TOTAL FAILURES: 0\n`);
