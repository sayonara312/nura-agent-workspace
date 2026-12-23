# Ranh giới: Kết nối (`/connections`), Agent (`/agents`) và Quyền (`/permissions`)

Tài liệu 1 trang chốt rõ trách nhiệm của 3 thực thể và công thức tính **quyền hiệu lực (Effective Access)** trong Nura Agent Workspace.

## 1. Bảng phân trách nhiệm

| Thực thể | Nơi quản lý | Chứa gì | Không làm gì |
|---|---|---|---|
| **Connection (MCP Server)** | `/connections` (`mcp.servers.json`) | Nguồn tool thật (HTTP hoặc STDIO bridge), secrets/`${ENV_VAR}`, health/latency, `toolPolicies` (`enabled`, `requireApproval`) | Không quyết định prompt, model hay role nào được gọi |
| **Agent (Agent Profile)** | `/agents` (`agent_profiles` DB) | Vai trò (`rolePrompt`), `modelRole`, `tokenBudget`, `skillIds`, danh sách `allowedMcpServers` (chọn từ `/connections`) | Không tự tạo kết nối mới, không tự nâng quyền vượt trần của Role |
| **Role (RBAC Policy)** | `/permissions` (`src/mastra/auth/scopes.ts`) | Trần quyền tối đa (`allowedMcpServers`, `canManageMcp`, `canApproveLessons`, `canManageModels`, `canDecideApprovals`, `canManageDatabase`) | Không thay đổi cấu hình từng server hay prompt của agent |

## 2. Công thức Quyền hiệu lực (Zero Escalation)

Một **Agent** chỉ được gọi tool của một **MCP Server** khi thỏa mãn **đồng thời cả 3 lớp**:

```text
Effective MCP Access = (Connection đang tồn tại & enabled & đủ env)
                     ∩ (Agent.allowedMcpServers)
                     ∩ (ROLE_POLICIES[callerRole].allowedMcpServers)
```

Mọi tool vượt qua 3 lớp đều bị lọc thêm bởi `toolPolicies[toolName].enabled !== false` và bọc qua `sanitizeUntrustedContent()`.

## 3. Lý do bị chặn (hiển thị trên UI)

- `unknown_server`: Agent đang tham chiếu một Server ID không tồn tại trong `/connections`.
- `disabled`: Kết nối tồn tại nhưng đang tắt công tắc `enabled`.
- `missing_env`: Kết nối thiếu biến môi trường (`${ENV_VAR}`).
- `blocked_by_role`: Trần quyền của `callerRole` không cho phép Server ID đó.

## 4. Ràng buộc cứng trong API

- `POST /api/agents` và `PATCH /api/agents/[id]` kiểm tra `allowedMcpServers` qua `validateAgentServerAssignment()`:
  - Chặn wildcard `"*"` đối với mọi role khác `admin` (`403`).
  - Chặn gán Server ID không tồn tại trong `/api/mcp/servers` (`400`).
  - Chặn gán Server ID vượt trần `ROLE_POLICIES[callerRole]` (`403`).

> Lưu ý: `ROLE_POLICIES` hiện là cấu hình tĩnh trong code (`src/mastra/auth/scopes.ts`) để đảm bảo fail-closed và kiểm chứng được bằng `test:rbac`. Trang `/permissions` chỉ hiển thị đối chiếu tĩnh + thực tế từ `/api/mcp/servers` và `/api/agents`.

## 5. Phạm vi MCP của một lần chạy (chat, `/api/research`)

Một luật duy nhất: `resolveRunMcpScope(role, requested)` trong `src/mastra/auth/effective-mcp.ts`.

| `requested` (agent `allowedMcpServers` hoặc `serverIds`) | Kết quả |
|---|---|
| không gửi, hoặc chứa `"*"` | toàn bộ trần của role |
| `[]` hoặc chỉ toàn chuỗi trắng | không server nào |
| danh sách ID | giao với trần của role |

- Agent có danh sách rỗng (ví dụ agent seed `gitlab-mr-auditor`) không dùng MCP cho tới khi được gán server ở `/agents`.
- Chat: agent không tồn tại trả `404 AGENT_NOT_FOUND`, agent đã tắt trả `409 AGENT_DISABLED`, không ghi message hay tạo run.

## 6. Control plane MCP

- Playground `call_tool`: server phải nằm trong trần của role (`403`, audit `mcp.tool_call_denied`) và đang bật; tool cần phê duyệt (`requireApproval`, mặc định bật cho tool xóa) bị từ chối.
- Chỉ `admin` được thêm lệnh STDIO (`create`, `probe_draft`, `import`) hoặc sửa `transport` / `command` / `args` / `env` của server STDIO (`403`, audit `mcp.stdio_denied`). `infra` vẫn bật/tắt, đổi nhãn qua API, đổi tool policy, xóa. Form sửa trên UI gửi toàn bộ cấu hình nên chỉ `admin` lưu được server STDIO.
- `${VAR}` chỉ đọc biến có tiền tố `MCP_`, `MM_`, `MATTERMOST_`, `GITLAB_`, `GITHUB_`, `NOTION_`, `SLACK_`, `LINEAR_`, `JIRA_`, `POSTGRES_`, hoặc khai trong `MCP_ENV_ALLOWLIST`. `MCP_CONFIG_PATH`, `MCP_ENV_ALLOWLIST`, `MATTERMOST_WEBHOOK_TOKENS`, `MATTERMOST_INFRA_TEAMS`, `MATTERMOST_PRODUCT_TEAMS` cần khai rõ. Biến bị cấm được báo giống biến thiếu.
- Server HTTP: `${VAR}` trong `url` hoặc `headers` gửi giá trị biến tới origin (scheme + host + port) của URL. Chỉ `admin` được tạo cặp (origin, biến) mới qua `create`, `probe_draft`, `import`, `PATCH`. Role khác dùng lại cặp đã có trong cấu hình đang lưu, hoặc cặp của mẫu catalog có `vendorHosted` (Notion, Linear); còn lại `403`, audit `mcp.env_target_denied`.
- Header đã lưu chỉ dùng cho đúng origin của nó (mọi role). Khi URL đổi origin, `PATCH` phải gửi lại `headers` (`{}` để bỏ), và `__REDACTED__` không được khôi phục (`400`). Đổi path cùng origin giữ nguyên header.
- `GET /api/mcp/servers`: `?probe=1` và `?export=1` cần `canManageMcp` (audit `mcp.read_denied`). Role khác chỉ thấy danh sách không có `url`, `command`, `args`, `headerKeys`, `envKeys`.
- Secret trong `args`, `url`, `headers`, `env` hiển thị là `__REDACTED__`. Khi sửa hoặc import, giá trị này được khôi phục nếu khớp bản đang lưu; không khớp thì `400` và không ghi file.

## 7. Kênh ngoài (Mattermost, Telegram)

- Webhook Mattermost đi qua `ChannelDispatcher`; kết nối được xác định bằng token (`webhookTokenEnv`, mặc định `MATTERMOST_WEBHOOK_TOKENS`). Không có file registry thì dùng `mattermost_default`. Registry lỗi: `503`; token sai hoặc khớp nhiều kết nối: `401`; kết nối tắt: `403`; không mở được kho chống trùng: `503 DEDUP_STORE_UNAVAILABLE`.
- Chống trùng bền theo `(connectionId, externalEventId)` bằng SQLite, dùng chung giữa webhook và worker.
- `npm run worker:mattermost` từ chối khởi động khi có file channel registry; dùng `npm run worker:channels`.
- `teamRoleMap` của Telegram dùng **chat ID** (ví dụ `"-10012345"`), không dùng tên nhóm hay username.
- Nhãn team, kênh, người gửi được làm sạch bằng `sanitizeInlineLabel()`; mọi query vào queue và DB đi qua `sanitizeUntrustedContent()`.
- Kiểm chứng: `npm run test:boundary`.
