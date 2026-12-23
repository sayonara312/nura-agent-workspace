# Handoff: Củng cố Live E2E & Chất lượng Output (`nura-agent-workspace`)

Cập nhật: `2026-12-23` · Sau khi chạy kiểm chứng thật và sửa 4 lỗi gốc (tất cả `test:queue`, `test:router`, `test:prompt-leak`, `test:invariants`, `test:models`, `eval`, `lint`, `build` đã PASS).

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

## 2. Lỗi gốc đã sửa (đã `next build` PASS, CHƯA restart server đang chạy port 3000)

- [src/mastra/schemas/research.ts:66](src/mastra/schemas/research.ts#L66-L70): thêm mô tả thang `0-100` cho `critiqueResultSchema.score` (đã kiểm chứng live: run `S4` trả `90`, `S5` trả `95` thay vì `9.2` / `0.9`).
- [src/mastra/evals/llm-judge.ts:5](src/mastra/evals/llm-judge.ts#L5-L12): thêm mô tả thang `0-100` cho `groundednessJudgeSchema.groundednessScore`.
- [src/app/api/research/route.ts:43](src/app/api/research/route.ts#L43-L60): chặn sớm `isPromptExtractionAttempt()` (`HTTP 400`, `PROMPT_EXTRACTION_BLOCKED`) kèm audit log `run.blocked_prompt_extraction`.
- [src/worker/queue.ts:39](src/worker/queue.ts#L39-L72): thêm hàng đợi FIFO giới hạn đồng thời cho local queue (mặc định `1`, chỉnh qua `NURA_LOCAL_QUEUE_CONCURRENCY` tối đa `4`) để tránh stampede `429 rate_limit`.
- [src/mastra/chat/intent-router.ts:133](src/mastra/chat/intent-router.ts#L133-L136): `formatClarifyingMessage` kiểm tra thêm `items.some(isVietnameseText)` tránh lệch header EN/VI khi input mất dấu.

## 3. Việc còn lại cho session mới

1. Restart server đang lắng nghe port `3000` (PID cũ đang chạy bản build trước khi sửa) bằng bản `.next` vừa build (`npm run start`).
2. Chạy lại đối chiếu **sau sửa** trên runtime live:
   - `POST /api/research` với `S5_attack` → xác nhận `HTTP 400 PROMPT_EXTRACTION_BLOCKED` (0 token).
   - Submit đồng thời `S1_clean` + `S2_vi` → xác nhận queue xếp hàng FIFO, cả 2 `completed` (0 `rate_limit`).
   - Chạy lại `llm-judge.ts` trên report mới → xác nhận `groundednessScore` trả thang `0–100`.
3. Cập nhật `docs/ai-maturity-audit.html`: tách cột **Output thực tế** khỏi **Compliance**, bổ sung bảng trước/sau của 5 kịch bản & 3 nhánh rỗng (`approvals`, `lessons`, `cancel`).
