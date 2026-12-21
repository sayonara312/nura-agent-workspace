"use client";

import { useEffect, useState } from "react";
import { Check, Save } from "lucide-react";
import { WorkspaceShell } from "@/components/workspace-shell";

type Provider = {
  id: string;
  label: string;
  envVar: string;
  configured: boolean;
  suggestedModels: string[];
};

type Routing = Record<
  "orchestrator" | "researcher" | "critic" | "synthesizer",
  { primary: string; fallback?: string }
>;

const ROLES: Array<{ key: keyof Routing; label: string }> = [
  { key: "orchestrator", label: "Orchestrator" },
  { key: "researcher", label: "Sub-Researcher" },
  { key: "critic", label: "Critic Gate" },
  { key: "synthesizer", label: "Synthesizer" },
];

export default function ModelsPage() {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [routing, setRouting] = useState<Routing | null>(null);
  const [usage, setUsage] = useState<{
    totalInputTokens: number;
    totalOutputTokens: number;
    totalCostUsd: number;
    totalEntries: number;
  } | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    fetch("/api/models", { cache: "no-store" })
      .then((r) => r.json())
      .then((data: { providers: Provider[]; routing: Routing }) => {
        setProviders(data.providers);
        setRouting(data.routing);
      });
    fetch("/api/usage", { cache: "no-store" })
      .then((r) => r.json())
      .then(
        (data: {
          usage: {
            totalInputTokens: number;
            totalOutputTokens: number;
            totalCostUsd: number;
            totalEntries: number;
          };
        }) => setUsage(data.usage),
      )
      .catch(() => {});
  }, []);

  async function handleSave() {
    if (!routing) return;
    const res = await fetch("/api/models", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(routing),
    });
    if (res.ok) {
      setSaved(true);
      setTimeout(() => setSaved(false), 1800);
    }
  }

  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-5xl px-8 py-8">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold tracking-tight text-[#14171a]">
            Models
          </h1>
          <button
            type="button"
            onClick={handleSave}
            disabled={!routing}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#0f5c53] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0c4a43] disabled:opacity-50"
          >
            {saved ? <Check className="h-3.5 w-3.5" /> : <Save className="h-3.5 w-3.5" />}
            {saved ? "Saved" : "Save"}
          </button>
        </div>

        {usage && (
          <div className="mt-4 flex flex-wrap gap-6 rounded-lg border border-[#e6e8ec] bg-[#fafbfc] px-5 py-3 font-mono text-xs text-[#4a5056]">
            <span>Runs logged: {usage.totalEntries}</span>
            <span>
              Tokens: {(usage.totalInputTokens + usage.totalOutputTokens).toLocaleString()}
            </span>
            <span>Est. Cost: ${usage.totalCostUsd.toFixed(4)}</span>
          </div>
        )}

        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-5">
          {providers.map((p) => (
            <div
              key={p.id}
              className="rounded-lg border border-[#e6e8ec] bg-white px-3.5 py-3"
            >
              <div className="flex items-center gap-1.5">
                <span
                  className={`h-2 w-2 rounded-full ${
                    p.configured ? "bg-[#10b981]" : "bg-[#d1d5db]"
                  }`}
                />
                <span className="truncate text-xs font-medium text-[#14171a]">
                  {p.label}
                </span>
              </div>
              <p className="mt-1 truncate font-mono text-[10px] text-[#6b7280]">
                {p.envVar}
              </p>
            </div>
          ))}
        </div>

        {routing && (
          <div className="mt-6 overflow-hidden rounded-lg border border-[#e6e8ec] bg-white">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-[#e6e8ec] text-[11px] font-medium uppercase tracking-wider text-[#6b7280]">
                  <th className="px-5 py-3">Agent</th>
                  <th className="px-5 py-3">Primary Model</th>
                  <th className="px-5 py-3">Fallback</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eef0f3]">
                {ROLES.map(({ key, label }) => (
                  <tr key={key}>
                    <td className="px-5 py-3.5 font-medium text-[#14171a]">
                      {label}
                    </td>
                    <td className="px-5 py-3.5">
                      <input
                        value={routing[key].primary}
                        onChange={(e) =>
                          setRouting({
                            ...routing,
                            [key]: { ...routing[key], primary: e.target.value },
                          })
                        }
                        className="w-full rounded-md border border-[#e6e8ec] px-2.5 py-1.5 font-mono text-xs focus:border-[#0f5c53] focus:outline-none"
                      />
                    </td>
                    <td className="px-5 py-3.5">
                      <input
                        value={routing[key].fallback ?? ""}
                        onChange={(e) =>
                          setRouting({
                            ...routing,
                            [key]: { ...routing[key], fallback: e.target.value },
                          })
                        }
                        placeholder="optional"
                        className="w-full rounded-md border border-[#e6e8ec] px-2.5 py-1.5 font-mono text-xs focus:border-[#0f5c53] focus:outline-none"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </WorkspaceShell>
  );
}
