# Handoff: 3-tier Chat Intent Router (nhánh `phase2-run-pipeline`)

> Chốt ngày 2026-12-23 vì session chạm ngưỡng context ~151K. Không commit, không stash, không reset.

## Đã làm

1. **Hoàn thành mục "Còn lại" của Phase 2** ([HANDOFF-phase2-run-pipeline.md](HANDOFF-phase2-run-pipeline.md)):
   - Đã đối chiếu `/connections` với `git show main:src/app/connections/page.tsx`: khớp 100%.
   - Đã review diff `main`, đối chiếu bảng phương án với test chặn.
   - Đã cập nhật [CONNECTIONS-AND-AGENTS.md](CONNECTIONS-AND-AGENTS.md) và mục 5, 6 của [HANDOFF-phase1-boundaries.md](HANDOFF-phase1-boundaries.md).
2. **Triển khai 3-tier Chat Intent Router** (đã được người dùng duyệt):
   - Tạo [intent-router.ts](../src/mastra/chat/intent-router.ts):
     - Schema Zod `ChatIntentDecisionSchema` (`direct_reply` | `clarify` | `deep_research`).
     - Luật nhanh System-1 (đã bỏ dấu tiếng Việt trong `normalizeForMatch`) trả lời ngay câu chào/cảm ơn/ack (`direct_reply`) và hỏi lại câu mơ hồ (`clarify`), không tạo `research_run`, không mở MCP.
     - LLM router (`chatRouterAgent`) dùng `executeWithRoutingChain` (`execute` / `exec.value.object`, `role: "orchestrator"`, `startTier: "fast"`, `escalate: false`) với fallback an toàn về `deep_research` khi LLM lỗi.
     - `stripAgentMetadataPrefix()` và `buildCleanResearchQuery()` không bao giờ chèn `[Agent:...]` vào query.
   - Sửa [route.ts](../src/app/api/threads/[id]/messages/route.ts): gọi `routeChatIntent()` trước khi tạo run; `direct_reply`/`clarify` trả HTTP `200`, `runId: null`, audit `thread.message_replied`; `deep_research` gọi `submitResearchRun` với query sạch.
   - Sửa [chat-workspace.tsx](../src/components/chat-workspace.tsx): hiển thị `m.content` khi `!m.run?.report && m.content.trim().length > 0` (trước đây message không có `report` bị trắng).
   - Tạo [intent-router.test.ts](../src/mastra/chat/intent-router.test.ts) + script `test:router` trong [package.json](../package.json).

## Trạng thái test

- `npm run test:router`: **5/5 passed** (20/20 câu mẫu đúng tầng, 0 `research_run` cho `direct_reply`/`clarify`, query sạch không `[Agent:]`).
- `npx tsc --noEmit`: **0 lỗi**.
- `npm run test:boundary`: **30/31 passed** — còn **1 lỗi**:
  `FAIL | P2-9 agent settings reach prompts, researcher model and context budget -> plan prompt has the role`

## Còn lại cho session mới

1. Điều tra và sửa lỗi `P2-9` (`plan prompt has the role`) trong [boundary-contract.test.ts](../src/mastra/governance/boundary-contract.test.ts) — nghi ngờ liên quan đến việc `defaultClassifyWithLlm()` trong `intent-router.ts` gọi `executeWithRoutingChain({ role: "orchestrator", ... })` (không có mock LLM trong `boundary-contract.test.ts`) làm ảnh hưởng state/routing của `orchestrator` hoặc lỗi từ `prompts.plan[0]`.
2. Chạy lại toàn bộ suite theo `AGENTS.md`: `test:boundary`, `test:channels`, `test:rbac`, `test:invariants`, `test:models`, `eval`, `lint`, `npx tsc --noEmit`, `npm run build`.
3. Chưa thử trên trình duyệt thật với API key thật.

## File đã tạo/sửa trong phần Intent Router

- `src/mastra/chat/intent-router.ts` (mới)
- `src/mastra/chat/intent-router.test.ts` (mới)
- `src/app/api/threads/[id]/messages/route.ts`
- `src/components/chat-workspace.tsx`
- `package.json`
- `docs/HANDOFF-intent-router.md` (mới)
