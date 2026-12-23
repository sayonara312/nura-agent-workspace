# Handoff: Phase 1 — Bịt lỗ hổng & nối nguồn sự thật (Channels / MCP / Agents)

> Nguồn: review kiến trúc 2026-12-23. Người dùng đã duyệt cả Phase 1 (F1–F8, F10).
> Phase 2 và 3 chưa làm, xem mục 5. Session mới đọc file này là đủ để làm tiếp.

## 1. Kết quả cần đạt

Mỗi phản ví dụ dưới đây phải thành contract test và phải bị chặn. Mọi test cũ, `tsc`, `lint`, `build` vẫn xanh.

| # | Phản ví dụ đã chạy được trước khi sửa |
|---|---|
| F1 | `infra` gửi `probe_draft` STDIO chạy lệnh bất kỳ; header `${BIEN_ENV}` gửi giá trị biến tới URL bất kỳ |
| F2 | `infra` dùng `call_tool` chạy tool xóa trên server đang tắt, ngoài scope, có `requireApproval` |
| F3 | Agent có `allowedMcpServers=[]`, ID không tồn tại, hoặc đã tắt vẫn nhận mọi server của role |
| F4 | Webhook và worker cũ bỏ qua channel registry (`enabled:false`, `teamRoleMap`) |
| F5 | Webhook và worker cũ chống trùng trong RAM; cùng một post tạo 2 run |
| F6 | Telegram tra `teamRoleMap` theo tên nhóm hoặc username do người dùng tự đặt |
| F7 | Tên nhóm/team/người gửi, và câu hỏi từ 4 route web, vào queue mà chưa sanitize |
| F8 | Cả 4 bản kiểm tra URL để lọt IPv4-mapped IPv6 (`[::ffff:169.254.169.254]`), `[febf::1]` |
| F10 | `GET /api/mcp/servers` không kiểm tra quyền; `args` và URL lộ secret |

## 2. Ràng buộc

- Fail-closed khi thiếu env/token. Không cấp `admin` từ kênh ngoài. Giữ `sanitizeUntrustedContent()`, SSRF guard, dedup bền `(connectionId, externalEventId)` qua `SqliteChannelEventStore`.
- **Không đổi** hành vi của `resolveAllowedMcpServers()`: `invariant-fuzz.test.ts:489` bắt buộc `admin` + danh sách trắng = `undefined`. Luật mới nằm ở hàm bọc ngoài.
- Không commit, không stash, không đổi branch. Repo đang có nhiều thay đổi chưa commit của người dùng: chỉ sửa đúng phần cần.
- Không làm việc của Phase 2/3 (không tạo `submitResearchRun`, không viết lại worker cũ, không tách trang `/connections`).
- Test không được đụng `data/nura.db`, `mcp.servers.json`, `.env.local`; dùng thư mục tạm như `api-rbac-contract.test.ts:9-16`.
- `AGENTS.md`: đọc hướng dẫn trong `node_modules/next/dist/docs/` trước khi sửa route Next.js.

## 3. Thiết kế đã chốt

### 3.1 SSRF: một lõi (`src/mastra/models/ssrf-guard.ts`) — F8
- Phân tích IPv6 thành 8 nhóm 16 bit. Rút IPv4 nhúng từ `::ffff:0:0/96`, `::/96` và `64:ff9b::/96` rồi áp cùng luật IPv4. Chặn link-local bằng `fe80::/10`, ULA bằng `fc00::/7`; chỉ xét khi host thật sự là IPv6 (hiện `startsWith("fc")` chặn nhầm tên miền như `fcexample.com`).
- **Luôn chặn, kể cả `allowLocal: true`:** link-local, metadata, `0.0.0.0/8`, `::`, host `metadata`.
- `validateMcpHttpUrl`, `resolveMattermostConfig`, bridge `mattermost-stdio.ts` gọi lõi này với `{ allowLocal: true }`; xóa các `BLOCKED_HOSTS` / `isIpv4LinkLocal` / `isIpv6Blocked` cục bộ. Giữ kiểu lỗi và tiền tố thông báo cũ (`MattermostConfigError`, `Blocked MATTERMOST_URL host`, `Blocked MCP HTTP URL host … SSRF`), giữ nhánh `${ENV}` → `null`.

### 3.2 Quyền MCP: một luật (`src/mastra/auth/effective-mcp.ts`) — F2, F3
- `isServerInRoleScope(role, id)`: nơi duy nhất trả lời "role này có được dùng server này không". `computeEffectiveMcpAccess`, `validateAgentServerAssignment`, `call_tool` cùng dùng.
- `resolveRunMcpScope(role, requested: string[] | undefined)`:
  - `undefined` hoặc chứa `"*"` → `resolveAllowedMcpServers(role)`
  - rỗng, hoặc chỉ toàn chuỗi trắng → `[]`
  - còn lại → `resolveAllowedMcpServers(role, danh sách đã làm sạch)`
- Route chat và `/api/research` dùng hàm này. `serverIds: []` nghĩa là không có server.
- Route chat: agent không tồn tại → `404` `AGENT_NOT_FOUND`; agent đã tắt → `409` `AGENT_DISABLED`. Trả lời **trước** khi ghi message hay tạo run. Kiểm tra trước bước readiness.

### 3.3 Playground `call_tool` — F2
- Route: server ngoài scope của role → `403` + audit `mcp.tool_call_denied` (`reason: "blocked_by_role"`).
- `invokeMcpToolSafe`: từ chối khi `entry.enabled === false` (trước khi mở kết nối); từ chối khi `policy?.requireApproval ?? risk === "delete"` là true (sau khi biết mô tả tool, **trước** khi gọi `execute`). Trả `ok:false, isError:true` kèm lý do.

### 3.4 STDIO và biến môi trường — F1
- Chỉ `admin` được đưa lệnh STDIO vào hệ thống: `create`, `probe_draft`, `import` có bất kỳ entry `stdio`, và `PATCH` khi kết quả là `stdio` mà payload có `transport`, `command`, `args` hoặc `env`. Role khác → `403` + audit `mcp.stdio_denied`. `infra` vẫn bật/tắt, đổi nhãn, đổi tool policy, xóa.
- `interpolateEnv` chỉ thay biến nằm trong danh sách cho phép, so sánh theo chữ hoa:
  - Mặc định: tiền tố `MCP_`, `MM_`, `MATTERMOST_`, `GITLAB_`, `GITHUB_`, `NOTION_`, `SLACK_`, `LINEAR_`, `JIRA_`, `POSTGRES_`.
  - Luôn loại, trừ khi được khai rõ trong biến dưới: `MCP_CONFIG_PATH`, `MCP_ENV_ALLOWLIST`, `MATTERMOST_WEBHOOK_TOKENS`, `MATTERMOST_INFRA_TEAMS`, `MATTERMOST_PRODUCT_TEAMS`.
  - Thêm tên khác bằng `MCP_ENV_ALLOWLIST` (cách nhau dấu phẩy, tên đầy đủ).
- Biến không được phép báo **giống hệt** biến thiếu: đưa tên vào `missing`, không cho biết biến có tồn tại không. Thông báo lỗi nhắc tới `MCP_ENV_ALLOWLIST`.

### 3.5 `GET /api/mcp/servers` — F10
- `?probe=1` và `?export=1` cần `canManageMcp`; bị từ chối → `403` + audit `mcp.read_denied`.
- Danh sách thường: ai cũng xem được, nhưng chỉ role có `canManageMcp` mới thấy `url`, `command`, `args`, `headerKeys`, `envKeys`.
- Che secret bằng `__REDACTED__` trong cả danh sách lẫn export:
  - `args`: `--khóa=giá trị` và cặp `--khóa giá-trị` khi khóa chứa `token|key|secret|password|passwd|auth|credential`; chuỗi khớp mẫu secret đã biết; mật khẩu trong connection string. Giữ nguyên giá trị là `${ENV}`.
  - `url`: giá trị query param (trừ `${ENV}`).
- Khi sửa hoặc import mà giá trị gửi lên còn `__REDACTED__`: khôi phục từ giá trị cũ có bản che trùng khớp; không khớp thì báo lỗi `400`, không ghi `__REDACTED__` vào file.
- Trang `/connections`: hiện thông báo lỗi khi probe bị `403`.

### 3.6 Webhook Mattermost đi qua Dispatcher — F4, F5
- Route đọc `loadChannelRegistryConfig()`, lấy các kết nối `mattermost`, xác định kết nối **bằng token** (`webhookTokenEnv`, mặc định `MATTERMOST_WEBHOOK_TOKENS`; so sánh bằng `matchesAnyToken`).
  - Registry `empty`: dùng kết nối ảo `mattermost_default` (`mode: "webhook"`, `defaultRole: "viewer"`) để bản cài chỉ có webhook vẫn chạy.
  - Registry `malformed` → `503`. Không token nào được cấu hình → `401` như cũ. Token sai → `401`. Token khớp nhiều kết nối → `401`, `reason: "ambiguous_connection"`. Kết nối đang tắt → `403`, `reason: "connection_disabled"`. Tất cả ghi audit `webhook.mattermost_denied`.
- Tạo `NormalizedInboundEvent`: `externalEventId` = `post_id`, không có thì `trigger:<trigger_id>`, không có nữa thì UUID. `userId` = `user_id` hoặc `user_name`.
- Adapter trả lời nhẹ (file mới trong `channels/adapters/`), gom tin trả lời đã sanitize để đưa vào HTTP response. Không cần bot token.
- Dispatcher dùng chung một `SqliteChannelEventStore` cho cả tiến trình, khởi tạo khi cần; giữ giới hạn 20 yêu cầu/phút. Store không mở được → `503` `DEDUP_STORE_UNAVAILABLE`.
- Giữ mã HTTP cũ: trùng → `200` `duplicate:true`; quá nhanh → `429` `RATE_LIMITED`; quá ngắn → `200`; thiếu khóa → `503` `LIVE_KEYS_MISSING` kèm `missing`. Nhận thành công vẫn ghi audit `webhook.mattermost_accepted`.
- `SqliteChannelEventStore` phải chạy được trong bản build Next.js; nếu `createRequire` không chạy khi đóng gói thì dùng `process.getBuiltinModule`.

### 3.7 Worker cũ `mattermost-ws-worker.ts` — F4, F5 (sửa tối thiểu)
- Chỉ sửa `main()` và kiểu của `deduplicator` (interface có `tryAcquire(id)`): khi có file channel registry (`file` hoặc `malformed`) thì **từ chối khởi động**, hướng dẫn dùng `npm run worker:channels`; còn lại dùng `SqliteChannelEventStore` với `connectionId` `mattermost_default`.
- Tách logic này thành hàm export được để test. `test:mattermost` giữ nguyên.

### 3.8 Telegram và nhãn nguồn — F6, F7
- `NormalizedInboundEvent` thêm `roleScopeKey?: string` (định danh do nền tảng cấp). `resolveChannelRole` dùng `roleScopeKey ?? teamDomain`. Telegram đặt `roleScopeKey = String(chat.id)`.
- `channels-contract.test.ts:610` đang map theo tên nhóm `ops`, tức là khóa cứng đúng lỗ hổng. Đổi **duy nhất** khóa đó thành `"-10012345"`, giữ mọi assertion.
- `prompt-guard.ts` thêm `sanitizeInlineLabel(raw, max = 80)`: sanitize, đổi xuống dòng và `[` `]` thành khoảng trắng, cắt độ dài. Dùng cho team, kênh, người gửi trong `dispatcher.ts` và `mattermost-shared.ts`; cộng `injectionHits`/`redactedCount` của nhãn vào audit của dispatcher.
- Điểm chặn chung cho mọi nơi tạo run: sanitize `query` trong `enqueueResearchJob()` và `createResearchRun()`.

## 4. Test và tài liệu

- File mới `src/mastra/governance/boundary-contract.test.ts`, script `test:boundary`, nối vào `test:contracts`. Mỗi F ở mục 1 có ít nhất một test chặn, và một test cho trường hợp hợp lệ vẫn chạy.
- Cập nhật `docs/CONNECTIONS-AND-AGENTS.md` (luật mới) và `.env.example` (`MCP_ENV_ALLOWLIST`, `CHANNEL_CONNECTIONS_CONFIG_PATH`, `CHANNEL_EVENT_STORE_DB_PATH`).
- Chạy: `test:contracts`, `test:channels`, `test:mattermost`, `test:invariants`, `test:models`, `test:l4`, `test:db`, `eval`, `lint`, `tsc`, `build`.

## 5. Để lại cho sau

- **Phase 2 (đang trên nhánh `phase2-run-pipeline`, chưa commit):** `submitResearchRun`; thu gọn worker cũ; `requireApproval` khi agent chạy (F9); `rolePrompt`/`modelRole`/`tokenBudget` (F12); `defaultRole`/`rateLimit` theo kết nối (F13); trạng thái `FAIL` và `degraded` (F14); mất tin khi queue lỗi, tiến trình MCP không đóng, skill trống = tất cả (F15); tách `/connections`. Xem chi tiết tại `docs/HANDOFF-phase2-run-pipeline.md`.
- **Phase 3:** khai báo role được dùng ngay trên server thay cho ID gắn cứng (F11); gán agent cho channel; adapter mới.

## 6. Trạng thái (2026-12-23)

- [x] Code · [x] Test mới (`test:boundary` 17/17) · [x] Chạy lại phản ví dụ, đều bị chặn · [x] Thử trên bản build
- [x] Toàn bộ test, `eval`, `lint`, `tsc`, `build` xanh. Hai lỗi đỏ có từ trước Phase 1 được sửa trong commit nền:
  - `test:hardening`: số bảng 15 → 16 (thêm `channel_inbound_events`).
  - `test:layout`: màu nhấn sáng của `tactile-hardware` (`#dc4900`, hover `#c23f00`) và `chrome-y2k` (`#458d00`) đạt tương phản 3.0.
- [x] Commit trên nhánh `phase1-boundaries`: một commit nền (thay đổi có sẵn) và một commit Phase 1. Chưa push.
- Chưa thử: Mattermost/Telegram thật, giao diện trên trình duyệt.

### Đã vá sau Phase 1 (2026-12-23)

Cả hai lỗ từng ghi ở mục rủi ro đã bị chặn, có test trong `boundary-contract.test.ts` (`test:boundary` 21/21):

- **Đổi origin giữ header cũ.** Header đã lưu không đi theo sang origin khác (`PATCH` và `import`, mọi role). `PATCH` không gửi lại `headers` hoặc gửi `__REDACTED__` thì `400`.
- **Biến env tới URL tự chọn.** `denyNewEnvTargetUnlessAdmin()` (`control-access.ts`): chỉ `admin` tạo được cặp (origin, biến) mới. Khác thiết kế đề xuất một điểm: chỉ tin mẫu catalog có `vendorHosted` (Notion, Linear), vì các mẫu còn lại dùng domain ví dụ (`your-*.company.com`) thuộc người khác.

### Rủi ro còn lại

- Cặp (origin, biến) đã có trong `mcp.servers.json` từ trước bản vá được coi là đã duyệt. `admin` nên rà file một lần.
- Luật tính theo origin, không theo path. Nếu một host dùng chung cho nhiều bên (chia theo path), `infra` đổi path được và header đi theo.
- `health.lastError` trong `GET /api/mcp/servers` vẫn hiện cho mọi role (đọc code, chưa thử).
- URL chứa `${VAR}` mà sau khi thay biến thành URL sai thì thông báo lỗi có thể in giá trị biến (`validateMcpHttpUrl`; đọc code, chưa thử). Giờ chỉ xảy ra với cặp `admin` đã tạo mà cấu hình sai.

### Thay đổi hành vi cần biết

- `infra` không còn chạy được `call_tool` trên server ngoài danh sách ID gắn cứng trong `scopes.ts` (F11, Phase 3), kể cả `mattermost_bot`.
- `infra` không lưu được server STDIO qua form, vì form gửi cả cấu hình khởi chạy.
- Agent có danh sách server rỗng không dùng MCP nữa.
- `teamRoleMap` của Telegram phải dùng chat ID.
- URL MCP/Mattermost/provider có `user:pass@`, hoặc host `0.0.0.0`, bị từ chối.
- `DATABASE_URL` từ xa cần `CHANNEL_EVENT_STORE_DB_PATH`, nếu thiếu thì webhook trả `503`.
- `infra` muốn gửi `${BIEN}` tới một host mới (kể cả tạo từ mẫu Mattermost/GitLab/Jira HTTP lần đầu) phải nhờ `admin`. Xóa server cuối cùng dùng một cặp thì tạo lại cũng cần `admin`.
- Form sửa server HTTP: xóa hết dòng header giờ xóa thật (trước đây vẫn giữ header cũ).

### Phase 2 (2026-12-23, nhánh `phase2-run-pipeline`, chưa commit)

- Đã hoàn tất các mục đã duyệt: `submitResearchRun` (5 đường tạo run), F9 (ẩn tool `requireApproval` khỏi agent), F12 (chat truyền `rolePrompt`/`modelRole`/`tokenBudget`), F13 (`rateLimit` theo kết nối, `defaultRole` có hiệu lực với team không khớp), F14 (trạng thái `error`/`degraded`/`healthy`), F15 (nhả dedup/báo gửi lại/webhook `503`/giữ offset Telegram, đóng MCP sau discovery, skill trống = không skill), worker cũ là vỏ mỏng trên `MattermostChannelAdapter` + `ChannelDispatcher`, tách `/connections` thành component giữ nguyên giao diện và hành vi.
- Đã kiểm tra đối chiếu: từng mục đều có test chặn trong `boundary-contract.test.ts` (P2-1..P2-9) và `channels-contract.test.ts` (F13, F14, F15a).
- Chi tiết và danh sách chưa thử thật xem `docs/HANDOFF-phase2-run-pipeline.md`.
