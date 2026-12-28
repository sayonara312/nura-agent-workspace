# Kiến trúc `nura-agent-workspace`

> Tài liệu chuẩn xuyên suốt dự án. Mọi thay đổi ở tầng agent, schema, routing, RBAC hoặc eval đều phải tuân thủ các bất biến bên dưới.

## 1. Khung 6 lớp kiến trúc Agent (2026)

Trọng tâm dịch chuyển từ *Prompt Engineering* → **Context Engineering** + **Harness Engineering** (hạ tầng kiểm soát, bộ nhớ, bảo mật xung quanh model):

```text
┌──────────────────────────────────────────────────────────┐
│  1. Interface Layer   (Chat, API, AG-UI / A2UI, Event)   │
├──────────────────────────────────────────────────────────┤
│  2. Control & Safety  (Guardrails, HITL, Model Gateway)  │
├──────────────────────────────────────────────────────────┤
│  3. Orchestration     (State Graph, Planner, Runtime,    │
│     & Harness          Durable Execution, Checkpoints)   │
├──────────────────────────────────────────────────────────┤
│  4. Context & Memory  (Context Engine, Compaction, RAG,  │
│                        Working / Episodic / Long-term)   │
├──────────────────────────────────────────────────────────┤
│  5. Model Layer       (Frontier / Small / Routing LLM)   │
├──────────────────────────────────────────────────────────┤
│  6. Tool & Sandbox    (MCP, A2A, MicroVM/gVisor Sandbox, │
│                        Egress Allowlist, Secret Proxy)   │
└──────────────────────────────────────────────────────────┘
```

- **Ưu tiên workflow xác định trước, chỉ thêm tự chủ ở chỗ cần thiết.**
- **Chuẩn giao tiếp:** `MCP` (*Agent ↔ Tool/Data*), `A2A` (*Agent ↔ Agent*), `AG-UI / A2UI` (*Agent ↔ UI*).
- **Bảo mật:** Ép quyền ở tầng code / OS sandbox / egress allowlist, **không ép trong prompt**.

## 2. Luồng Deep Research Multi-Agent

Pattern: **Orchestrator-Workers (song song, context cô lập) + Evaluator-Optimizer (Critic Gate)**

```text
[Next.js App Router UI]
   │  (Streaming tiến độ từng agent & nguồn trích dẫn)
   ▼
[API Route / Background Job]
   │
   ▼
┌─────────────────────────────────────────────────────────────┐
│  Lead Orchestrator Agent (Planner & Coordinator)            │
│  1. Phân rã câu hỏi → 2–5 câu hỏi con độc lập               │
│  2. Giới hạn ngân sách (maxSteps, maxSubAgents, timeout)    │
└───────────┬───────────────────┬───────────────────┬─────────┘
            │ (song song)       │ (song song)       │ (song song)
            ▼                   ▼                   ▼
     [Researcher 1]      [Researcher 2]      [Researcher N]
     Context cô lập      Context cô lập      Context cô lập
     (Web / Academic)    (Docs / Internal)   (Market / News)
            │                   │                   │
            └───────────────────┼───────────────────┘
                                ▼
              [Shared Research Store (JSON / DB)]
              (Chỉ lưu findings đã chắt lọc + URL/citations,
               KHÔNG đẩy raw HTML ngược lại Orchestrator)
                                │
                                ▼
                  [Critic / Fact-Checker Agent]
                  (Kiểm tra thiếu sót, mâu thuẫn, nguồn;
                   nếu thiếu → đào sâu tối đa 1 vòng)
                                │
                                ▼
                  [Synthesizer / Writer Agent]
                  (Tổng hợp báo cáo + inline citations [C1], [C2])
```

## 3. Tech Stack & Model Routing

- **UI & Streaming:** Next.js 16 (App Router) + React 19 + TypeScript + Tailwind CSS 4
- **Agent Framework:** **Mastra** (`@mastra/core`, `@mastra/mcp`, `Zod` contract-first)
- **Tools:** Web search/scrape Markdown (cắt `maxChars`) → mở rộng qua **MCP**
- **Storage & Scheduling:** LibSQL + Drizzle ORM; `croner` cho lịch định kỳ
- **Model Routing 3 tầng (`fast` / `standard` / `deep`)** tại `src/mastra/models/config.ts`:
  - *Orchestrator & Synthesizer:* Model reasoning mạnh (`standard`/`deep`)
  - *Sub-Researchers (chạy song song nhiều nhất):* Model nhanh & rẻ (`fast`)
  - *Critic:* Model tầm trung–mạnh có `structuredOutput` (Zod)

## 4. Ba "bẫy" & Bất biến cứng (ép ở tầng code)

| Bẫy | Cơ chế ép | File nguồn |
|---|---|---|
| **1. Lặp vô tận** | Giới hạn cứng bằng Zod (`subQueries` ≤ 5, `followUpQueries` ≤ 2) và ngân sách `maxSteps`/`maxSubAgents` | `src/mastra/schemas/research.ts` |
| **2. Bịa trích dẫn** | Quét toàn bộ `executiveSummary`, `sections`, `keyTakeaways`, `limitations`; bắt cả `[c1, C2]`/`[C1; C2]`; chặn trùng `citation.id`; chuẩn hóa URL trước khi dedup; chỉ chấp nhận `http:`/`https:` | `src/mastra/schemas/research.ts`, `src/mastra/evals/report-scorer.ts` |
| **3. Hợp nhất văn xuôi sớm / raw HTML** | Output sub-agent ép JSON có cấu trúc (`claim`, `evidence`, `citationIds`, `confidence`) kèm giới hạn `.max(...)` cho mọi trường văn bản | `src/mastra/schemas/research.ts` |
| **Model Routing an toàn** | Bỏ qua mọi provider thiếu key hoặc key chỉ chứa khoảng trắng (`?.trim()`); không nuốt lỗi JSON/schema khi đọc `models.config.json` | `src/mastra/models/config.ts` |
| **RBAC tối thiểu quyền** | `resolveAllowedMcpServers` lấy giao chặt với role policy, chuẩn hóa & dedup server ID; header role lạ rơi về `viewer`; `PATCH /api/approvals/[id]` ép `canDecideApprovals` (chỉ `infra`/`admin`) | `src/mastra/auth/scopes.ts`, `src/app/api/approvals/[id]/route.ts` |
| **Budget Cap Fail-Closed** | `enforceBudgetCap()` kiểm tra `maxCostUsdPerRun`, `maxCostUsdPerDay`, `maxSteps` trước mỗi lời gọi LLM; vượt ngưỡng sẽ dừng ngay, tạo `approval_requests` (`pending`) và ghi `audit_logs` đã redact | `src/mastra/governance/budget.ts`, `src/mastra/models/runner.ts` |
| **Persistence & Zero-Secret** | Telemetry, circuit breaker, probe snapshot lưu bền vững vào SQLite (`runtime_telemetry`, `provider_circuit_breakers`, `provider_probe_snapshots`); mọi log/approval/probe đều qua `redactSecrets()` | `src/db/telemetry-repository.ts`, `src/db/governance-repository.ts` |

## 4b. Autopilot: quyền tự chủ phải tự kiếm được

Trang `/autopilot` nhận tiếng Việt tự nhiên và biến thành lịch hẹn, việc cần làm, chi tiêu, ghi chú, nghiên cứu hoặc việc định kỳ.

```text
Văn bản ─► parser.ts (xác định, 0 token) ─► autopilot_actions (pending)
                                               │
                 trust.ts: đã cấp quyền + không có điểm nghi ngờ?
                      │ có                              │ không
                      ▼                                 ▼
                  tự thực hiện                      chờ người duyệt
                      └──────────► life_items / routines / research run
                                               │
                 insights.ts: lặp đều 3 lần ─► đề nghị thành việc định kỳ
```

| Bất biến | Cơ chế ép |
|---|---|
| Quyền chỉ mở sau 5 lần duyệt liên tiếp, tính từ nhật ký, không tin client | `trust.ts`, `setAutonomy()` |
| Hệ thống không bao giờ tự nâng quyền; một lần hoàn tác là thu hồi | `undoAction()` |
| `research` (tốn tiền) và `routine` (tác động lâu dài) luôn hỏi | `ALWAYS_ASK` |
| Điều gì parser phải đoán đều nằm trong `reasons` và buộc người duyệt | `runsWithoutAsking()` |
| Bấm duyệt đồng thời chỉ thực hiện một lần | `executeAction()` claim trước, hoàn nguyên khi lỗi |
| Dữ liệu cá nhân: đọc và ghi đều cần `canDecideApprovals`; audit không chứa nội dung | `src/app/api/autopilot/route.ts` |

### Chốt trước khi hiểu

Câu tạo mới đi thẳng qua parser. Câu huỷ, đổi, hỏi, điều kiện hoặc kể lại bị `mayNotBeNew()` gắn `not_new`, giữ nguyên văn và luôn chờ người duyệt, kể cả khi loại việc đó đã được cấp quyền.

Câu huỷ, dời hoặc báo xong (`parseChange()`) được đối chiếu với việc đang có (`resolveChange()`): một việc khớp thì hỏi xác nhận, nhiều việc khớp thì đưa tối đa 4 lựa chọn và chọn một sẽ đóng các lựa chọn kia, không khớp thì quay về chốt trên. Loại `change` luôn hỏi, bị từ chối nếu việc đã đổi từ lúc đề xuất, và hoàn tác trả lại đúng trạng thái cũ. Hoàn tác bị từ chối (`SUPERSEDED`) nếu việc đã đổi tiếp sau đó.

Câu hỏi về chi tiêu, lịch, rảnh hay bận và "khi nào" (`questions.ts`) được trả lời từ dữ liệu, không tạo gì. Khoảng thời gian không cộng được (ví dụ "năm nay") thì không trả lời thay bằng số khác. Câu điều kiện vẫn chỉ bị chặn.

### Việc đang kẹt

Việc bị dời từ 3 lần, hoặc không hạn và chờ từ 3 ngày, được đưa ra với hai lựa chọn: xếp vào giờ trống kế tiếp, hoặc bỏ hẳn (lấy lại được). Giờ được chọn là giờ người dùng hay hoàn thành việc nhất trong 60 ngày, khi có ít nhất 5 lần hoàn thành; chưa đủ thì dùng 9h và không nói là "đã học". Máy chủ tự tính giờ, không nhận từ client. Telegram nhắc tối đa một việc mỗi ngày, mỗi việc tối đa một lần mỗi tuần.

### Hiểu câu nói: rẻ trước, đắt sau

![Bức tranh hệ thống Autopilot](autopilot-system.svg)

```text
câu nói
  ─► 1. nối tiếp (context.ts)      "ừ", "xong rồi", "dời nó sang 10h", "à nhầm, 50k", "còn tuần trước?"
  ─► 2. luật (questions, parser)   0 token, vài mili giây
  ─► 3. có chắc không?             not_new, mentions_existing, hoặc chỉ là ghi chú dài
        chắc ─► xong
        không ─► 4. mô hình nhỏ VIẾT LẠI câu (understand.ts) ─► quay về bước 2, luôn phải duyệt
```

- Trước khi gọi mô hình, câu chưa hiểu được so với các khuôn người dùng đã dạy (`phrases.ts`, bảng `autopilot_phrases`). Khuôn sinh ra khi một câu mơ hồ được nói lại rõ trong 10 phút và người dùng duyệt; tên việc thành `{x}`, thời gian thành `{t}`. Từ chối hoặc hoàn tác thì quên. Khuôn chỉ tạo ra thay đổi trên việc có thật và luôn phải duyệt.
- Trí nhớ ngắn hạn giữ việc vừa nói hoặc vừa được nhắc trong 2 giờ; "ừ" chỉ có hiệu lực 30 phút và chỉ khi có đúng một đề xuất. Nhiều việc cùng khớp thì hỏi lại. Trí nhớ nằm trong bộ nhớ tiến trình, mất khi khởi động lại.
- Câu đính chính thay thế đề xuất đang chờ; đề xuất cũ khép lại với `decidedBy: "auto"` và không tính là từ chối.
- `mentions_existing` dựa vào dữ liệu: câu nhắc trọn tên một việc đang mở mà lại bị đọc thành việc mới thì là dấu hiệu đọc sai.
- Mô hình chỉ trả về tối đa 3 câu, không gọi công cụ, không quyết định. Tắt mặc định vì câu nói và tối đa 12 tên việc sẽ rời khỏi máy; bật bằng `NURA_AUTOPILOT_AI=on`. Giới hạn 50 lần mỗi ngày, chờ tối đa 5 giây, có nhớ đệm; lỗi hoặc không chắc thì giữ kết quả của luật.
- Việc định kỳ đã lỡ quá 12 giờ và đề xuất có giờ đã qua hơn một ngày tự khép lại.

### Nền tảng chung (`memory.ts`, `src/db/backup.ts`)

- **Trí nhớ:** "tôi ở quận 7", "nhớ là tôi dị ứng hải sản" được giữ sau khi duyệt, trong bảng `autopilot_memory`. Nơi ở mới thay nơi ở cũ; hoàn tác thì trả lại. Chỉ ba chủ đề (nơi ở, ăn kiêng, cỡ đồ) được gửi kèm khi tìm kiếm, và thẻ duyệt luôn hiện trước. Mọi điều khác không rời máy.
- **Dạy kỹ năng:** "dạy: tìm sân bóng thì kiểm tra giá giờ, đèn, loại sân xuống cấp, hỏi khu vực" thêm một loại tìm kiếm mà không cần sửa code; nó được ưu tiên hơn loại có sẵn.
- **Sao lưu:** mỗi ngày một bản đầy đủ trong `data/backups/`, đã kiểm tra mở được, giữ 7 bản. Khôi phục: dừng Nura, xoá `nura.db-wal` và `nura.db-shm` nếu có, rồi chép file đã chọn đè lên `data/nura.db`.
- **Tình trạng:** bảng "Nền tảng" cho biết phần nào sẵn sàng và phần nào còn thiếu cấu hình.

### Tìm kiếm ngoài đời (`missions.ts`)

```text
"tìm voucher tai nghe dưới 500k"
  ─► nhận loại việc (14 loại: ưu đãi, hàng, vé, quán, chỗ thuê, thợ, việc làm, thủ tục, giá…)
  ─► thiếu đúng một điều không thể đoán (món gì, ở đâu)? ─► hỏi một câu, đọc tin nhắn kế tiếp
        khu vực đã dùng ở lần tìm được duyệt gần nhất thì dùng lại và nói rõ
  ─► thẻ chờ duyệt: sẽ kiểm tra gì, loại bỏ gì, và link tự xem ngay (không tốn phí)
  ─► duyệt ─► Deep Research nhận bản giao việc đủ tiêu chí, 1 đến 3 nhánh tuỳ loại việc
```

Việc trong lịch cũng được đọc như vậy: `săn voucher Shopee mỗi sáng 9h` nhắc mỗi sáng kèm link của ngày hôm đó. Khi định mua, thẻ nhắc lại số tiền người dùng từng trả, lấy từ sổ chi tiêu; số này không nằm trong bản giao việc gửi ra ngoài.

Thêm một loại việc là thêm một mục trong `SKILLS`. Câu không khớp loại nào dùng `general`. Tìm kiếm luôn phải duyệt; link chỉ mở khi người dùng bấm.

### Kế hoạch nhiều bước (`planner.ts`)

```text
"lên kế hoạch chuẩn bị phỏng vấn, 3 buổi"
  ─► hạn chót: từ câu nói, hoặc từ lịch (đã có "phỏng vấn ở FPT"), hoặc hỏi lại
  ─► code liệt kê giờ trống trước hạn (tránh việc đang có, việc định kỳ, ngày đã kín)
  ─► mô hình chọn số thứ tự giờ và đặt tên bước ─► code soát ─► sai thì trả lại đúng một lần
        tắt, lỗi hoặc vẫn sai ─► bước có sẵn cho 8 loại mục tiêu (playbooks.ts), còn lại thì chia đều các buổi
  ─► các bước chờ duyệt; duyệt từng bước, cả kế hoạch, hoặc nói "ừ"
  ─► lỡ một buổi quá 2 giờ ─► agent `replan` đề xuất giờ khác vẫn trước hạn
```

Mô hình không bao giờ tự viết ra giờ, nên không thể xếp trùng, trễ hạn hay bịa thời gian. Bước của kế hoạch có `source: "plan"`, luôn phải duyệt và không tính vào quyền tự chủ.

### Đội chuyên trách (`specialists.ts`)

Mỗi agent là một hàm thuần nhận dữ liệu và trả về đề xuất kèm lý do; không có quyền ghi.

```text
replan prep energy money family health learning people ideas   (mỗi agent một phần, lỗi không lan)
  └────┴──────┴─────┼──────┴───────┴──────┴─────┘
         convene(): điều phối ─► tối đa 2 đề xuất mới/ngày, 3 đang chờ, mỗi agent 1 tiếng nói
                │                 từ chối 3 lần liên tiếp ─► agent đó im 30 ngày
                ▼
   autopilot_actions (pending) ─► người duyệt ─► làm, hoàn tác, audit như mọi việc khác
```

`replan`, `prep` và `energy` gắn với hạn sắp tới nên luôn nói trước; các agent còn lại, ai im lâu nhất thì được nói trước.

Đề xuất của đội không được tính vào việc kiếm quyền tự chủ, và hết hạn sau 3 ngày mà không bị coi là từ chối. Thêm một phần mới: thêm id vào `SPECIALIST_IDS`, một hàm vào `SPECIALISTS`, và tên trong `messages.ts`, `companion.ts`; TypeScript báo lỗi nếu thiếu chỗ nào.

### Bạn đồng hành Telegram (`companion.ts`)

Chạy cùng server qua `src/instrumentation.ts` khi có `NURA_AUTOPILOT_TELEGRAM_TOKEN`.

| Bất biến | Cơ chế ép |
|---|---|
| Chỉ nghe một người: chat riêng, đúng `chat.id` và `from.id` của chủ; người khác không nhận phản hồi | `handle()` |
| Mỗi lời nhắc, bản tin hay cập nhật chỉ xử lý một lần, kể cả khi khởi động lại hoặc chạy hai bản | `autopilot_deliveries`, `claim()` |
| Gửi lỗi thì nhả khoá để lần sau gửi lại | `sendOnce()` |
| Vai trò cao nhất là `infra`, không bao giờ `admin` | `COMPANION_ROLE` |
| Token không lọt vào log lỗi | `call()` |

Cài đặt: tạo bot riêng bằng @BotFather (Telegram chỉ cho một tiến trình nghe mỗi bot), đặt token trong `.env.local`, khởi động lại, gửi `/start` để biết chat ID, đặt `NURA_AUTOPILOT_TELEGRAM_CHAT_ID` rồi khởi động lại. Nội dung nhắn với bot đi qua máy chủ Telegram.

Giới hạn hiện tại: parser chỉ hiểu tiếng Việt và múi giờ `Asia/Ho_Chi_Minh`; thông báo chỉ qua Telegram; dữ liệu dùng chung cho cả workspace vì hệ thống chưa có danh tính người dùng.

## 5. Cổng kiểm chứng & Biên giới trung thực (*Honest Floor*)

Lệnh kiểm chứng bắt buộc khi sửa logic lõi (blocking trong `.github/workflows/ci.yml`):

```bash
npx tsc --noEmit          # Kiểm tra kiểu tĩnh TypeScript
npm run test:contracts    # test:rbac + test:schema (3 chiều) + test:tools + test:queue + test:hardening
npm run test:invariants   # 1.210 case fuzz/property-based deterministic
npm run test:models       # 13 contract test 3-tier routing & provider control plane
npm run test:l4           # Integration test SQLite cô lập (persistence, budget cap, sentinel secret)
npm run eval              # 62 golden eval scenarios (citation, injection, RBAC, routing, budget, schema)
npm run lint              # ESLint
npm run build             # TypeScript + Next.js production build
```

**Biên giới chưa chứng minh được thuần túy bằng code trong repo:**
- *Semantic entailment* giữa `claim` và `snippet` (cần verifier LLM/human eval riêng).
- *MicroVM / OS Sandbox / Egress Allowlist* (cần hạ tầng triển khai bên ngoài repo Next.js).
- Header `x-nura-role` trong `resolveRoleFromHeaders` chỉ an toàn khi reverse proxy phía trước luôn strip header từ client.
