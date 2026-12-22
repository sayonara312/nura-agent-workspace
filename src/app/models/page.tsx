"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Check, Play, Save } from "lucide-react";
import { WorkspaceShell } from "@/components/workspace-shell";
import { useI18n } from "@/i18n/context";

type AgentRoleKey = "orchestrator" | "researcher" | "critic" | "synthesizer";
type ModelTier = "fast" | "standard" | "deep";

type Provider = {
  id: string;
  label: string;
  envVar: string;
  configured: boolean;
  suggestedModels: string[];
};

type PricingEntry = {
  prefix: string;
  inputPer1M: number;
  outputPer1M: number;
  status: "known" | "free_local";
};

type TierConfig = {
  model: string;
  maxRetries: number;
  fallback: string[];
};

type RoleRouting = {
  defaultTier: ModelTier;
  tiers: Record<ModelTier, TierConfig>;
};

type Routing = Record<AgentRoleKey, RoleRouting>;

type Simulation = {
  role: AgentRoleKey;
  defaultTier: ModelTier;
  startTier: ModelTier;
  candidates: Array<{
    tier: ModelTier;
    model: string;
    maxRetries: number;
    source: "primary" | "fallback";
  }>;
  skipped: Array<{
    tier: ModelTier;
    model: string;
    reason: "missing_provider_key" | "duplicate";
    missingEnvVar?: string;
  }>;
};

const ROLES: Array<{ key: AgentRoleKey; label: string }> = [
  { key: "orchestrator", label: "Orchestrator" },
  { key: "researcher", label: "Sub-Researcher" },
  { key: "critic", label: "Critic Gate" },
  { key: "synthesizer", label: "Synthesizer" },
];

const TIERS: ModelTier[] = ["fast", "standard", "deep"];

function findPrice(model: string, table: PricingEntry[]) {
  const normalized = model.toLowerCase();
  return table.find((p) => normalized.startsWith(p.prefix)) ?? null;
}

export default function ModelsPage() {
  const { t, intlLocale } = useI18n();
  const [providers, setProviders] = useState<Provider[]>([]);
  const [pricing, setPricing] = useState<PricingEntry[]>([]);
  const [routing, setRouting] = useState<Routing | null>(null);
  const [simulations, setSimulations] = useState<Record<AgentRoleKey, Simulation> | null>(
    null,
  );
  const [activeTier, setActiveTier] = useState<ModelTier>("standard");
  const [usage, setUsage] = useState<{
    totalInputTokens: number;
    totalOutputTokens: number;
    totalCostUsd: number;
    totalEntries: number;
  } | null>(null);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [showSim, setShowSim] = useState(true);

  useEffect(() => {
    fetch("/api/models", { cache: "no-store" })
      .then((r) => r.json())
      .then(
        (data: {
          providers: Provider[];
          pricing?: PricingEntry[];
          routing: Routing;
          simulations?: Record<AgentRoleKey, Simulation>;
        }) => {
          setProviders(data.providers);
          setPricing(data.pricing ?? []);
          setRouting(data.routing);
          if (data.simulations) setSimulations(data.simulations);
        },
      );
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

  const configuredProviderIds = useMemo(
    () => new Set(providers.filter((p) => p.configured).map((p) => p.id)),
    [providers],
  );

  const allSuggestions = useMemo(
    () => providers.flatMap((p) => p.suggestedModels),
    [providers],
  );

  const tierLabels: Record<ModelTier, string> = {
    fast: t.models.tierFast,
    standard: t.models.tierStandard,
    deep: t.models.tierDeep,
  };

  function isConfigured(model: string): boolean {
    const prefix = model.split("/")[0]?.toLowerCase() ?? "";
    return configuredProviderIds.has(prefix);
  }

  function renderPriceBadge(model: string) {
    const entry = findPrice(model, pricing);
    if (!entry) {
      return (
        <span className="rounded bg-warn-soft px-1.5 py-0.5 font-mono text-[10px] text-warn-text">
          {t.models.priceUnknown}
        </span>
      );
    }
    if (entry.status === "free_local") {
      return (
        <span className="rounded bg-accent-soft px-1.5 py-0.5 font-mono text-[10px] text-accent">
          {t.models.priceLocal}
        </span>
      );
    }
    return (
      <span className="font-mono text-[10px] text-ink-faint">
        ${entry.inputPer1M}/${entry.outputPer1M} · 1M
      </span>
    );
  }

  function updateTier(
    role: AgentRoleKey,
    tier: ModelTier,
    patch: Partial<TierConfig>,
  ) {
    if (!routing) return;
    setRouting({
      ...routing,
      [role]: {
        ...routing[role],
        tiers: {
          ...routing[role].tiers,
          [tier]: { ...routing[role].tiers[tier], ...patch },
        },
      },
    });
  }

  async function handleSave() {
    if (!routing) return;
    setSaveError(null);
    const res = await fetch("/api/models", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(routing),
    });
    if (res.status === 403) {
      setSaveError(t.models.saveForbidden);
      return;
    }
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      setSaveError(err.error ?? t.models.saveError);
      return;
    }
    const data = (await res.json()) as {
      routing: Routing;
      simulations?: Record<AgentRoleKey, Simulation>;
    };
    setRouting(data.routing);
    if (data.simulations) setSimulations(data.simulations);
    setSaved(true);
    setTimeout(() => setSaved(false), 1800);
  }

  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-5xl px-8 py-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl font-semibold tracking-tight text-ink">
            {t.models.title}
          </h1>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowSim((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-sidebar"
            >
              <Play className="h-3.5 w-3.5 text-accent" />
              Dry-Run
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={!routing}
              className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {saved ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              {saved ? t.common.saved : t.common.save}
            </button>
          </div>
        </div>

        {saveError && (
          <p className="mt-3 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-text">
            {saveError}
          </p>
        )}

        {usage && (
          <div className="mt-4 flex flex-wrap gap-6 rounded-lg border border-line bg-surface-subtle px-5 py-3 font-mono text-xs text-ink-muted tabular-nums">
            <span>
              {t.models.runsLogged}: {usage.totalEntries}
            </span>
            <span>
              {t.models.tokens}:{" "}
              {(usage.totalInputTokens + usage.totalOutputTokens).toLocaleString(
                intlLocale,
              )}
            </span>
            <span>
              {t.models.estCost}: ${usage.totalCostUsd.toFixed(4)}
            </span>
          </div>
        )}

        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-5">
          {providers.map((p) => (
            <div
              key={p.id}
              className="rounded-lg border border-line bg-surface px-3.5 py-3"
            >
              <div className="flex items-center gap-1.5">
                <span
                  className={`h-2 w-2 rounded-full ${
                    p.configured ? "bg-[#10b981]" : "bg-switch-off"
                  }`}
                />
                <span className="truncate text-xs font-medium text-ink">
                  {p.label}
                </span>
              </div>
              <p className="mt-1 truncate font-mono text-[10px] text-ink-faint">
                {p.envVar}
              </p>
            </div>
          ))}
        </div>

        {/* 3-tier selector */}
        <div className="mt-6 inline-flex rounded-md border border-line bg-surface p-0.5">
          {TIERS.map((tier) => (
            <button
              key={tier}
              type="button"
              onClick={() => setActiveTier(tier)}
              className={`rounded px-3.5 py-1 text-xs font-medium transition-colors ${
                activeTier === tier
                  ? "bg-surface-sidebar text-ink"
                  : "text-ink-faint hover:text-ink"
              }`}
            >
              {tierLabels[tier]}
            </button>
          ))}
        </div>

        <datalist id="nura-model-suggestions">
          {allSuggestions.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>

        {routing && (
          <div className="mt-4 overflow-x-auto rounded-lg border border-line bg-surface">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-line text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                  <th className="px-5 py-3">{t.models.colAgent}</th>
                  <th className="px-5 py-3">{t.models.colDefaultTier}</th>
                  <th className="px-5 py-3">
                    {t.models.colPrimary} ({tierLabels[activeTier]})
                  </th>
                  <th className="px-5 py-3">{t.models.colFallback}</th>
                  <th className="px-5 py-3 text-right">{t.models.colRetries}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line-subtle">
                {ROLES.map(({ key, label }) => {
                  const tierCfg = routing[key].tiers[activeTier];
                  const configured = isConfigured(tierCfg.model);
                  return (
                    <tr key={key} className="align-top hover:bg-surface-subtle">
                      <td className="px-5 py-3.5 font-medium text-ink">
                        {label}
                      </td>
                      <td className="px-5 py-3.5">
                        <select
                          aria-label={`${label} default tier`}
                          value={routing[key].defaultTier}
                          onChange={(e) =>
                            setRouting({
                              ...routing,
                              [key]: {
                                ...routing[key],
                                defaultTier: e.target.value as ModelTier,
                              },
                            })
                          }
                          className="rounded-md border border-line bg-surface px-2 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                        >
                          {TIERS.map((tier) => (
                            <option key={tier} value={tier}>
                              {tierLabels[tier]}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="min-w-0 px-5 py-3.5">
                        <input
                          list="nura-model-suggestions"
                          value={tierCfg.model}
                          onChange={(e) =>
                            updateTier(key, activeTier, {
                              model: e.target.value,
                            })
                          }
                          className="w-full min-w-[200px] rounded-md border border-line bg-surface px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                        />
                        <div className="mt-1.5 flex flex-wrap items-center gap-2">
                          {configured ? (
                            <span className="inline-flex items-center gap-1 rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-accent">
                              {t.models.configuredOk}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded bg-danger-soft px-1.5 py-0.5 text-[10px] font-medium text-danger-text">
                              <AlertTriangle className="h-2.5 w-2.5" />
                              {t.models.missingKey}
                            </span>
                          )}
                          {renderPriceBadge(tierCfg.model)}
                        </div>
                      </td>
                      <td className="min-w-0 px-5 py-3.5">
                        <input
                          value={tierCfg.fallback.join(", ")}
                          onChange={(e) =>
                            updateTier(key, activeTier, {
                              fallback: e.target.value
                                .split(",")
                                .map((s) => s.trim())
                                .filter(Boolean),
                            })
                          }
                          placeholder={t.common.optional}
                          className="w-full min-w-[180px] rounded-md border border-line bg-surface px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                        />
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <input
                          type="number"
                          min={0}
                          max={5}
                          value={tierCfg.maxRetries}
                          onChange={(e) =>
                            updateTier(key, activeTier, {
                              maxRetries: Math.max(
                                0,
                                Math.min(5, Number(e.target.value) || 0),
                              ),
                            })
                          }
                          className="w-16 rounded-md border border-line bg-surface px-2 py-1.5 text-right font-mono text-xs text-ink tabular-nums focus:border-accent focus:outline-none"
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {showSim && simulations && (
          <div className="mt-6 rounded-lg border border-line bg-surface-subtle p-5">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-faint">
              {t.models.dryRunTitle}
            </h2>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              {ROLES.map(({ key, label }) => {
                const sim = simulations[key];
                if (!sim) return null;
                return (
                  <div
                    key={key}
                    className="rounded-md border border-line bg-surface p-3.5 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-ink">{label}</span>
                      <span className="rounded bg-surface-sidebar px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
                        {tierLabels[sim.startTier]}
                      </span>
                    </div>
                    {sim.candidates.length === 0 ? (
                      <p className="mt-2 text-danger-text">
                        {t.models.dryRunNoCandidates}
                      </p>
                    ) : (
                      <ol className="mt-2 space-y-1 font-mono text-[11px] text-ink-body">
                        {sim.candidates.map((c, idx) => (
                          <li key={`${c.tier}-${c.model}`} className="truncate">
                            {idx + 1}. [{c.tier}] {c.model} (r{c.maxRetries})
                          </li>
                        ))}
                      </ol>
                    )}
                    {sim.skipped.some((s) => s.reason === "missing_provider_key") && (
                      <p className="mt-2 font-mono text-[10px] text-ink-faint">
                        {t.models.dryRunSkipped}:{" "}
                        {sim.skipped
                          .filter((s) => s.reason === "missing_provider_key")
                          .map((s) => s.model)
                          .join(", ")}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </WorkspaceShell>
  );
}
