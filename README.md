# Nura Agent Workspace

Multi-Agent **Deep Research** workspace built with **Next.js 16 (App Router)**, **Mastra (`@mastra/core`, `@mastra/mcp`)**, **Drizzle ORM + LibSQL/SQLite**, **TypeScript**, and **Zod**.

## Architecture

Pattern: **Orchestrator-Workers (parallel, isolated context) + Evaluator-Optimizer (Critic Gate) + Async Background Worker + Multi-Instance MCP**

```text
Web UI (/?run=<id>)   Mattermost 1/2 Bot (/research, @nura)
        │                          │
        ▼                          ▼
  POST /api/research     POST /api/integrations/mattermost/webhook
        │                          │
        └──────────► create `queued` run + enqueue job (202 Accepted)
                                   │
                                   ▼
                 Background Worker (src/worker/research-worker.ts)
                                   │
        Orchestrator ──► Parallel Sub-Researchers (isolated context)
                                   │   └── webSearch / webScrape
                                   │   └── Multi-Instance MCP (Mattermost 1/2, GitLab 1/2)
                                   ▼
                       Critic Gate + Citation Store
                                   ▼
                       Synthesizer + Hard URL Check
                                   │
                                   ▼
          SQLite / LibSQL (runs, steps, citations) + Eval Scorecard
```

## Key Features

- **Autopilot (`/autopilot`)**: Turns one line of Vietnamese into events, tasks, expenses, notes, research or routines without an LLM, and follows up on short remarks such as "dời nó sang 10h" or "à nhầm, 50k". It remembers wording you explain once. Tell it facts ("nhớ là tôi dị ứng hải sản") or teach it a new search ("dạy: tìm sân bóng thì kiểm tra …"), and every part uses them. The local database is backed up daily to `data/backups/`. "tìm voucher…", "quán nào ngon ở…" or "làm hộ chiếu cần gì" becomes a search that knows what to verify and which traps to avoid. "lên kế hoạch …" turns a goal into dated steps that fit the calendar. A small model can optionally rephrase what the rules cannot read (`NURA_AUTOPILOT_AI=on`). It asks first, earns autonomy per kind after 5 straight approvals, and loses it on a single undo. An optional Telegram companion (`NURA_AUTOPILOT_TELEGRAM_TOKEN`) sends reminders, morning and evening notes and research results, and takes tasks and approvals from chat. See the [system picture](docs/autopilot-system.svg).
- **Context Isolation**: Each sub-researcher returns compact Zod-validated JSON instead of raw HTML.
- **Durable Checkpoints & History**: `research_runs`, `research_steps`, and `research_citations` persisted via Drizzle ORM + LibSQL/SQLite (swap to Turso in cloud with 2 env vars).
- **Async Background Worker**: `POST /api/research` returns `202 Accepted` immediately; UI polls `GET /api/runs/[id]` and auto-resumes via `?run=<id>` after page reload.
- **Multi-Instance MCP Registry**: Connect multiple self-hosted servers (`mattermost_local_1`, `mattermost_local_2`, `gitlab_local_1`, `gitlab_local_2`) with automatic `<serverId>_<toolName>` namespacing, `${ENV_VAR}` secret interpolation, live Probe, and UI toggle drawer.
- **Deterministic Eval Scorer (`npm run eval`)**: Checks Citation Integrity (hard-fails hallucinated `[C#]`), Section Coverage, Source Utilization, URL Hygiene, and Completeness at zero token cost.
- **Mattermost Bot Bridge**: Shared webhook endpoint supporting multiple self-hosted Mattermost servers via comma-separated tokens.

## Quick Start (Local)

```bash
npm install
cp .env.example .env.local
cp mcp.servers.example.json mcp.servers.json
npm run eval
npm run dev
```

Open `http://localhost:3000`. Without LLM/Tavily keys, the workspace runs an interactive **Demo Mode** so you can explore the full async pipeline, checkpoints, history, MCP drawer, and eval scorecard right away.

## Self-Host with Docker (LAN / Internal Network)

Recommended when connecting to internal **Mattermost 1/2** or **GitLab local 1/2** servers:

```bash
cp .env.example .env.local
cp mcp.servers.example.json mcp.servers.json
# Edit .env.local and mcp.servers.json with your internal URLs and tokens
docker compose up -d --build
```

- Persistent DB volume: `nura_data` → `/app/data/nura.db`
- Runs as non-root user `nextjs` (UID `1001`)
- Built-in `HEALTHCHECK` against `/api/runs`
- Includes `host.docker.internal:host-gateway` for reaching host-local services
