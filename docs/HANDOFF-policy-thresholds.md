# Handoff: Unified Policy & Thresholds Control Plane

## Base State
- Repo: `d:\Source\nura-agent-workspace`
- Latest commit from this session: `8678762` (`feat(models,control-plane): add secret origin, breaker reset, 10/10 dry-run probe, runtime settings, and pre-flight gate`)
- Earlier commits in this session:
  - `87e12cf` — `feat(vault,readiness): add fail-closed startup hydration and readiness credential parity`
  - `1950135` — `feat(models): add google/gemini-3.5-flash-lite to suggested models and merge with live discovery`
- Verification gates at `8678762`: **8/8 PASS** (`tsc`, `test:contracts` incl. `test:control-plane` 15/15, `test:invariants`, `test:models` 13/13, `test:l4`, `eval` 62/62, `lint`, `build`).
- Windows env cleanup done: `ANTHROPIC_API_KEY` removed from Windows `User` scope (`User -> UNSET`, `Machine -> UNSET`).
- **Heads-up:** Working tree currently has unrelated uncommitted theme/layout files (left untouched): `src/app/api/layout/route.ts`, `src/app/globals.css`, `src/app/layout-settings/page.tsx`, `src/app/layout.tsx`, `src/i18n/messages.ts`, `src/layout/*`, `src/components/theme-*`, `src/theme/tokens.ts`. Do **not** stage them accidentally.

## Prompt for New Session

```text
Hợp nhất toàn bộ ngưỡng chi phí, độ trễ, độ tin cậy và độ chính xác của hệ thống tại d:\Source\nura-agent-workspace (base 8678762) thành 1 Policy-as-Code Control Plane duy nhất (thêm tab "Thresholds & Quality" trong /models hoặc mục trong /governance), loại bỏ 100% ngưỡng hardcode rải rác.

Yêu cầu bắt buộc:
1. Unified Versioned Policy Schema (0 magic numbers ngoài schema):
   - Gom 4 nhóm ngưỡng vào 1 Zod schema có `version` (`expectedVersion` chống ghi đè 409), RBAC admin và ghi `audit_logs`:
     (a) Cost & Step Budget: `maxCostUsdPerRun`, `maxCostUsdPerDay`, `maxSteps`, `requireApprovalAboveUsd`.
     (b) Resilience & Circuit Breaker: `failureThreshold`, `cooldownMs`, `maxRetries`, `timeoutMs`.
     (c) Quality & Accuracy Gates: `minCitationCoverage`, `maxHallucinatedCitations = 0` (khóa cứng), `minCritiquePassScore`, `enforceStructuredOutput = true` (khóa cứng).
     (d) Auto-Escalation: tự động nâng `fast → standard → deep` khi điểm scorer/validation < `escalationScoreThreshold` (chỉ khi còn trong budget cap).
2. UI quản lý tập trung + Pre-Flight Impact:
   - Hiển thị ngưỡng hiện tại, giá trị mặc định, hard bounds và mô tả ngắn (vi/en) cho từng ngưỡng.
   - Trước khi Lưu policy mới, chạy Dry-Run kiểm tra tác động trên 62 golden eval scenarios (báo delta PASS/FAIL, chặn nếu vi phạm bất biến cứng).
   - Nút Reset to Default theo từng nhóm.

Bất biến cứng:
- Fail-closed: cấm tắt citation integrity gate, cấm vượt hard budget cap không qua approval queue.
- 0 regression trên toàn bộ cổng kiểm chứng hiện tại và 0 byte plaintext secret.

Chuẩn chứng minh (Proof bar):
- Contract & fuzz tests kiểm tra Zod hard bounds, version conflict 409, RBAC 403 + audit_logs, auto-escalation khi score < ngưỡng, và fail-closed budget/citation.
- Pass 100%: npx tsc --noEmit, npm run test:contracts, npm run test:invariants, npm run test:models, npm run test:l4, npm run eval, npm run lint, npm run build.
- Phần live LLM-as-judge chưa có API key/browser thật ghi rõ `ENVIRONMENT_BLOCKED`, không giả lập kết quả live.
```

## Key Existing Files
- `src/mastra/governance/budget.ts` — current cost/step caps
- `src/mastra/evals/report-scorer.ts` — citation integrity & report scoring
- `src/mastra/models/config.ts` — 3-tier routing schema, `validateRoutingPreFlight`, `temperature`/`maxTokens`/`timeoutMs`
- `src/mastra/models/registry.ts` — circuit breaker & provider probes
- `src/mastra/models/credentials.ts` — 10/10 credential registry, `resolveCredentialOrigin`, `probeCredentialWithOverrides`
- `src/mastra/models/runner.ts` — routing execution chain & telemetry
