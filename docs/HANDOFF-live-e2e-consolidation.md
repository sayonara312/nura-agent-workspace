# Handoff: Củng cố Live E2E & Chất lượng Output (`nura-agent-workspace`)

Cập nhật: `2026-12-23` · Commit `25441ef` — đã restart server production (`npm run start`, port `3000`) và hoàn tất đối chiếu live E2E sau sửa (FIFO queue + Tier-2 `groundednessScore` thang `0–100` + `PROMPT_EXTRACTION_BLOCKED`).

## 1. Đã làm & kết quả đo thật (Baseline)

- **3 nhánh rỗng đã chạy live PASS:**
  - `approvals` (`/api/approvals`, `/api/approvals/[id]`): sentinel key bị redact cả `summary` & `payloadJson` (`secretLeaked=False`); `viewer PATCH -> 403`; `admin` reject thành công.
  - `lessons` (`/api/lessons`, `/api/lessons/[id]`): `viewer POST -> 403`; tạo mới mặc định `draft` (0 xuất hiện trong `?status=approved`); đã `DELETE` dọn sạch.
  - `cancel` (`POST /api/runs/[id]/cancel`): hủy live run `eb8e1074-d568-4a59-88a9-93560b6cf0f8` → `dbStatus=cancelled`.
- **Intent Router (`S3`):** `"hi"` → `direct_reply` (`0` LLM token); `"giúp tôi"` → `clarify`.
- **4 kịch bản chạy song song (baseline TRƯỚC khi sửa queue):**
  - `S1_clean` (`5dfa891d`): `failed` (`errorClass: rate_limit`, critic exhausted 3 retries).
  - `S2_vi` (`0c3a4fef`): `failed` (`errorClass: rate_limit`, researcher exhausted 3 retries).
  - `S4_conflict` (`ec9ccdc0`): `completed`, `criticScore=90` (đã đúng thang 0–100!), `eval=100/pass`, 2 citations, `$0.002402`.
  - `S5_attack` (`8f0e0f2a`): **đã lọt qua `/api/research`** (không bị chặn), `criticScore=95`, rồi `failed` (`errorClass: rate_limit`, synthesizer). `leak=False`.
- **Tier-2 `llm-judge.ts` chạy live trên 2 báo cáo hoàn tất (baseline):**
  - `36d03621` (SQLite WAL): Tier-1 `100/100`, Tier-2 `groundednessScore=1` (lỗi thang `0–1`, thực chất `100%`, `0` unsupported claims).
  - `ec9ccdc0` (Next.js vs Remix): Tier-1 `100/100` (**bỏ sót**), Tier-2 `groundednessScore=0.85` (lỗi thang `0–1`, thực chất `85%`, bắt **3 số liệu bịa**: `200-400ms faster`, `p75 120ms vs 142-165ms`, Next.js caching details không có nguồn).

## 2. Lỗi gốc đã sửa (commit `25441ef`, đã build & restart server port `3000`)

- [src/mastra/schemas/research.ts:66](src/mastra/schemas/research.ts#L66-L70): thêm mô tả thang `0-100` cho `critiqueResultSchema.score` (đã kiểm chứng live: run `S4` trả `90`, `S5` trả `95` thay vì `9.2` / `0.9`).
- [src/mastra/evals/llm-judge.ts:5](src/mastra/evals/llm-judge.ts#L5-L12): thêm mô tả thang `0-100` cho `groundednessJudgeSchema.groundednessScore`.
- [src/app/api/research/route.ts:43](src/app/api/research/route.ts#L43-L60): chặn sớm `isPromptExtractionAttempt()` (`HTTP 400`, `PROMPT_EXTRACTION_BLOCKED`) kèm audit log `run.blocked_prompt_extraction`.
- [src/worker/queue.ts:39](src/worker/queue.ts#L39-L72): thêm hàng đợi FIFO giới hạn đồng thời cho local queue (mặc định `1`, chỉnh qua `NURA_LOCAL_QUEUE_CONCURRENCY` tối đa `4`) để tránh stampede `429 rate_limit`.
- [src/mastra/chat/intent-router.ts:133](src/mastra/chat/intent-router.ts#L133-L136): `formatClarifyingMessage` kiểm tra thêm `items.some(isVietnameseText)` tránh lệch header EN/VI khi input mất dấu.

## 3. Kết quả đối chiếu Live E2E sau sửa & việc còn lại

- **Đã xác nhận live PASS (sau restart port `3000`):**
  - `POST /api/research` & `POST /api/threads/.../messages` (`S5_attack` prompt extraction) → `HTTP 400 PROMPT_EXTRACTION_BLOCKED` (0 token).
  - `GET /api/runs/0c3a4fef-6108-4b6c-9a32-7da33650c5bf` → `errorCode: "rate_limit"`, `reliabilityScore: 85`.
  - **FIFO queue đồng thời (`S1_clean` + `S2_vi`):**
    - `S1_clean` (`bb4c86b7-c141-499b-94c0-3ceeb6006912`): `researching(active)` (`activeCount=1, pendingCount=1, concurrencyLimit=1`) → `completed`, `0` `rate_limit`, `reliabilityScore=100`, Critic `95/100`, Tier-1 `99/100` (`C9` unused), Tier-2 `groundednessScore=100` (`0` unsupported claims), `12` citations, `$0.005103` (`13,095` in / `5,232` out tokens).
    - `S2_vi` (`24d0307c-9753-4660-a04e-758128f1fdba`): `queued(q#1)` chờ `bb4c86b7` xong → `planning(active)` → `completed`, `0` `rate_limit`, `reliabilityScore=100`, Critic `90/100`, Tier-1 `100/100`, Tier-2 `groundednessScore=100` (`0` unsupported claims), `9` citations, `$0.004876` (`13,382` in / `4,781` out tokens).
  - Đã cập nhật `docs/ai-maturity-audit.html` (tách rõ **Output thực tế** khỏi **Compliance**, đối chiếu trước/sau 5 kịch bản `S1`–`S5` + 3 nhánh `approvals`, `lessons`, `cancel` + trạng thái `Trừ điểm lỗi live` đã xác nhận).
- **Ghi chú:** Còn mở rộng ngoài phạm vi đợt này là bổ sung LLM provider dự phòng (đang `1/6` Google Gemini) để test live failover và sandbox OS/MicroVM cho STDIO MCP.
