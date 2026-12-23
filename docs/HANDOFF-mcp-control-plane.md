# Handoff — MCP Gateway Control Plane (`/connections`)

> Tạo lúc session chạm ngưỡng context ~152K (R1). Session mới đọc file này là làm tiếp được ngay, không cần đọc lại toàn bộ lịch sử.

## 1. Đã hoàn thành & đã kiểm chứng trong session trước

- **Xóa nhánh fake/demo runtime & shift-left (`test:no-fake`):**
  - `src/mastra/models/credentials.ts`: thêm `checkLiveResearchReadiness()`, sửa `configured` cho `requiresBaseUrlOnly` (Ollama) thành `Boolean(rawBaseUrl)`.
  - `src/worker/research-worker.ts`: xóa `runDemoJob`, `delay`, siết `mode: "live"` (fail-closed nếu `mode !== "live"`).
  - 5 API routes bỏ `hasLiveKeys()` cục bộ & fallback `"demo"`, đổi sang trả `503 LIVE_KEYS_MISSING`: `research`, `threads/[id]/messages`, `schedules/[id]`, `schedules/tick`, `integrations/mattermost/webhook`.
  - `src/mastra/mcp/registry.ts`: bỏ fallback sang `mcp.servers.example.json`.
  - Xóa file local gitignored `mcp.servers.json` chứa 4 server mẫu.
  - `src/db/index.ts`: `seedAgents` đổi `allowedMcpServersJson` từ `gitlab_local_1/2`, `mattermost_local_1/2` sang `[]`.
  - `src/app/permissions/page.tsx`: đồng bộ hiển thị với `/api/mcp/servers` thật.
  - `src/mastra/governance/no-fake-data-contract.test.ts` + script `test:no-fake` nối vào `npm run test:contracts`.
- **Đã tách session riêng cho phần Database:** `Quản lý Database` (`dac4af9d-845f-41d7-bdfe-69585aa4722f`).
- **Đã tạo bước đầu của MCP Control Plane:**
  - `src/mastra/mcp/catalog.ts` — 10 template mẫu cho 8+ nền tảng (`mattermost`, `gitlab`, `github`, `notion`, `slack`, `linear`, `jira`, `postgres`, `custom`). Chỉ là blueprint cho nút "Thêm kết nối", **không** bao giờ nạp vào `loadMcpRegistryConfig()`.

## 2. Việc còn lại (chưa làm)

1. **`src/mastra/mcp/registry.ts`:**
   - Mở rộng enum `platform` khớp `catalog.ts` (9 giá trị).
   - Thêm `toolPolicies?: Record<string, { enabled?: boolean; requireApproval?: boolean }>`.
   - Thêm SSRF guard cho URL `http` (`validateMcpHttpUrl` — chặn `file:/ftp:`, `169.254.169.254`, `metadata.google.internal`...).
   - Thêm `classifyToolRisk(toolName, desc)` → `"read" | "write" | "delete"`.
   - Thêm CRUD: `createMcpServer`, `updateMcpServer`, `deleteMcpServer`, `setMcpToolPolicy`.
   - Thêm `exportRedactedMcpConfig()`, `importMcpConfig()` (giữ lại secret cũ khi gặp placeholder).
   - Thêm `probeMcpServerDraft(entry)` (dry-run không ghi file) và `invokeMcpToolSafe(serverId, toolName, args)` (qua `sanitizeUntrustedContent`, tracking `healthy/degraded/unhealthy`, latency, tỷ lệ lỗi JSON-RPC `isError`).
   - Lọc bỏ tool bị disable trong `discoverMcpTools()`.
2. **API routes (`src/app/api/mcp/servers/`):**
   - `route.ts`: `GET` trả thêm `catalog` + hỗ trợ `?export=1` (đã che secret); `POST` bảo vệ bởi `canManageMcp` + `audit_logs` hỗ trợ `create`, `probe_draft`, `import`.
   - `[id]/route.ts`: `PATCH` hỗ trợ bật/tắt, sửa config, cập nhật `toolPolicy`, và `action: "call_tool"` (Tool Playground); `DELETE` xóa server + `audit_logs`.
3. **UI (`src/app/connections/`):**
   - `components/mcp-setup-drawer.tsx`: form Thêm/Sửa từ template catalog (transport toggle, URL/command, env vars hints, link docs, dry-run "Test kết nối", Lưu).
   - `components/mcp-tools-drawer.tsx`: trạng thái sức khỏe (`healthy/degraded/unhealthy`), latency, tỷ lệ `isError`, tên `missingEnvVars`, danh sách tool kèm badge rủi ro (`read`/`write`/`delete`) + toggle enable/`requireApproval`, và **Tool Playground**.
   - `page.tsx`: thêm nút Thêm kết nối, Import/Export, lọc đủ platform, bảng kết nối thật (rỗng khi chưa có `mcp.servers.json`), lưới **Thư viện nền tảng phổ biến** để click vào setup ngay.
4. **Shift-left & kiểm chứng:**
   - Cập nhật `API_RBAC_MATRIX` trong `src/mastra/auth/api-rbac-contract.test.ts` cho `POST /api/mcp/servers` và `DELETE /api/mcp/servers/[id]`.
   - Tạo `src/mastra/mcp/mcp-control-plane.test.ts` + script `test:mcp` trong `package.json` (nối vào `test:contracts`).
   - Chạy `test:mcp`, `test:no-fake`, `test:tools`, `test:schema`, `test:layout`, `lint`, `build`.

## 3. Lưu ý ngoài phạm vi

- `POST /api/i18n/translate` đang chưa map trong `API_RBAC_MATRIX` (lỗi có sẵn từ trước, không thuộc task này).
