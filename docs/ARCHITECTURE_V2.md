# Kiến trúc Đích V2 — `nura-agent-workspace`

> Bản vẽ chuẩn thay thế kiểu phát triển phản xạ ("thiếu gì vá đó"). Mọi thay đổi ở lõi runtime, phân quyền session, bộ nhớ ngữ cảnh, Domain Pack hoặc UI đều bám theo tài liệu này trước khi viết code. Tài liệu hiện trạng cũ: [ARCHITECTURE.md](ARCHITECTURE.md).

---

## 1. Bản chất sản phẩm & Nguyên tắc cứng

### Định vị sản phẩm
`nura-agent-workspace` là **nền tảng AI Agent nội bộ đa kênh** phục vụ 4 nhu cầu cốt lõi:

1. **Dữ liệu kênh nội bộ:** Kết nối và thao tác trên Mattermost, GitLab, các MCP server nội bộ, webhook và Telegram theo đúng quyền.
2. **Nhiều session riêng biệt theo người dùng:** Mỗi người dùng có danh sách hội thoại riêng, phân quyền sở hữu và cô lập dữ liệu chặt chẽ giữa các cá nhân/nhóm.
3. **Chạy lịch định kỳ tin cậy:** Cron gắn timezone, tham số động qua 1 cú pháp chuẩn `{{key}}` kết hợp `paramsJson`, kiểm tra fail-closed ngay khi lưu lẫn khi chạy.
4. **Hiểu nhiều tầng ngữ cảnh:** Nắm được hội thoại dài, ngữ cảnh kênh/nhóm, và ký ức dài hạn có phạm vi thay vì cắt cụt chuỗi tin nhắn.

### Nguyên tắc kiến trúc cứng (không thương lượng)
- **Extensible by default:** Không nhét rule, regex hay alias của một bài toán cụ thể vào lõi chung; mọi nghiệp vụ riêng đi qua **Domain Pack**.
- **Code-enforced security:** Phân quyền, cô lập session, budget cap, và secret redaction ép bằng code ở boundary/repository — không dựa vào lời nhắc trong prompt.
- **Radical subtraction:** Ít trang UI, **1 runtime duy nhất**, **0 đường chạy trùng lặp** giữa Web, kênh ngoài và lịch chạy.
- **Giữ vững thành quả bảo mật hiện có:** `minAgentRole`, `resolveAllowedMcpServers`, `redactSecrets`, `enforceBudgetCap`, 3-tier model routing, và `1.210` invariant tests.

---

## 2. Chẩn đoán thực trạng repo (6 điểm gãy đã kiểm chứng)

| # | Điểm gãy | Dẫn chứng thực tế | Hệ quả |
|---|---|---|---|
| **1** | **Thiếu Identity & Cô lập Session người dùng** *(nghiêm trọng nhất)* | [schema.ts](../src/db/schema.ts) (`threads`) thiếu `ownerUserId`, `teamId`, `visibility`. [threads/route.ts](../src/app/api/threads/route.ts) (`GET`) không lọc theo user/role; [threads/[id]/route.ts](../src/app/api/threads/%5Bid%5D/route.ts) (`GET`/`PATCH`) và [messages/route.ts](../src/app/api/threads/%5Bid%5D/messages/route.ts) (`POST`) không kiểm tra quyền sở hữu. [scopes.ts](../src/mastra/auth/scopes.ts) chỉ có 4 role tĩnh và hardcode `mattermost_local_1`, `gitlab_local_1`. | Bất kỳ `viewer` nào cũng đọc được toàn bộ thread của người khác, kênh Mattermost và lịch chạy `infra`/`admin`. |
| **2** | **Đứt gãy tầng giữa — chỉ có 2 cực đoan, thiếu `tool_agent`** | Kênh ngoài ([direct-agent-reply.ts](../src/mastra/channels/direct-agent-reply.ts)) chỉ gọi `agent.generate(prompt)` thuần: **0 tool, 0 MCP, 0 skill, không dùng `assembler.ts`, không ghi `usage_ledger`/budget cap**. Web ([intent-router.ts](../src/mastra/chat/intent-router.ts)) và Schedule ([resolve-job.ts](../src/mastra/schedules/resolve-job.ts)) lại đẩy mọi yêu cầu không chào hỏi vào **duy nhất 1 pipeline cứng 862 dòng** ([deep-research.ts](../src/mastra/workflows/deep-research.ts)) gồm 4 agent cố định ([agents/index.ts](../src/mastra/agents/index.ts)). | Hỏi nhanh dữ liệu kênh nội bộ thì mất vài phút hoặc trả lời suông không gọi được tool. |
| **3** | **Lệch pha giữa `AgentProfile` và thực thi** | `AgentProfile` ([platform-repository.ts](../src/db/platform-repository.ts)) khai báo `allowedMcpServers`, `skillIds`, `tokenBudget`, `modelRole`, nhưng `direct-agent-reply.ts` bỏ qua `MCP`/`skills`/`tokenBudget`; `resolve-job.ts` bỏ qua `skills`; [skills/loader.ts](../src/mastra/skills/loader.ts) chỉ match chuỗi con `includes()` thô sơ. | Cấu hình trên UI không phản ánh đúng hành vi khi chạy trên Mattermost hoặc lịch định kỳ. |
| **4** | **Ngữ cảnh & Bộ nhớ mới ở mức cắt chuỗi** | Web cắt `.slice(-6)` x `260` ký tự ([messages/route.ts](../src/app/api/threads/%5Bid%5D/messages/route.ts)); kênh ngoài cắt `.slice(-8)` x `600` ký tự ([direct-agent-reply.ts](../src/mastra/channels/direct-agent-reply.ts)). `agent_lessons` là bảng toàn cục (`getApprovedLessonsForContext(5)`), chưa tách system prefix cố định để tận dụng prompt caching. | Mất ngữ cảnh ở hội thoại dài; ký ức dễ nhiễm chéo giữa các phòng ban/người dùng; tốn token không cần thiết. |
| **5** | **Rule đặc thù 1 bài toán chảy vào lõi eval chung** | [news-brief-contract.ts](../src/mastra/evals/news-brief-contract.ts), [single-source-label.ts](../src/mastra/evals/single-source-label.ts), `capVerdictForNewsItems` ([run-diagnostics.ts](../src/lib/run-diagnostics.ts)), `detectRecencyHours` ([source-reconcile.ts](../src/mastra/workflows/source-reconcile.ts)) cắm thẳng regex tiếng Việt và `OUTLET_ALIASES = { ttxvn: ... }` vào lõi chung. | Mỗi bài toán mới lại làm bẩn lõi hệ thống; eval nặng kiểm tra cú pháp, yếu kiểm tra ngữ nghĩa thật. |
| **6** | **Phình to bề mặt UI quản trị (13 trang) & thiếu Harness hoàn chỉnh** | 13 trang trong `src/app/` (gồm cả `/layout-settings`, `/languages`, `/database`, `/lessons`, `/readiness`, `/permissions`, `/models`) nặng bảo trì hơn lõi agent. `deep-research.ts` tự chạy `Promise.all` thủ công (không resume được khi crash giữa chừng), chưa lưu raw assembled context từng bước, UI chat vẫn polling `900ms` thay vì SSE. | Tốc độ sửa lỗi chậm, khó tái dựng nguyên nhân model trả lời sai, chi phí bảo trì bề mặt quản trị cao. |

---

## 3. Nền tảng chuyên môn AI Agent Engineering (5 trụ cột)

> Quy chiếu từ *Building Effective Agents* (Anthropic) và chuẩn *Context Engineering / Harness Engineering*.

### Trụ cột 1 — Workflow vs Autonomous Tool-Agent
Nguyên tắc phân biệt cốt lõi: **ai giữ luồng điều khiển** (code hay model). Chọn chế độ đơn giản nhất đáp ứng được bài toán:

| Execution Mode | Ai giữ luồng | Dùng cho bài toán nào | Ràng buộc bắt buộc |
|---|---|---|---|
| **`tool_agent`** | Model (trong vòng lặp có trần) | Tra cứu Mattermost/GitLab/DB qua MCP, hỏi đáp đa lượt nội bộ cần gọi tool nhanh (vài giây). | `maxSteps <= 6`, tool read/write tách biệt, HITL gate cho mọi tool `write`/`delete`, timeout cứng. |
| **`typed_workflow`** | Code (các bước xác định) | Tác vụ định kỳ hoặc nghiệp vụ có input/output chặt (bản tin 24h, tổng hợp sprint, báo cáo phòng ban). | Zod schema cho từng bước, gắn với `DomainPack` riêng, validation fail-closed. |
| **`deep_research`** | Code + Model phân rã | Nghiên cứu sâu cần nhiều nguồn độc lập (orchestrator → parallel researchers → critic → synthesizer). | Giới hạn `subQueries <= 5`, `followUpQueries <= 2`, citation integrity gate, checkpoint từng stage. |

### Trụ cột 2 — Identity (AuthN) vs Authorization (AuthZ) & Session Isolation
- **Identity (`ActorContext`):** Trả lời *ai đang gọi?* gồm `userId`, `role`, `teamIds`, `source` (`web` | `mattermost` | `telegram` | `webhook` | `schedule`).
- **Authorization (AuthZ):** Trả lời *được làm gì?* kết hợp `RolePolicy`, quyền sở hữu (`ownerUserId === actor.userId`), và `visibility` (`private` | `channel` | `team` | `schedule`).
- **Quy tắc sắt:** Mọi hàm đọc/ghi session và run ở **tầng repository** đều nhận `actor: ActorContext` và tự động chèn điều kiện lọc — tuyệt đối không để route API tự nhớ mà lọc tay.

### Trụ cột 3 — Context Engineering & Bộ nhớ 3 tầng (*Write / Select / Compress / Isolate*)
1. **Working / Session Memory:** Giữ nguyên vẹn `N` lượt gần nhất; tự động nén các lượt cũ hơn thành `threads.summary_text` có version và token budget thay vì cắt cụt cứng 260 ký tự.
2. **Channel & Domain Context:** Truyền metadata có cấu trúc (kênh, team, tài liệu ghim, tham số lịch đã resolve) vào block riêng của `assembler.ts`, không ghép chuỗi tag kiểu `[mattermost:...]` vào query text.
3. **Scoped Long-Term Memory:** Thay `agent_lessons` toàn cục bằng `agent_memories` có phạm vi `(scopeType, scopeId)` (`user` | `channel` | `team` | `agent`). Tách cố định phần **system prefix** (hướng dẫn + tool schema bất biến) để tận dụng prompt caching và giảm độ trễ/chi phí.

### Trụ cột 4 — Harness Engineering
Một runtime duy nhất bọc quanh mọi lời gọi LLM để ép các bất biến vật lý:
- Giới hạn cứng vòng lặp, thời gian chạy (TTL), token và chi phí USD (`budget.ts` + `usage_ledger`).
- **HITL gate** tự động chặn mọi tool có `risk: "write" | "delete"` và tạo `approval_requests`.
- **Error-as-evidence:** Lỗi tool được chuẩn hóa và trả ngược vào context để model tự hiệu chỉnh thay vì sập thread.
- **Checkpoint & Snapshot:** Lưu trạng thái theo stage để resume khi crash; lưu `assembled_context_redacted` (đã redact secret) phục vụ debug/replay.
- **Streaming SSE:** Đẩy tiến độ thật theo event thay vì polling `900ms`.

### Trụ cột 5 — Domain Pack & Task-Level Evals
- **Domain Pack:** Đóng gói trọn vẹn schema đầu vào/đầu ra, prompt phụ trợ, bộ lọc nguồn và verifier của một bài toán cụ thể thành plugin độc lập ngoài lõi chung.
- **Task-Level Evals:** Mở rộng từ chỉ kiểm tra cú pháp (`[C1]`, độ dài) sang đo năng lực thật: **tool selection accuracy**, **multi-user isolation / IDOR tests**, **memory recall xuyên session**, và **semantic groundedness** giữa claim và bằng chứng nguồn.

---

## 4. Kiến trúc Đích V2

```mermaid
flowchart TD
    subgraph Entry["Bề mặt đầu vào"]
        W["Web UI (/)"]
        C["Channels (Mattermost / Telegram / Webhook)"]
        S["Schedules (cron + paramsJson)"]
    end

    G["Identity & AuthZ Guard (ActorContext)"]

    subgraph Runtime["Unified Agent Runtime (1 lõi duy nhất)"]
        CE["Context Engine (3 tầng memory + prefix cache)"]
        SK["Skill Loader (progressive disclosure)"]
        TR["Tool & MCP Registry (built-in + MCP + channel read)"]
        SF["Safety & Control (prompt-guard, HITL, budget, audit, telemetry)"]
    end

    subgraph Modes["3 Execution Modes"]
        M1["tool_agent (vòng lặp bounded <= 6 bước)"]
        M2["typed_workflow (Zod contract xác định)"]
        M3["deep_research (parallel + critic + checkpoint)"]
    end

    DP["Domain Pack Registry (plugins nghiệp vụ độc lập)"]
    DB[("SQLite / LibSQL (threads, memories, steps, ledger)")]
    SSE["SSE Event Stream (tiến độ sống tới UI)"]

    W --> G
    C --> G
    S --> G
    G --> Runtime
    CE --> Modes
    SK --> Modes
    TR --> Modes
    SF --> Modes
    DP --> M2
    DP --> M3
    Modes --> DB
    Modes --> SSE
    SSE --> W
```

### Hợp đồng TypeScript mục tiêu (`src/mastra/schemas/runtime.ts`)

```ts
export type ExecutionMode = "tool_agent" | "typed_workflow" | "deep_research";

export type ThreadVisibility = "private" | "channel" | "team" | "schedule";

export interface ActorContext {
  userId: string;
  role: "viewer" | "product" | "infra" | "admin";
  teamIds: string[];
  source: "web" | "mattermost" | "telegram" | "webhook" | "schedule";
}

export interface UnifiedExecutionRequest {
  actor: ActorContext;
  threadId: string;
  agentId: string;
  mode: ExecutionMode;
  packId?: string | null;
  message: string;
  contextMeta?: {
    channelId?: string | null;
    teamId?: string | null;
    scheduleParams?: Record<string, string>;
  };
  maxSteps?: number;
  signal?: AbortSignal;
}

export interface DomainPack<TInput = unknown, TOutput = unknown> {
  id: string;
  name: string;
  inputSchema: { parse: (v: unknown) => TInput };
  outputSchema: { parse: (v: unknown) => TOutput };
  verify?: (output: TOutput) => {
    verdict: "pass" | "warn" | "fail";
    issues: string[];
  };
}
```

### Tiến hóa schema DB tối thiểu (SQLite / LibSQL, idempotent)
- **`threads`:** thêm `owner_user_id TEXT`, `team_id TEXT`, `visibility TEXT NOT NULL DEFAULT 'private'`, `summary_text TEXT`, `summary_updated_at TEXT`.
- **`agent_profiles`:** thêm `execution_mode TEXT NOT NULL DEFAULT 'tool_agent'`, `pack_id TEXT`.
- **`agent_memories`** *(thay thế dần `agent_lessons` toàn cục)*: `id`, `scope_type` (`'user' | 'channel' | 'team' | 'agent'`), `scope_id`, `content`, `status` (`'pending' | 'approved'`), `created_by_user_id`, `updated_at`.
- **`run_step_snapshots`** *(hoặc cột `assembled_context_redacted` có TTL trên `research_steps`)*: lưu chính xác context đã qua `redactSecrets()` gửi cho model ở từng step để debug/replay.

---

## 5. Kiểm toán 100% module & Kế hoạch táo bạo gộp/xóa UI

### 5.1 Kiểm toán `src/mastra/` (17 module) & `src/worker/`

| Module | Nhãn | Hành động cụ thể |
|---|---|---|
| `src/mastra/agents` | **Hợp nhất** | Chuyển sang factory động theo `AgentProfile` + `ExecutionMode`; giữ 4 sub-agent chuyên biệt cho `deep_research`. |
| `src/mastra/auth` | **Nâng cấp** | Thêm `ActorContext` + ownership guard cho `threads`/`runs`; bỏ hardcode server ID (`mattermost_local_1`, `gitlab_local_1`) khỏi `ROLE_POLICIES` bằng dynamic policy/override. |
| `src/mastra/channels` | **Hợp nhất** | Giữ adapter/dedup/rate-limit/supervisor; **xóa `direct-agent-reply.ts`**, nối `dispatcher.ts` thẳng vào Unified Runtime. |
| `src/mastra/chat` | **Hợp nhất** | Mở rộng `intent-router.ts` định tuyến cả `tool_agent` lẫn `typed_workflow` (không chỉ `direct_reply` / `clarify` / `deep_research`). |
| `src/mastra/context` | **Nâng cấp** | Nâng `assembler.ts` thành Context Engine 3 tầng memory + prefix caching; ép dùng ở **mọi kênh và mọi mode**. |
| `src/mastra/evals` | **Tách khỏi lõi + Nâng cấp** | Tách `news-brief-contract.ts` & `single-source-label.ts` sang `src/mastra/packs/daily-news-brief/`; bổ sung eval cho `tool_agent`, cô lập multi-user, và memory recall. |
| `src/mastra/export` | **Đóng băng** | Giữ gọn chức năng xuất HTML báo cáo, không mở rộng thêm. |
| `src/mastra/governance` | **Giữ** | Nối `budget.ts` & `usage_ledger` vào **mọi mode**, kể cả trả lời trực tiếp từ kênh ngoài. |
| `src/mastra/integrations` | **Hợp nhất** | Gộp `mattermost-shared.ts` vào `src/mastra/channels/adapters/`, xóa thư mục `integrations/`. |
| `src/mastra/mcp` | **Giữ & Nâng cấp** | Mở cho `tool_agent`; bắt buộc gắn HITL gate cho mọi tool `write`/`delete`. |
| `src/mastra/models` | **Giữ** | Xương sống vững chắc (3-tier routing, vault, key pool, circuit breaker, SSRF guard). |
| `src/mastra/schedules` | **Hợp nhất** | Chạy qua Unified Runtime hỗ trợ mọi `executionMode` / `packId`; giữ chuẩn `{{key}}` + `paramsJson` fail-closed. |
| `src/mastra/schemas` | **Giữ & Nâng cấp** | Thêm `runtime.ts` chứa `ActorContext`, `ExecutionMode`, `UnifiedExecutionRequest`, `DomainPack`. |
| `src/mastra/security` | **Giữ** | Ép tập trung tại boundary Unified Runtime cho mọi kênh vào/ra. |
| `src/mastra/skills` | **Nâng cấp** | Thay matching chuỗi con `includes()` bằng progressive-disclosure qua catalog metadata (`name` + `description`); áp dụng cả Web/Channel/Schedule. |
| `src/mastra/tools` | **Nâng cấp** | Nguồn chân lý duy nhất cấp built-in tools + MCP + Channel Data Read tools cho `tool_agent`. |
| `src/mastra/workflows` | **Tái cấu trúc** | Bỏ dead code `createWorkflow` hoặc chuyển hẳn sang stage checkpoint/resume; tách logic tin tức 24h khỏi `source-reconcile.ts` sang Domain Pack. |
| `src/worker/` | **Hợp nhất** | Tổng quát hóa `research-worker.ts` / `submit-research-run.ts` thành `agent-worker.ts` phát SSE event cho mọi `ExecutionMode`. |

### 5.2 Táo bạo gộp & xóa UI (**13 trang → 5 trang lõi**, cắt >60% bề mặt UI)

| Route hiện tại | Quyết định | Đích đến / Ghi chú |
|---|---|---|
| `/` | **Giữ** | **Trò chuyện** — trung tâm duy nhất: session riêng của user + lọc `Của tôi` / `Kênh` / `Lịch chạy`, chọn agent, activity live SSE, drawer Soi sâu. |
| `/agents` | **Giữ & Gộp** | **Agents** — hồ sơ agent, `ExecutionMode`, `packId`, Skills, Prompt Versions, và **Ký ức theo phạm vi agent**. |
| `/schedules` | **Giữ** | **Lịch chạy** — cron + `{{key}}` + `paramsJson` + gắn Agent/Pack + mở thẳng thread ở `/`. |
| `/connections` | **Giữ** | **Kết nối & Dữ liệu kênh** — Mattermost/Telegram/Webhook + MCP Servers + chính sách dữ liệu kênh. |
| `/governance` | **Giữ & Gộp** | **Quản trị** *(chỉ `infra`/`admin`)* — 4 tab: `Phê duyệt & Ngân sách`, `Models & Keys`, `Phân quyền & Users`, `Sức khỏe & Audit`. |
| `/runs/[id]` | **Giữ mỏng** | Deep-link nhẹ từ Mattermost/Telegram redirect hoặc xem nhanh 1 run. |
| `/models` | **Gộp rồi xóa route** | Chuyển thành tab `Models & Keys` trong `/governance`. |
| `/permissions` | **Gộp rồi xóa route** | Chuyển thành tab `Phân quyền & Users` trong `/governance`. |
| `/readiness` | **Gộp rồi xóa route** | Chuyển thành tab `Sức khỏe & Audit` trong `/governance`. |
| `/lessons` | **Gộp rồi xóa route** | Chuyển vào `/agents` (theo scope agent) và `/governance` (duyệt ký ức). |
| `/layout-settings` | **Xóa hẳn** | Xóa cùng `src/layout/*` — tùy chỉnh sidebar/layout thừa thãi cho công cụ nội bộ. |
| `/languages` | **Xóa hẳn** | Chỉ giữ nút đổi ngôn ngữ gọn ở footer; bỏ trang quản lý gói ngôn ngữ. |
| `/database` | **Xóa hẳn** | Gỡ trình duyệt DB tự chế khỏi web app để giảm rủi ro bảo mật và nợ bảo trì. |

---

## 6. Lộ trình triển khai 4 pha (có cổng Pass/Fail)

### Pha 1 — Cô lập phiên người dùng (Identity/AuthZ) & Cắt gọn UI (13 → 5 trang)
- **Mục tiêu duy nhất:** Đóng lỗ hổng đọc chéo session giữa các người dùng và dọn sạch bề mặt UI thừa trước khi động vào runtime.
- **Phạm vi file chính:** `src/db/schema.ts`, `src/db/index.ts`, `src/db/platform-repository.ts`, `src/mastra/auth/*`, `src/app/api/threads/**`, `src/app/api/runs/**`, `src/app/governance/**`, `src/app/agents/**`, xóa `/models`, `/permissions`, `/readiness`, `/lessons`, `/layout-settings`, `/languages`, `/database` và `src/layout/*`.
- **Đóng băng:** Chưa sửa `deep-research.ts`, chưa viết `tool_agent`, chưa đụng `DomainPack`.
- **Gate Pass/Fail:**
  - Bộ IDOR contract tests pass 100%: user A không đọc/sửa/xóa/nhắn vào thread `private` của user B; `viewer` không thấy lịch chạy `infra`/`admin`.
  - `src/app/` chỉ còn **5 trang lõi** + deep-link mỏng `/runs/[id]`.
  - `npx tsc --noEmit`, `npm run lint`, `npm run test:contracts`, `npm run test:invariants`, `npm run build` đều xanh.

### Pha 2 — Unified Agent Runtime & Chế độ `tool_agent` đa kênh
- **Mục tiêu duy nhất:** Xóa thế 2 cực đoan và đưa Web + Mattermost/Telegram về chung 1 runtime có gọi tool/MCP thật.
- **Phạm vi file chính:** Tạo `src/mastra/schemas/runtime.ts`, `src/mastra/runtime/unified-runtime.ts`; cập nhật `src/mastra/agents/index.ts`, `src/mastra/chat/intent-router.ts`, `src/mastra/channels/dispatcher.ts`, `src/mastra/tools/registry.ts`, `src/app/api/threads/[id]/messages/route.ts`; **xóa** `src/mastra/channels/direct-agent-reply.ts` và hợp nhất `src/mastra/integrations/mattermost-shared.ts`.
- **Đóng băng:** Chưa tách `daily-news-brief`, chưa làm SSE hay checkpoint resume.
- **Gate Pass/Fail:**
  - 100% tin nhắn Web và Mattermost/Telegram đi qua đúng `UnifiedAgentRuntime` (0 đường gọi LLM lẻ ngoài runtime).
  - Test thực tế hỏi dữ liệu kênh/MCP từ cả Web và Mattermost gọi đúng tool, chặn tool `write`/`delete` bằng `approval_requests`, ghi đủ `usage_ledger` & `meta.activity`.

### Pha 3 — Ngữ cảnh 3 tầng (Multi-Context Memory) & Domain Pack
- **Mục tiêu duy nhất:** Làm agent hiểu đúng hội thoại dài + ngữ cảnh kênh/team không rò rỉ, và rút sạch rule nghiệp vụ khỏi lõi.
- **Phạm vi file chính:** `src/mastra/context/assembler.ts`, `src/mastra/skills/loader.ts`, bảng `agent_memories` + `threads.summary_text` (`src/db/schema.ts`, `src/db/index.ts`), `src/mastra/schedules/resolve-job.ts`, tạo `src/mastra/packs/daily-news-brief/` (dời `news-brief-contract.ts`, `single-source-label.ts`, `capVerdictForNewsItems`, `detectRecencyHours`).
- **Đóng băng:** Chưa đổi cơ chế polling/SSE.
- **Gate Pass/Fail:**
  - **0 regex/alias đặc thù bài toán** còn nằm trong lõi `src/mastra/evals/` hoặc `src/mastra/workflows/`.
  - Test hội thoại >15 lượt giữ được thông tin lượt đầu qua `summary_text`; test ký ức không rò rỉ giữa 2 user/team khác nhau.
  - `daily-news-brief` chạy qua `DomainPack` + `schedules` + `{{key}}`/`paramsJson` pass eval.

### Pha 4 — Durable Harness, SSE Streaming & Eval năng lực thật
- **Mục tiêu duy nhất:** Chạy bền vững không mất công khi lỗi giữa chừng, soi được exact context, và đo chất lượng thật.
- **Phạm vi file chính:** `src/mastra/workflows/deep-research.ts`, `src/worker/agent-worker.ts` (gộp từ `research-worker.ts`), endpoint SSE + `src/components/chat-workspace.tsx`, `src/components/run-pipeline-drawer.tsx`, `src/mastra/evals/golden-suite.ts`.
- **Gate Pass/Fail:**
  - Giả lập crash tại bước `synthesize` có thể resume thành công mà không gọi lại `researcher`.
  - Drawer *Soi sâu* hiển thị được snapshot `assembled_context_redacted` của từng step.
  - Polling `900ms` trên `/` được thay hoàn toàn bằng SSE streaming.
  - Toàn bộ CI gates (`tsc`, `test:contracts`, `test:invariants`, `test:models`, `test:l4`, `eval`, `lint`, `build`) xanh kèm scenario mới cho tool-calling, isolation, memory recall, và semantic groundedness.

---

## 7. Cổng kỷ luật chống "thiếu gì vá đó" (5 câu hỏi trước mỗi PR)

Mọi PR thêm code/tính năng mới phải trả lời **CÓ** cho đủ 5 câu sau:

1. **Không nhét nghiệp vụ riêng vào lõi?** *(Nếu là rule/regex/alias cho 1 bài toán, nó có nằm trong `src/mastra/packs/<pack-id>/` thay vì lõi chung không?)*
2. **Không đẻ thêm trang quản trị?** *(PR có giữ nguyên 5 trang lõi — hoặc kèm ADR đã duyệt nếu thật sự phải thêm route mới?)*
3. **Mọi endpoint & query đều kiểm tra `ActorContext`?** *(Không đọc/sửa/xóa session hay run mà bỏ qua quyền sở hữu/visibility?)*
4. **Mọi lời gọi LLM đều đi qua `UnifiedAgentRuntime` + `budget.ts`?** *(Không tạo đường `agent.generate()` tắt bỏ qua context, skills, HITL hay `usage_ledger`?)*
5. **Có contract/invariant test chặn hồi quy?** *(Mọi hành vi hoặc sửa lỗi mới đều khóa lại bằng test tự động chạy trong CI?)*
