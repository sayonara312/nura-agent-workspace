# BASE Executable Architecture Contract — `nura-agent-workspace`

> Status: **LOCKED** · Date: 2026-12-22 · Scope baseline: `d:\Source\nura-agent-workspace`
> Companion architecture reference: [docs/ARCHITECTURE.md](./ARCHITECTURE.md)

This document locks the BASE scope so every commit is verified automatically by executable contract tests rather than prompt discipline alone. Any work outside **In-Scope** requires an explicit scope update before implementation.

---

## 1. In-Scope (BASE Contract)

1. **Scope Lock & Dependency DAG (`docs/BASE-PLAN.md`)**
   - Canonical list of in-scope guarantees, non-goals, dependency order, acceptance criteria mapped to test commands, and `ENVIRONMENT_BLOCKED` / `LOCAL_ONLY` boundaries.
2. **RBAC API Surface Contract (`src/mastra/auth/api-guard.ts`, `src/mastra/auth/api-rbac-contract.test.ts`, `src/app/api/**`)**
   - Auto-enumerate 100% of `src/app/api/**/route.ts` files exporting `POST`, `PATCH`, or `DELETE` from the filesystem.
   - Fail immediately if any mutating `(route, method)` is missing from the canonical RBAC matrix, lacks role/secret enforcement, returns wrong status for unauthorized roles (`403` / `401`), or fails to emit a redacted `audit_logs` entry on sensitive mutations and denied attempts.
   - Fix all mutating routes missing least-privilege enforcement, including preventing schedule role escalation (`infra` cannot create/update a schedule with `role: "admin"`), fail-closed `CRON_SECRET` / RBAC fallback on `POST /api/schedules/tick`, and fail-closed `MATTERMOST_WEBHOOK_TOKENS` on `POST /api/integrations/mattermost/webhook` using constant-time token comparison (`crypto.timingSafeEqual`).
3. **Database Schema Drift Contract (`src/db/schema-drift.test.ts`)**
   - Verify **3-way parity** for 15/15 tables across Drizzle definitions (`src/db/schema.ts`), runtime bootstrap DDL (`src/db/index.ts` `ensureDbInitialized()`), and generated SQL migrations (`drizzle/0000_baseline.sql`), including idempotent re-migration.
   - Fail on any missing/extra table, missing/extra column, SQLite type affinity mismatch, `NOT NULL` mismatch, `PRIMARY KEY` mismatch, or `FOREIGN KEY` mismatch in isolated temp SQLite databases.
4. **External Tool & MCP Boundary Guardrails (`src/mastra/security/prompt-guard.ts`, `src/mastra/models/registry.ts`, `src/mastra/tools/web-search.ts`, `src/mastra/mcp/registry.ts`, `src/mastra/tools/tool-guardrails-contract.test.ts`)**
   - Enforce all 5 secret redaction patterns (`sk-`, `glpat-`, `ghp_`, `AIza`, `Bearer`) consistently in both `sanitizeUntrustedContent()` and `redactSecrets()`.
   - Auto-discover all tool files under `src/mastra/tools/**` and enforce `sanitizeUntrustedContent()` usage plus Zod schema bounds (`http:`/`https:` URL schemes, `.max(...)` on strings/arrays/outputs).
   - Wrap all MCP tools returned by `discoverMcpTools()` with `wrapMcpToolsWithGuardrails()` so outputs and thrown errors are sanitized and bounded (`<= 12,000` chars).
5. **Queue Adapter, Idempotency & Context Hardening (`src/worker/queue.ts`, `src/worker/queue-contract.test.ts`, `src/db/repository.ts`, `src/mastra/context/assembler.ts`, `src/mastra/governance/hardening-contract.test.ts`)**
   - Standardize `QUEUE_PROVIDER=local|inngest|trigger` with fail-closed validation (`QueueConfigurationError`) and secret scrubbing on all HTTP/network errors.
   - Enforce deterministic idempotent IDs (`onConflictDoNothing()`) on `logResearchStep()` and `saveRunCitations()` so retries/duplicate enqueues create 0 duplicate rows.
   - Sanitize untrusted context blocks and findings inside `src/mastra/context/assembler.ts` via `sanitizeUntrustedContent()`, track `redactedCount` / `injectionHitCount`, and flag `overBudget` explicitly.
   - Sweep all 15 SQLite tables with sentinel secrets (`sk-`, `glpat-`, `ghp_`, `AIza`, `Bearer`) and verify 100% committed `GET` API route visibility inventory (`0` unmapped routes).
6. **Blocking CI & Package Gate (`package.json`, `.github/workflows/ci.yml`)**
   - Run all 12 blocking CI steps: `tsc --noEmit`, `test:rbac`, `test:schema`, `test:tools`, `test:queue`, `test:hardening`, `test:invariants`, `test:models`, `test:l4`, `eval`, `lint`, `build`.
   - `npm run test:contracts` aggregates `test:rbac`, `test:schema`, `test:tools`, `test:queue`, and `test:hardening`.

---

## 2. Out-of-Scope / Non-Goals

- Adding new UI pages, redesigning components, or altering i18n/theme behavior.
- Adding new business features, agents, skills, or DB tables (schema count stays locked at 15/15).
- Integrating paid external LLM/search APIs (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_API_KEY`, `TAVILY_API_KEY`, `FIRECRAWL_API_KEY`) or claiming live connectivity without credentials.
- Deploying external auth proxies (Nginx/Cloudflare/SSO stripping `x-nura-role`), MicroVM/gVisor sandboxes, egress firewalls, or distributed queues (Inngest/Trigger.dev).
- Mocking pass for environment-blocked external services.
- Changing existing invariant/eval assertions to hide regressions or modifying unrelated git-dirty files.

---

## 3. Dependency DAG

```mermaid
flowchart TD
    P0["Phase 0: docs/BASE-PLAN.md (Scope Lock)"]
    P1["Phase 1: RBAC API Guard + Route Fixes + api-rbac-contract.test.ts"]
    P2["Phase 2: DB Schema Drift Contract (schema-drift.test.ts, 15/15 tables)"]
    P3["Phase 3: Prompt-Guard + Tool & MCP Guardrails + tool-guardrails-contract.test.ts"]
    P4["Phase 4: package.json + .github/workflows/ci.yml + Full Gate Verification"]

    P0 --> P1
    P0 --> P2
    P0 --> P3
    P1 --> P4
    P2 --> P4
    P3 --> P4
```

*Note:* Phase 1 uses `src/db/governance-repository.ts` (`appendAuditLog`) and `src/mastra/models/registry.ts` (`redactSecrets`), so Phase 3's `redactSecrets` alignment complements Phase 1 cleanly without circular dependency. All phases execute sequentially and shift-left (test green before advancing).

---

## 4. Acceptance Criteria (Mapped to Commands)

| Gate | Command | Required Threshold / Invariant |
|---|---|---|
| TypeScript static check | `npx tsc --noEmit` | 0 errors |
| Phase 1 — RBAC API contract | `npm run test:rbac` | 100% of `src/app/api/**` `POST`/`PATCH`/`DELETE` routes enumerated from FS; 0 unmapped routes; unauthorized roles return `403`/`401` + redacted `audit_logs`; 0 privilege escalation |
| Phase 2 — DB schema drift (3-way) | `npm run test:schema` | 15/15 tables match 1:1 across `src/db/schema.ts`, `src/db/index.ts`, and `drizzle/0000_baseline.sql` (columns, types, `NOT NULL`, PK, FK, idempotent re-migrate) |
| Phase 3 — Tool & MCP guardrails | `npm run test:tools` | 100% of `src/mastra/tools/**` + MCP boundary covered; all 5 secret patterns redacted (`sk-`, `glpat-`, `ghp_`, `AIza`, `Bearer`); `http:`/`https:` URL check; Zod `.max(...)` bounds; MCP output truncation `<= 12,000` chars |
| Queue adapter contract | `npm run test:queue` | 8/8 PASS — `local` async dispatch, unknown provider fail-closed, `inngest`/`trigger` missing key & invalid URL fail-closed, 0 secret leaks |
| Architecture hardening contract | `npm run test:hardening` | 4/4 PASS — 100% committed `GET` route inventory, context assembler redaction/injection/`overBudget`, step/citation idempotency, 15/15 SQLite table zero-secret sweep |
| Aggregate contracts | `npm run test:contracts` | Runs `test:rbac`, `test:schema`, `test:tools`, `test:queue`, `test:hardening` — all PASS |
| Invariant fuzz suite | `npm run test:invariants` | 1,210 cases, 0 failures (0 regression) |
| Model routing contract | `npm run test:models` | 13/13 PASS (0 regression) |
| L4 SQLite integration | `npm run test:l4` | 6/6 PASS (0 regression) |
| Golden eval suite | `npm run eval` | 62/62 PASS (0 regression) |
| ESLint | `npm run lint` | 0 errors |
| Next.js production build | `npm run build` | Exit code 0 |

---

## 5. `ENVIRONMENT_BLOCKED` / `LOCAL_ONLY` Boundaries

| Capability | Status | Reason & Safe Boundary |
|---|---|---|
| Live LLM calls (`openai`, `anthropic`, `google`, `openrouter`, `custom`) | `ENVIRONMENT_BLOCKED` | Requires paid API keys / reachable provider endpoints in target environment. Verified via deterministic routing/circuit/redaction contracts only (`test:models`, `eval`). |
| Live web search & scrape (`webSearchTool`, `webScrapeTool` via Tavily/Firecrawl/Jina) | `ENVIRONMENT_BLOCKED` | Requires `TAVILY_API_KEY` / `FIRECRAWL_API_KEY` and outbound internet egress. Contract test verifies Zod bounds, URL schemes, and `sanitizeUntrustedContent()` locally without claiming live API pass. |
| Live MCP server tool execution (Mattermost/GitLab/GitHub/Notion) | `ENVIRONMENT_BLOCKED` | Requires internal VPN/self-hosted instances and server tokens in `mcp.servers.json`. Boundary sanitizer `wrapMcpToolsWithGuardrails()` is tested locally. |
| Live Mattermost outgoing webhook delivery | `ENVIRONMENT_BLOCKED` | Requires `MATTERMOST_WEBHOOK_TOKENS` configured in deployment. Route fails closed (`401`) when env var is missing or token mismatches. |
| External auth proxy stripping `x-nura-role` | `ENVIRONMENT_BLOCKED` | Header-based role resolution relies on upstream reverse proxy (Nginx/Cloudflare/SSO) stripping client-supplied `x-nura-role`. Local default falls back to least-privilege `viewer` (unless `NURA_DEFAULT_ROLE` is explicitly set). |
| Distributed durable background queue (Inngest / Trigger.dev) | `LOCAL_ONLY` | `src/worker/queue.ts` supports `QUEUE_PROVIDER=local|inngest|trigger` with fail-closed validation and HTTP contract stubs (`test:queue`); live cloud dispatch requires `INNGEST_EVENT_KEY` / `TRIGGER_SECRET_KEY`. |
| MicroVM / OS Sandbox / Egress Allowlist | `ENVIRONMENT_BLOCKED` | Infrastructure-level isolation outside Next.js process boundary. |
| Semantic entailment verifier (`claim` vs `snippet`) | `ENVIRONMENT_BLOCKED` | Deterministic scorer checks citation IDs, URLs, and structure; semantic faithfulness requires an external LLM judge or human eval. |
| Production `CRON_SECRET` scheduled invocation | `ENVIRONMENT_BLOCKED` | Requires external cron caller sending `Authorization: Bearer <CRON_SECRET>`. When unset locally, endpoint falls back strictly to `infra`/`admin` RBAC (fails closed for `viewer`/`product`). |
