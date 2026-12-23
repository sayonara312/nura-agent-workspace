<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## Project Architecture & Hard Invariants

Canonical architecture doc: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (6-layer 2026 Agent framework + Deep Research Multi-Agent flow).

Non-negotiable rules enforced in code (never rely on prompt wording alone):
- **Structured contracts & bounds:** Sub-agents return Zod-validated JSON (`src/mastra/schemas/research.ts`) with `.max(...)` bounds on prose/snippet fields, `subQueries <= 5`, `followUpQueries <= 2`, and `http:`/`https:` URL schemes only.
- **Citation integrity gate:** `src/mastra/evals/report-scorer.ts` scans `executiveSummary`, `sections`, `keyTakeaways`, and `limitations` (including grouped/case-insensitive `[c1, C2]`), fails on any hallucinated or duplicate citation ID, and deduplicates normalized URLs.
- **Model routing:** `src/mastra/models/config.ts` trims env keys (`hasEnvValue`), filters out unconfigured providers before execution, and warns when config files are malformed instead of silently falling back with `source: "file"`.
- **RBAC least privilege:** `src/mastra/auth/scopes.ts` enforces strict server-ID intersection with role policy, sanitizes/deduplicates IDs, and falls back unknown roles to `viewer`. (`x-nura-role` requires upstream proxy stripping in deployment.)
- **Verification commands:** Before finishing changes to core logic, run:
  - `npm run test:invariants`
  - `npm run test:models`
  - `npm run eval`
  - `npm run lint`
  - `npm run build`

