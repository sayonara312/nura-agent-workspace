# Giáo trình Kiến trúc Multi-Agent — Nura Agent Workspace

Tài liệu này tổng hợp **14 bài học thực chiến** đã được cài đặt trực tiếp trong repo `sayonara312/nura-agent-workspace`, theo đúng tư duy kiến trúc AI Agent chuẩn production 2026: **Context Engineering + Harness Engineering + Least Privilege + Durable Execution**.

---

## Tổng quan 6 lớp kiến trúc

```text
1. Interface Layer       Chat multi-turn (/), Admin pages, Mattermost Bot Webhook
2. Governance & Safety   RBAC Scope Matrix, HITL Approvals, Audit Log, Prompt Guard
3. Orchestration         Background Worker (202 Accepted), Cron Scheduler, Cancel API
4. Context & Memory      ContextAssembler (Token Budget + Compaction), Skills, Lessons
5. Model Layer           Dynamic Provider Registry, Fallback Chains, Cost Ledger
6. Tool & Data Layer     Multi-Instance MCP (Mattermost 1/2, GitLab 1/2), LibSQL/Drizzle
```

---

## Danh mục 14 bài học & file tương ứng

### Bài 1 — Contract-first bằng Zod & Context Isolation
- **File:** `src/mastra/schemas/research.ts`, `src/mastra/agents/index.ts`, `src/mastra/workflows/deep-research.ts`
- **Bài học:** Mọi trao đổi giữa các agent phải qua Zod schema để chặn dữ liệu rác. Mỗi `Sub-Researcher` chạy trên context cô lập, chỉ trả JSON `findings + citations` về store chung. Code hậu kiểm URL đảm bảo LLM không thể bịa nguồn trích dẫn.

### Bài 2 — Database & Checkpoint (Drizzle ORM + LibSQL/SQLite)
- **File:** `src/db/schema.ts`, `src/db/index.ts`, `src/db/repository.ts`
- **Bài học:** Không bao giờ chỉ lưu lịch sử chat thô. Tách riêng `research_runs` (trạng thái + snapshot), `research_steps` (audit append-only), và `research_citations` (kho bằng chứng chuẩn hóa). Local dùng SQLite file (`file:./data/nura.db`), lên cloud chỉ cần đổi sang Turso bằng 2 biến env.

### Bài 3 — Background Worker & Durable Execution
- **File:** `src/worker/queue.ts`, `src/worker/research-worker.ts`, `src/app/api/research/route.ts`
- **Bài học:** Tách **Submission (`202 Accepted`) → Execution (worker nền) → Observation (polling + `?thread=`/`?run=` resume)**. Dùng `writeChain` tuần tự hóa thao tác ghi DB để tránh race condition khi nhiều sub-agent chạy song song.

### Bài 4 — Multi-Instance MCP Client & Mattermost Bot Bridge
- **File:** `mcp.servers.example.json`, `src/mastra/mcp/registry.ts`, `src/app/api/integrations/mattermost/webhook/route.ts`
- **Bài học:** Gắn nhiều server nội bộ cùng loại (`mattermost_local_1/2`, `gitlab_local_1/2`) mà không đụng tên tool nhờ namespace tự động `<serverId>_<toolName>`. Dùng `${ENV_VAR}` interpolation (không commit secret), timeout cô lập lỗi từng server (khi VPN đứt).

### Bài 5 — Quản lý kết nối & UI Registry
- **File:** `src/app/connections/page.tsx`, `src/app/api/mcp/servers/route.ts`, `src/app/api/mcp/servers/[id]/route.ts`
- **Bài học:** Pattern *copy-on-write* khi bật/tắt server (không làm bẩn file mẫu `mcp.servers.example.json`). API chỉ trả trạng thái `missingEnvVars`, không bao giờ lộ header/token.

### Bài 6 — Deterministic Eval & Citation Accuracy Scorer
- **File:** `src/mastra/evals/report-scorer.ts`, `src/mastra/evals/run-eval.ts`
- **Bài học:** Luôn xây **tầng Eval rule-based (0 đồng, chạy trong vài mili-giây)** trước LLM-as-a-Judge. Cài **hard gate**: chỉ cần 1 mã `[C#]` bịa đặt → `verdict = FAIL`. Chạy bằng `npm run eval`.

### Bài 7 — Đóng gói Docker Self-Host (LAN nội bộ)
- **File:** `Dockerfile`, `docker-compose.yml`, `.dockerignore`, `next.config.ts` (`output: "standalone"`)
- **Bài học:** Multi-stage build, chạy quyền **non-root (`nextjs`, UID 1001)**, gắn named volume `nura_data:/app/data`, dùng `host.docker.internal:host-gateway` để kết nối Mattermost/GitLab trên mạng nội bộ.

### Bài 8 — Self-Learning Loop có kiểm duyệt (HITL)
- **File:** `src/db/schema.ts` (`agent_lessons`), `src/app/api/lessons/*`, `src/app/lessons/page.tsx`
- **Bài học:** Mọi bài học tự rút ra từ lỗi Eval đều bắt đầu ở `status: "draft"`. Chỉ bài học **`approved`** (tối đa 5 bài mới nhất) mới được nạp vào context agent — chống tự học sai (*context poisoning / silent drift*).

### Bài 9 — RBAC Scope Matrix (Least Privilege)
- **File:** `src/mastra/auth/scopes.ts`, `src/app/permissions/page.tsx`
- **Bài học:** **Không phân quyền bằng câu chữ trong prompt.** Ép quyền ở tầng code bằng phép giao `requestedServers ∩ rolePolicy.allowedMcpServers`. User `viewer` thậm chí không thấy danh sách tool nội bộ.

### Bài 10 — ContextAssembler (Token Budget & Priority Compaction)
- **File:** `src/mastra/context/assembler.ts`
- **Bài học:** Xếp hạng findings theo `confidence` + số trích dẫn. Khi sắp vượt ngân sách token, nén `evidence` trước khi loại bỏ item ưu tiên thấp. Luôn bảo vệ block `required: true`.

### Bài 11 — Cron Scheduling chuẩn múi giờ & Idempotency
- **File:** `src/app/api/schedules/*`, `src/app/schedules/page.tsx`
- **Bài học:** Luôn khai báo IANA `timeZone` tường minh (`Asia/Ho_Chi_Minh`). Advance `nextRunAt` ngay khi enqueue trong `/api/schedules/tick` để chống bắn trùng 2 lần cùng phút.

### Bài 12 — Dynamic Provider Registry & Hot-Reload Model Routing
- **File:** `src/mastra/models/config.ts`, `src/app/api/models/route.ts`, `src/app/models/page.tsx`
- **Bài học:** Agent nhận `model: () => getAgentModel(role)` nên đổi model nóng không cần rebuild. Hỗ trợ fallback chain (`primary → fallback`) và Local LLM (`Ollama`) cho dữ liệu nhạy cảm.

### Bài 13 (Trục 1) — Multi-Turn Threads, Dynamic Agent Registry & Skills
- **File:** `src/db/platform-repository.ts`, `src/mastra/skills/loader.ts`, `src/app/api/threads/*`, `src/app/api/agents/*`, `src/app/api/skills/*`, `src/components/chat-workspace.tsx`, `src/app/agents/page.tsx`
- **Bài học:** Nâng workspace từ *1-shot* lên **multi-turn threads** giữ lịch sử hội thoại, chọn agent động từ DB (`promptVersion` tự tăng mỗi khi sửa prompt), và nạp **Skills theo kiểu Progressive Disclosure** (chỉ nạp metadata trước, chỉ nạp full instructions khi đúng tag/từ khóa).

### Bài 14 (Trục 2, 3 & mở rộng) — Governance, Cost Ledger, LLM Judge, Security Guard, Health & CI
- **Approvals Queue & Audit Log:** `src/db/governance-repository.ts`, `src/app/api/approvals/*`, `src/app/api/audit/route.ts`, `src/app/governance/page.tsx` — cổng duyệt cho hành động *write/destructive* và nhật ký bất biến mọi thao tác cấu hình.
- **Cooperative Run Cancel:** `src/app/api/runs/[id]/cancel/route.ts` — đánh dấu `cancelled` và ghi audit log.
- **Cost & Usage Ledger:** `src/mastra/models/pricing.ts`, `src/app/api/usage/route.ts` (hiển thị trên `/models`).
- **Tier-2 Semantic Eval (LLM-as-a-Judge):** `src/mastra/evals/llm-judge.ts` — kiểm chứng *groundedness* (tự bỏ qua an toàn khi chưa có API key).
- **Prompt Injection & Secret Redaction Guard:** `src/mastra/security/prompt-guard.ts` — lọc/che khóa API (`sk-`, `glpat-`, `ghp_`, `Bearer`) trên dữ liệu web trước khi đưa vào context LLM.
- **Health Check & CI:** `src/app/api/health/route.ts` (nối với `Dockerfile HEALTHCHECK`) và `.github/workflows/ci.yml` (`tsc`, `eval`, `build` tự động mỗi lần push).

---

## Checklist trước khi vận hành thật (Production)
1. Đặt SSO / OIDC (vd: GitLab OAuth hoặc reverse proxy xác thực) phía trước app thay cho header `x-nura-role`.
2. Đổi `QUEUE_PROVIDER` từ `local` sang **Inngest / Trigger.dev** (hoặc Redis/BullMQ worker container) để job không mất khi restart.
3. Tạo token GitLab / Mattermost với quyền tối thiểu (*least privilege*) — tách riêng token Read và token Write.
4. Gắn `CRON_SECRET` và `MATTERMOST_WEBHOOK_TOKENS` trong `.env.local`.
5. Giữ `npm run eval` trong CI và bổ sung bộ test case thật từ các sự cố nội bộ đã gặp.
