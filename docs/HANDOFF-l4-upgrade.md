# Handoff: Nâng cấp `nura-agent-workspace` lên L4 Closed-Loop Agent OS

> Tạo ngày: 2026-12-22 · Branch/Workspace: `d:\Source\nura-agent-workspace`

## 1. Đã hoàn thành ở session trước
- **Provider Control Plane (1 nguồn sự thật duy nhất):**
  - `src/mastra/models/registry.ts`: `PROVIDER_DEFINITIONS` (`openai`, `anthropic`, `google`, `openrouter`, `ollama`, `custom`), live HTTP probe có TTL cache (`60s`) & timeout (`4s`), model discovery (`/models`, `/api/tags`), circuit breaker (`closed` → `open` → `half_open`), `redactSecrets()`, `keyHint` che secret, `AsyncLocalStorage` cô lập model song song.
  - `src/mastra/models/env-store.ts`: lưu/xoá API key & Base URL an toàn vào `.env.local` (allowlist từ `PROVIDER_DEFINITIONS`, chặn `\r\n\0`, validate `http://`/`https://`, mode `0600`) và áp dụng nóng vào `process.env`.
  - `src/mastra/models/pricing.ts`: metadata giá mở rộng (`cachedInputPer1M`, `reasoningOutputPer1M`, `source`, `updatedAt`, không bịa `$0`).
  - `src/mastra/models/runner.ts`: `executeWithRoutingChain()` chạy thật retry + backoff + fallback[] + nâng bậc `fast → standard → deep`, lỗi `401/403` skip ngay & mở breaker, ring buffer telemetry in-memory (`MAX_TELEMETRY_EVENTS = 100`).
  - `src/mastra/models/config.ts`: bỏ danh sách provider lặp, ủy quyền sang `registry.ts`, skip thêm `circuit_open`, thêm `simulateAllRoles()`.
  - `src/mastra/workflows/deep-research.ts`: cả 7 điểm gọi agent đã chạy qua `executeWithRoutingChain`.
  - `src/app/api/models/route.ts` & `src/app/models/page.tsx`: `POST /api/models` hỗ trợ `simulate`, `probe` (admin), `configure_provider` (admin); UI có Setup API, nút **Lấy model**, dropdown `<select>` phân nhóm theo provider (`live` vs `gợi ý`) + fallback chips, Dry-Run sống bản nháp chưa lưu, và Recent Runtime Telemetry.
- **Sửa lỗi hydration `RootLayout`:**
  - Tách `THEME_STORAGE_KEY`, `THEMES`, `Theme` sang `src/theme/constants.ts` (không có `"use client"`) để tránh `localStorage.getItem(undefined)` ở Server Component; thêm `suppressHydrationWarning` cho `<script>` trong `<head>` của `src/app/layout.tsx`.
- **Trạng thái kiểm chứng gần nhất (đều PASS):**
  - `npm run test:invariants`: 1,210 cases, 0 failures
  - `npm run test:models`: 13/13 PASS
  - `npm run eval`: 3/3 PASS
  - `npm run lint`: No issues found
  - `npm run build`: Compiled & TypeScript passed (Next.js 16.5.3 Turbopack)

## 2. Phát hiện thực tế cần xử lý tiếp
- `src/db/schema.ts` đã có 12 bảng SQLite (`research_runs`, `research_steps`, `research_citations`, `agent_lessons`, `research_schedules`, `agent_profiles`, `skills`, `threads`, `messages`, `approval_requests`, `audit_logs`, `usage_ledger`).
- Thư mục `.github/` đã tồn tại (chưa kiểm tra chi tiết workflow file bên trong).
- Lưu ý môi trường dev của user: `ANTHROPIC_API_KEY` đang được set ở cấp **OS/shell process env** (`len=106`, hiển thị `sk-••••HQAA`), không nằm trong `.env.local`.

## 3. Mục tiêu của session mới (L3 → L4 Closed-Loop Agent OS)
1. **Bền vững hóa & Observability thật:**
   - Lưu telemetry thực thi, trạng thái circuit breaker và probe snapshot xuống SQLite (giữ nguyên qua restart).
   - Xây dựng **Pipeline Trace Waterfall / Latency Gantt + Step Inspector** cho từng `research_run` đọc dữ liệu thật từ DB (`research_steps`, `usage_ledger`, `audit_logs`).
2. **Risk-Gated HITL & Budget Cap thực thi ở code:**
   - Cưỡng chế `maxCostUsdPerRun`, `maxCostUsdPerDay`, `maxSteps` ngay trong runner; vượt ngưỡng → dừng fail-closed và tạo `approval_requests` trạng thái `pending`.
   - Mọi thao tác ghi nhạy cảm (API key, routing, MCP write tool) qua RBAC + audit log đã `redactSecrets()`.
3. **Golden Eval Suite & Live Readiness Dashboard:**
   - Mở rộng `npm run eval` từ 3 fixture lên ≥ 50 scenario (citation, prompt-injection, RBAC least-privilege, provider fallback/401/429, budget cap, schema bounds).
   - Thêm trang `/readiness` 100% dữ liệu sống từ DB + API (0 số hardcode).
   - Kiểm tra/cập nhật CI trong `.github/` chạy blocking đủ: `test:invariants`, `test:models`, `eval`, `lint`, `build`.

## 4. Bất biến cứng
- 0 lộ secret qua API, trace, audit log hay UI (sentinel test).
- Giữ nguyên 100% pass trên 1,210 invariant fuzz cases và 13 routing tests.
- Hạng mục cần API key trả phí / hạ tầng ngoài ghi rõ `ENVIRONMENT_BLOCKED` / `local-only`, không mock pass.
