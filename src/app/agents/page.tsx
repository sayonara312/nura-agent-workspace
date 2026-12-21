import { Suspense } from "react";
import { connection } from "next/server";
import { WorkspaceShell } from "@/components/workspace-shell";
import { CONTEXT_BUDGETS } from "@/mastra/context/assembler";
import { loadModelRoutingConfig } from "@/mastra/models/config";

async function AgentsTable() {
  await connection();
  const { routing } = loadModelRoutingConfig();

  const agents = [
    {
      name: "Orchestrator",
      id: "research-orchestrator",
      model: routing.orchestrator.primary,
      budget: CONTEXT_BUDGETS.orchestrator,
      tools: "None",
      role: "Decomposes query into parallel tracks",
    },
    {
      name: "Sub-Researcher",
      id: "sub-researcher",
      model: routing.researcher.primary,
      budget: CONTEXT_BUDGETS.researcher,
      tools: "Web + scoped MCP",
      role: "Isolated context evidence gathering",
    },
    {
      name: "Critic Gate",
      id: "research-critic",
      model: routing.critic.primary,
      budget: CONTEXT_BUDGETS.critic,
      tools: "None",
      role: "Checks gaps, contradictions & citations",
    },
    {
      name: "Synthesizer",
      id: "research-synthesizer",
      model: routing.synthesizer.primary,
      budget: CONTEXT_BUDGETS.synthesizer,
      tools: "None",
      role: "Compiles cited final report",
    },
  ];

  return (
    <table className="w-full text-left text-sm">
      <thead>
        <tr className="border-b border-[#e6e8ec] text-[11px] font-medium uppercase tracking-wider text-[#6b7280]">
          <th className="px-5 py-3">Agent</th>
          <th className="px-5 py-3">Model</th>
          <th className="px-5 py-3">Context Budget</th>
          <th className="px-5 py-3">Tools</th>
          <th className="px-5 py-3">Responsibility</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-[#eef0f3]">
        {agents.map((a) => (
          <tr key={a.id} className="hover:bg-[#fafbfc]">
            <td className="px-5 py-3.5">
              <div className="font-medium text-[#14171a]">{a.name}</div>
              <div className="font-mono text-[11px] text-[#6b7280]">{a.id}</div>
            </td>
            <td className="px-5 py-3.5 font-mono text-xs text-[#4a5056]">
              {a.model}
            </td>
            <td className="px-5 py-3.5 font-mono text-xs text-[#4a5056]">
              {a.budget.toLocaleString()} tok
            </td>
            <td className="px-5 py-3.5 text-xs text-[#4a5056]">{a.tools}</td>
            <td className="px-5 py-3.5 text-xs text-[#6b7280]">{a.role}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function AgentsPage() {
  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-5xl px-8 py-8">
        <h1 className="text-xl font-semibold tracking-tight text-[#14171a]">
          Agents
        </h1>

        <div className="mt-5 overflow-hidden rounded-lg border border-[#e6e8ec] bg-white">
          <Suspense
            fallback={
              <div className="px-5 py-10 text-center text-xs text-[#6b7280]">
                Loading…
              </div>
            }
          >
            <AgentsTable />
          </Suspense>
        </div>
      </div>
    </WorkspaceShell>
  );
}
