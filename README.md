# Nura Agent Workspace

Multi-Agent **Deep Research** workspace built with **Next.js (App Router)**, **Mastra (`@mastra/core`)**, **TypeScript**, and **Zod**.

## Architecture

Pattern: **Orchestrator-Workers (parallel, isolated context) + Evaluator-Optimizer (Critic Gate)**

```text
User Query
   │
   ▼
Lead Orchestrator Agent (splits into 2–5 independent sub-queries)
   │
   ├──► Sub-Researcher 1 (isolated context + webSearchTool / webScrapeTool)
   ├──► Sub-Researcher 2 (isolated context + webSearchTool / webScrapeTool)
   └──► Sub-Researcher N (isolated context + webSearchTool / webScrapeTool)
   │
   ▼
Shared Store (deduplicated citations C1..Cn + structured findings only)
   │
   ▼
Critic / Fact-Checker Agent (checks gaps; max 1 follow-up round, max 2 queries)
   │
   ▼
Synthesizer Agent (cited report, verified against real URLs in store)
```

## Key Features

- **Context Isolation**: Each sub-researcher runs independently and returns compact Zod-validated JSON instead of raw scraped HTML.
- **Citation Verification**: Citations are merged/deduplicated with global IDs (`C1`, `C2`, ...) and post-checked in code so unverified URLs cannot leak into the report.
- **Model Routing via Env**: Assign strong reasoning models to Orchestrator/Synthesizer and fast, low-cost models to parallel Sub-Researchers.
- **Live SSE Streaming UI**: Real-time pipeline progress, per-agent status cards, Critic score, clickable inline `[C1]` citations, and Markdown export.
- **Zero-Key Demo Mode**: Runs an interactive simulated SSE stream out of the box when API keys are not yet set in `.env.local`.

## Project Structure

```text
src/
├── app/
│   ├── api/research/route.ts         # SSE streaming endpoint (live + demo fallback)
│   ├── layout.tsx                    # Inter + JetBrains Mono layout
│   ├── globals.css                   # Tailwind v4 styles
│   └── page.tsx                      # Editorial Deep Research UI
└── mastra/
    ├── index.ts                      # Mastra registry (agents + workflow)
    ├── schemas/research.ts           # Shared Zod schemas & stream events
    ├── tools/web-search.ts           # Tavily search & Firecrawl/Jina scraper tools
    ├── agents/index.ts               # Orchestrator, Researcher, Critic, Synthesizer
    └── workflows/deep-research.ts    # Mastra createWorkflow + SSE runner
```

## Quick Start

```bash
npm install
cp .env.example .env.local
# Add your LLM provider key(s) + TAVILY_API_KEY (optional for demo mode)
npm run dev
```

Open `http://localhost:3000`.

## Model Routing (`.env.local`)

```env
OPENAI_API_KEY=...
ANTHROPIC_API_KEY=...
GOOGLE_API_KEY=...
TAVILY_API_KEY=...
FIRECRAWL_API_KEY=...

ORCHESTRATOR_MODEL=openai/gpt-6.2-sol
RESEARCHER_MODEL=google/gemini-3.8-flash
CRITIC_MODEL=anthropic/claude-sonnet-5-5
SYNTHESIZER_MODEL=anthropic/claude-sonnet-5-5
```
