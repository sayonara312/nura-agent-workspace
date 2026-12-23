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
