# Handoff: Phase 2 (nhánh `phase2-run-pipeline`)

> Chốt ngày 2026-12-23 để giao cho AG làm tiếp. Đọc thêm `AGENTS.md` và `docs/HANDOFF-phase1-boundaries.md` (mục 2: ràng buộc).

## Trạng thái

- Nhánh `phase2-run-pipeline`, tách từ `main`. **Chưa commit gì**, toàn bộ thay đổi nằm trong working tree. Không stash, reset hay đổi nhánh khi chưa commit.
- Đã chạy trên đúng working tree này, tất cả exit 0: `test:contracts`, `test:channels`, `test:mattermost`, `test:invariants`, `test:models`, `test:l4`, `eval`, `lint`, `npx tsc --noEmit`, `npm run build`.
- `src/worker/mattermost-ws-worker.test.ts` không bị sửa.
- Code do subagent viết và **chưa được review**. Tôi mới xem lướt một phần diff.

## Phương án người dùng đã duyệt

| Mục | Nội dung |
|---|---|
| Tạo run | 5 đường dùng chung `submitResearchRun` (`src/worker/submit-research-run.ts`). Enqueue lỗi thì run = `failed` |
| F9 | Agent không nhận tool cần duyệt (`requireApproval`, mặc định tool xóa). Không làm luồng duyệt |
| F12 (chỉ route chat) | `tokenBudget` = trần ngữ cảnh đầu vào mỗi bước; `modelRole` chọn chuỗi model cho bước researcher; `rolePrompt` vào planner, researcher, synthesizer |
| F13 | `rateLimit` theo kết nối. Vai trò: `teamRoleMap` → (Mattermost không có map: danh sách team trong env) → `defaultRole`. Không bao giờ `admin` |
| F14 | Auth `FAIL` → `error` và vẫn reconnect; đứt socket → `degraded`; auth OK → `healthy` |
| F15 | Queue lỗi: nhả khóa dedup, báo người gửi gửi lại, webhook `503`, Telegram không tăng offset. Đóng MCP sau discovery. Skill trống = không skill |
| Worker cũ | Vỏ mỏng trên `MattermostChannelAdapter` + `ChannelDispatcher`, giữ API xuất ra |
| `/connections` | Chỉ tách thành component, không đổi giao diện hay hành vi |

## Còn lại

1. **Kiểm tra việc tách `/connections`.** Subagent bị dừng khi đang làm mục này. Đã có 5 component mới trong `src/app/connections/components/`, build và lint xanh, nhưng chưa so markup trước/sau và chưa mở trên trình duyệt. So với `git show main:src/app/connections/page.tsx`.
2. **Review toàn bộ diff** (`git diff -w main`), nhất là `dispatcher.ts`, `mattermost-adapter.ts`, `supervisor.ts`, `mattermost-ws-worker.ts`, `deep-research.ts`, `submit-research-run.ts`.
3. **Đối chiếu từng mục trong bảng trên với test chặn** ở `boundary-contract.test.ts` và `channels-contract.test.ts`. Chưa ai rà là mục nào cũng có test.
4. **Tài liệu:** chưa cập nhật `docs/CONNECTIONS-AND-AGENTS.md` và mục 5, 6 của `docs/HANDOFF-phase1-boundaries.md`.
5. Commit, push, mở PR: chỉ khi người dùng yêu cầu. Repo GitHub đang công khai.

## Thay đổi hành vi cần ghi vào tài liệu

- Agent không gán skill nào thì không còn nạp skill.
- Agent không còn thấy tool cần duyệt.
- `defaultRole` của kết nối giờ có hiệu lực với team không khớp.

## Chưa thử

Mattermost và Telegram thật, giao diện trên trình duyệt, form sửa MCP, queue `inngest`/`trigger` thật.

## Không làm (Phase 3)

F11 (role khai báo ngay trên server), gán agent cho channel, adapter mới.
