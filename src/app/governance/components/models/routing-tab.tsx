"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, X } from "lucide-react";
import {
  CUSTOM_OPTION_VALUE,
  ROLES,
  TIERS,
  findPrice,
  formatContextWindow,
  type AgentRoleKey,
  type ModelTier,
  type PricingEntry,
  type Provider,
  type Routing,
  type RoutingValidationReport,
  type Simulation,
  type TierConfig,
} from "./types";

type RoutingTabProps = {
  providers: Provider[];
  pricing: PricingEntry[];
  routing: Routing | null;
  routingValidation?: RoutingValidationReport | null;
  simulations: Record<AgentRoleKey, Simulation> | null;
  isDirty: boolean;
  showSim: boolean;
  labels: {
    tierFast: string;
    tierStandard: string;
    tierDeep: string;
    colAgent: string;
    colDefaultTier: string;
    colPrimary: string;
    colFallback: string;
    colRetries: string;
    configuredOk: string;
    missingKey: string;
    priceUnknown: string;
    priceLocal: string;
    liveGroupSuffix: string;
    suggestedGroupSuffix: string;
    customModelOption: string;
    addFallbackPlaceholder: string;
    dryRunTitle: string;
    dryRunNoCandidates: string;
    dryRunSkipped: string;
    unsavedBadge: string;
    presetGoogleOnly: string;
    presetFlashLiteAll: string;
    preFlightTitle: string;
    preFlightSlots: string;
    preFlightErrors: string;
    preFlightWarnings: string;
    noKeyTag: string;
  };
  onRoutingChange: (next: Routing) => void;
};

export function RoutingTab({
  providers,
  pricing,
  routing,
  routingValidation,
  simulations,
  isDirty,
  showSim,
  labels,
  onRoutingChange,
}: RoutingTabProps) {
  const [activeTier, setActiveTier] = useState<ModelTier>("standard");
  const [customInputRows, setCustomInputRows] = useState<Record<string, boolean>>({});

  const configuredProviderIds = useMemo(
    () => new Set(providers.filter((p) => p.configured).map((p) => p.id)),
    [providers],
  );

  const modelGroups = useMemo(() => {
    return providers.map((p) => {
      const liveModels = p.discoveredModels;
      const hasLive = p.discoverySource === "live" && liveModels.length > 0;
      const models = hasLive
        ? Array.from(new Set([...liveModels, ...p.suggestedModels]))
        : p.suggestedModels;
      return {
        id: p.id,
        label: p.label,
        configured: p.configured,
        hasLive,
        models,
      };
    });
  }, [providers]);

  const knownModelSet = useMemo(() => {
    const set = new Set<string>();
    for (const g of modelGroups) {
      for (const m of g.models) set.add(m);
    }
    return set;
  }, [modelGroups]);

  const tierLabels: Record<ModelTier, string> = {
    fast: labels.tierFast,
    standard: labels.tierStandard,
    deep: labels.tierDeep,
  };

  function isConfigured(model: string): boolean {
    const prefix = model.split("/")[0]?.toLowerCase() ?? "";
    return configuredProviderIds.has(prefix);
  }

  function updateTier(role: AgentRoleKey, tier: ModelTier, patch: Partial<TierConfig>) {
    if (!routing) return;
    onRoutingChange({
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

  function renderPriceBadge(model: string) {
    const entry = findPrice(model, pricing);
    if (!entry) {
      return (
        <span className="rounded bg-warn-soft px-1.5 py-0.5 font-mono text-[10px] text-warn-text">
          {labels.priceUnknown}
        </span>
      );
    }
    if (entry.status === "free_local") {
      return (
        <span className="rounded bg-accent-soft px-1.5 py-0.5 font-mono text-[10px] text-accent">
          {labels.priceLocal}
        </span>
      );
    }
    const cacheNote =
      entry.cachedInputPer1M !== null ? ` · cache $${entry.cachedInputPer1M}` : "";
    return (
      <span
        title={`Source: ${entry.source} (${entry.updatedAt})`}
        className="font-mono text-[10px] text-ink-faint tabular-nums"
      >
        ${entry.inputPer1M}/${entry.outputPer1M} · 1M{cacheNote}
      </span>
    );
  }

  function renderCapabilities(role: AgentRoleKey, model: string) {
    const match = simulations?.[role]?.candidates.find((c) => c.model === model);
    const caps = match?.capabilities;
    if (!caps || caps.source === "unknown") return null;
    const ctxLabel = formatContextWindow(caps.contextWindow);
    return (
      <div className="mt-1 flex flex-wrap gap-1 font-mono text-[9px] text-ink-faint">
        {caps.structuredOutput ? (
          <span className="rounded border border-line px-1 py-0.5">JSON</span>
        ) : null}
        {caps.toolCalling ? (
          <span className="rounded border border-line px-1 py-0.5">Tools</span>
        ) : null}
        {caps.reasoning ? (
          <span className="rounded border border-line px-1 py-0.5">Reasoning</span>
        ) : null}
        {ctxLabel ? (
          <span className="rounded border border-line px-1 py-0.5 tabular-nums">
            {ctxLabel} ctx
          </span>
        ) : null}
      </div>
    );
  }

  function renderModelOptGroups(exclude?: Set<string>) {
    return modelGroups.map((g) => {
      const items = exclude ? g.models.filter((m) => !exclude.has(m)) : g.models;
      if (items.length === 0) return null;
      const suffix = g.hasLive
        ? `${items.length} ${labels.liveGroupSuffix}`
        : labels.suggestedGroupSuffix;
      const statusTag = g.configured ? "" : ` · ${labels.noKeyTag}`;
      return (
        <optgroup key={g.id} label={`${g.label} (${suffix}${statusTag})`}>
          {items.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </optgroup>
      );
    });
  }

  function applySingleProviderPreset(primaryModel: string, fastModel: string) {
    if (!routing) return;
    const next = structuredClone(routing);
    for (const { key } of ROLES) {
      const fb = primaryModel === fastModel ? [] : [fastModel];
      next[key].tiers.fast = { ...next[key].tiers.fast, model: fastModel, fallback: [] };
      next[key].tiers.standard = { ...next[key].tiers.standard, model: primaryModel, fallback: fb };
      next[key].tiers.deep = { ...next[key].tiers.deep, model: primaryModel, fallback: fb };
    }
    onRoutingChange(next);
  }

  const googleConfigured = configuredProviderIds.has("google");

  return (
    <div className="mt-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-md border border-line bg-surface p-0.5">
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

        {routing && googleConfigured && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                applySingleProviderPreset("google/gemini-3.8-flash", "google/gemini-3.5-flash-lite")
              }
              className="rounded-md border border-line bg-surface px-2.5 py-1 text-[11px] font-medium text-ink hover:bg-surface-sidebar"
            >
              {labels.presetGoogleOnly}
            </button>
            <button
              type="button"
              onClick={() =>
                applySingleProviderPreset(
                  "google/gemini-3.5-flash-lite",
                  "google/gemini-3.5-flash-lite",
                )
              }
              className="rounded-md border border-line bg-surface px-2.5 py-1 text-[11px] font-medium text-ink-muted hover:bg-surface-sidebar hover:text-ink"
            >
              {labels.presetFlashLiteAll}
            </button>
          </div>
        )}
      </div>

      {routingValidation && (routingValidation.errors.length > 0 || routingValidation.warnings.length > 0) && (
        <div
          className={`mt-3 rounded-md border px-3.5 py-2.5 text-[11px] ${
            routingValidation.errors.length > 0
              ? "border-danger-border bg-danger-soft text-danger-text"
              : "border-line bg-warn-soft/50 text-warn-text"
          }`}
        >
          <p className="font-semibold">
            {labels.preFlightTitle} ({routingValidation.checkedSlots} {labels.preFlightSlots}):{" "}
            {routingValidation.errors.length} {labels.preFlightErrors},{" "}
            {routingValidation.warnings.length} {labels.preFlightWarnings}
          </p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 font-mono text-[10px]">
            {routingValidation.errors.slice(0, 4).map((issue, idx) => (
              <li key={`err-${idx}`}>
                [{issue.role}/{issue.tier}] {issue.message}
              </li>
            ))}
            {routingValidation.warnings.slice(0, 4).map((issue, idx) => (
              <li key={`warn-${idx}`}>
                [{issue.role}/{issue.tier}] {issue.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {routing && (
        <div className="mt-4 overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-line text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                <th className="px-5 py-3">{labels.colAgent}</th>
                <th className="px-5 py-3">{labels.colDefaultTier}</th>
                <th className="px-5 py-3">
                  {labels.colPrimary} ({tierLabels[activeTier]})
                </th>
                <th className="px-5 py-3">{labels.colFallback}</th>
                <th className="px-5 py-3 text-right">{labels.colRetries}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle">
              {ROLES.map(({ key, label }) => {
                const tierCfg = routing[key].tiers[activeTier];
                const configured = isConfigured(tierCfg.model);
                const rowKey = `${key}:${activeTier}`;
                const isCustomMode =
                  Boolean(customInputRows[rowKey]) || !knownModelSet.has(tierCfg.model);
                const fallbackSet = new Set(tierCfg.fallback);
                fallbackSet.add(tierCfg.model);

                return (
                  <tr key={key} className="align-top hover:bg-surface-subtle">
                    <td className="px-5 py-3.5 font-medium text-ink">{label}</td>
                    <td className="px-5 py-3.5">
                      <select
                        aria-label={`${label} default tier`}
                        value={routing[key].defaultTier}
                        onChange={(e) =>
                          onRoutingChange({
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
                      <div className="flex flex-col gap-1.5">
                        <select
                          aria-label={`${label} ${activeTier} model`}
                          value={isCustomMode ? CUSTOM_OPTION_VALUE : tierCfg.model}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val === CUSTOM_OPTION_VALUE) {
                              setCustomInputRows((prev) => ({ ...prev, [rowKey]: true }));
                              return;
                            }
                            setCustomInputRows((prev) => ({ ...prev, [rowKey]: false }));
                            updateTier(key, activeTier, { model: val });
                          }}
                          className="w-full min-w-[220px] rounded-md border border-line bg-surface px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                        >
                          {renderModelOptGroups()}
                          <option value={CUSTOM_OPTION_VALUE}>
                            {labels.customModelOption}
                          </option>
                        </select>

                        {isCustomMode && (
                          <input
                            value={tierCfg.model}
                            onChange={(e) =>
                              updateTier(key, activeTier, { model: e.target.value })
                            }
                            placeholder="provider/model-id"
                            className="w-full min-w-[220px] rounded-md border border-line bg-surface-subtle px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                          />
                        )}
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        {configured ? (
                          <span className="inline-flex items-center gap-1 rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-accent">
                            {labels.configuredOk}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded bg-danger-soft px-1.5 py-0.5 text-[10px] font-medium text-danger-text">
                            <AlertTriangle className="h-2.5 w-2.5" />
                            {labels.missingKey}
                          </span>
                        )}
                        {renderPriceBadge(tierCfg.model)}
                      </div>
                      {renderCapabilities(key, tierCfg.model)}
                    </td>
                    <td className="min-w-0 px-5 py-3.5">
                      <div className="flex flex-col gap-1.5">
                        {tierCfg.fallback.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {tierCfg.fallback.map((fb) => (
                              <span
                                key={fb}
                                className="inline-flex max-w-[220px] items-center gap-1 rounded border border-line bg-surface-subtle px-1.5 py-0.5 font-mono text-[10px] text-ink-body"
                              >
                                <span className="truncate">{fb}</span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateTier(key, activeTier, {
                                      fallback: tierCfg.fallback.filter((m) => m !== fb),
                                    })
                                  }
                                  aria-label={`Remove ${fb}`}
                                  className="text-ink-faint hover:text-danger-text"
                                >
                                  <X className="h-2.5 w-2.5" />
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                        {tierCfg.fallback.length < 4 && (
                          <select
                            aria-label={`${label} ${activeTier} add fallback`}
                            value=""
                            onChange={(e) => {
                              const val = e.target.value;
                              if (!val || tierCfg.fallback.includes(val)) return;
                              updateTier(key, activeTier, {
                                fallback: [...tierCfg.fallback, val],
                              });
                            }}
                            className="w-full min-w-[180px] rounded-md border border-line bg-surface px-2 py-1.5 font-mono text-[11px] text-ink-muted focus:border-accent focus:outline-none"
                          >
                            <option value="">{labels.addFallbackPlaceholder}</option>
                            {renderModelOptGroups(fallbackSet)}
                          </select>
                        )}
                      </div>
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <div className="flex flex-col items-end gap-1.5">
                        <input
                          type="number"
                          min={0}
                          max={5}
                          aria-label={`${label} ${activeTier} maxRetries`}
                          value={tierCfg.maxRetries}
                          onChange={(e) =>
                            updateTier(key, activeTier, {
                              maxRetries: Math.max(
                                0,
                                Math.min(5, Number(e.target.value) || 0),
                              ),
                            })
                          }
                          className="w-16 rounded-md border border-line bg-surface px-2 py-1 text-right font-mono text-xs text-ink tabular-nums focus:border-accent focus:outline-none"
                        />
                        <div className="flex flex-wrap justify-end gap-1 font-mono text-[9px] text-ink-faint">
                          <label className="flex items-center gap-1" title="temperature (0-2)">
                            <span>T</span>
                            <input
                              type="number"
                              step="0.1"
                              min={0}
                              max={2}
                              placeholder="-"
                              value={tierCfg.temperature ?? ""}
                              onChange={(e) =>
                                updateTier(key, activeTier, {
                                  temperature:
                                    e.target.value === ""
                                      ? undefined
                                      : Math.max(0, Math.min(2, Number(e.target.value))),
                                })
                              }
                              className="w-11 rounded border border-line bg-surface-subtle px-1 py-0.5 text-right text-[10px] text-ink tabular-nums focus:border-accent focus:outline-none"
                            />
                          </label>
                          <label className="flex items-center gap-1" title="maxTokens (64-128000)">
                            <span>Tok</span>
                            <input
                              type="number"
                              step="256"
                              min={64}
                              max={128000}
                              placeholder="-"
                              value={tierCfg.maxTokens ?? ""}
                              onChange={(e) =>
                                updateTier(key, activeTier, {
                                  maxTokens:
                                    e.target.value === ""
                                      ? undefined
                                      : Math.max(64, Math.min(128000, Number(e.target.value))),
                                })
                              }
                              className="w-14 rounded border border-line bg-surface-subtle px-1 py-0.5 text-right text-[10px] text-ink tabular-nums focus:border-accent focus:outline-none"
                            />
                          </label>
                          <label className="flex items-center gap-1" title="timeoutMs (1000-300000)">
                            <span>ms</span>
                            <input
                              type="number"
                              step="1000"
                              min={1000}
                              max={300000}
                              placeholder="-"
                              value={tierCfg.timeoutMs ?? ""}
                              onChange={(e) =>
                                updateTier(key, activeTier, {
                                  timeoutMs:
                                    e.target.value === ""
                                      ? undefined
                                      : Math.max(1000, Math.min(300000, Number(e.target.value))),
                                })
                              }
                              className="w-14 rounded border border-line bg-surface-subtle px-1 py-0.5 text-right text-[10px] text-ink tabular-nums focus:border-accent focus:outline-none"
                            />
                          </label>
                        </div>
                      </div>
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
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-faint">
              {labels.dryRunTitle}
            </h2>
            {isDirty && (
              <span className="font-mono text-[10px] text-warn-text">
                {labels.unsavedBadge}
              </span>
            )}
          </div>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {ROLES.map(({ key, label }) => {
              const sim = simulations[key];
              if (!sim) return null;
              const skippedUnavailable = sim.skipped.filter(
                (s) =>
                  s.reason === "missing_provider_key" || s.reason === "circuit_open",
              );
              return (
                <div
                  key={key}
                  className="min-w-0 rounded-md border border-line bg-surface p-3.5 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-ink">{label}</span>
                    <span className="rounded bg-surface-sidebar px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
                      {tierLabels[sim.startTier]}
                    </span>
                  </div>
                  {sim.candidates.length === 0 ? (
                    <p className="mt-2 text-danger-text">{labels.dryRunNoCandidates}</p>
                  ) : (
                    <ol className="mt-2 space-y-1 font-mono text-[11px] text-ink-body tabular-nums">
                      {sim.candidates.map((c, idx) => (
                        <li key={`${c.tier}-${c.model}`} className="truncate">
                          {idx + 1}. [{c.tier}] {c.model} (r{c.maxRetries})
                        </li>
                      ))}
                    </ol>
                  )}
                  {skippedUnavailable.length > 0 && (
                    <p className="mt-2 font-mono text-[10px] text-ink-faint">
                      {labels.dryRunSkipped}:{" "}
                      {skippedUnavailable
                        .map((s) =>
                          s.reason === "circuit_open"
                            ? `${s.model} (circuit_open)`
                            : s.model,
                        )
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
  );
}
