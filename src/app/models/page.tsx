"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Check,
  KeyRound,
  Play,
  RefreshCw,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { WorkspaceShell } from "@/components/workspace-shell";
import { useI18n } from "@/i18n/context";

type AgentRoleKey = "orchestrator" | "researcher" | "critic" | "synthesizer";
type ModelTier = "fast" | "standard" | "deep";

type ProbeStatus =
  | "healthy"
  | "degraded"
  | "unhealthy"
  | "unconfigured"
  | "probe_skipped";

type CircuitState = "closed" | "open" | "half_open";

type ModelCapabilities = {
  structuredOutput: boolean | null;
  toolCalling: boolean | null;
  reasoning: boolean | null;
  vision: boolean | null;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  source: "live" | "static" | "unknown";
};

type Provider = {
  id: string;
  label: string;
  envVar: string;
  keyHint: string | null;
  baseUrlEnvVar?: string;
  baseUrlConfigured: boolean;
  baseUrlOrigin: string | null;
  baseUrlSource: "env" | "default" | "unset";
  configured: boolean;
  local?: boolean;
  customCompatible?: boolean;
  requiresBaseUrlOnly?: boolean;
  suggestedModels: string[];
  discoveredModels: string[];
  discoverySource: "live" | "static" | "unavailable";
  probe: {
    status: ProbeStatus;
    httpStatus: number | null;
    latencyMs: number | null;
    errorClass: string | null;
    errorMessage: string | null;
    checkedAt: string | null;
    cached: boolean;
  };
  circuit: {
    state: CircuitState;
    consecutiveFailures: number;
    lastErrorClass: string | null;
    openedAt: string | null;
    retryAfterMs: number;
  };
};

type PricingEntry = {
  prefix: string;
  inputPer1M: number;
  outputPer1M: number;
  cachedInputPer1M: number | null;
  reasoningOutputPer1M: number | null;
  status: "known" | "free_local";
  source: "indicative_catalog" | "local_compute";
  updatedAt: string;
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
    capabilities?: ModelCapabilities;
  }>;
  skipped: Array<{
    tier: ModelTier;
    model: string;
    reason: "missing_provider_key" | "duplicate" | "circuit_open";
    missingEnvVar?: string;
    retryAfterMs?: number;
  }>;
};

type TelemetryEvent = {
  id: string;
  role: AgentRoleKey;
  model: string | null;
  providerId: string | null;
  startTier: ModelTier;
  finalTier: ModelTier | null;
  attempts: number;
  fallbacksUsed: number;
  latencyMs: number;
  outcome: "ok" | "exhausted" | "no_candidates";
  errorClass: string | null;
  skippedCount: number;
  timestamp: string;
};

type ModelsApiPayload = {
  providers: Provider[];
  pricing?: PricingEntry[];
  routing: Routing;
  simulations?: Record<AgentRoleKey, Simulation>;
  telemetry?: TelemetryEvent[];
};

const ROLES: Array<{ key: AgentRoleKey; label: string }> = [
  { key: "orchestrator", label: "Orchestrator" },
  { key: "researcher", label: "Sub-Researcher" },
  { key: "critic", label: "Critic Gate" },
  { key: "synthesizer", label: "Synthesizer" },
];

const TIERS: ModelTier[] = ["fast", "standard", "deep"];
const CUSTOM_OPTION_VALUE = "__custom__";

function findPrice(model: string, table: PricingEntry[]) {
  const normalized = model.toLowerCase();
  return table.find((p) => normalized.startsWith(p.prefix)) ?? null;
}

function formatContextWindow(tokens: number | null | undefined): string | null {
  if (!tokens) return null;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(0)}M`;
  return `${Math.round(tokens / 1_000)}k`;
}

function getProbeDotClass(status: ProbeStatus, configured: boolean): string {
  if (!configured || status === "unconfigured") return "bg-switch-off";
  if (status === "healthy") return "bg-[#10b981]";
  if (status === "degraded") return "bg-[#f59e0b]";
  if (status === "unhealthy") return "bg-[#ef4444]";
  return "bg-accent";
}

function getCircuitBadgeClass(state: CircuitState): string {
  if (state === "open") return "bg-danger-soft text-danger-text";
  if (state === "half_open") return "bg-warn-soft text-warn-text";
  return "bg-surface-sidebar text-ink-faint";
}

export default function ModelsPage() {
  const { t, intlLocale } = useI18n();
  const [providers, setProviders] = useState<Provider[]>([]);
  const [pricing, setPricing] = useState<PricingEntry[]>([]);
  const [routing, setRouting] = useState<Routing | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState<string>("");
  const [simulations, setSimulations] = useState<Record<AgentRoleKey, Simulation> | null>(
    null,
  );
  const [telemetry, setTelemetry] = useState<TelemetryEvent[]>([]);
  const [activeTier, setActiveTier] = useState<ModelTier>("standard");
  const [usage, setUsage] = useState<{
    totalInputTokens: number;
    totalOutputTokens: number;
    totalCostUsd: number;
    totalEntries: number;
  } | null>(null);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [probingId, setProbingId] = useState<string | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [showSim, setShowSim] = useState(true);

  // Provider API Setup panel state
  const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [baseUrlDraft, setBaseUrlDraft] = useState("");
  const [configuring, setConfiguring] = useState(false);
  const [configNotice, setConfigNotice] = useState<string | null>(null);

  // Tracks which role+tier rows are in free-text custom model ID mode
  const [customInputRows, setCustomInputRows] = useState<Record<string, boolean>>({});

  function applyPayload(data: ModelsApiPayload) {
    setProviders(data.providers);
    setPricing(data.pricing ?? []);
    setRouting(data.routing);
    setSavedSnapshot(JSON.stringify(data.routing));
    if (data.simulations) setSimulations(data.simulations);
    if (data.telemetry) setTelemetry(data.telemetry);
  }

  useEffect(() => {
    fetch("/api/models", { cache: "no-store" })
      .then((r) => r.json())
      .then((data: ModelsApiPayload) => applyPayload(data))
      .catch(() => {});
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

  const isDirty = useMemo(() => {
    if (!routing || !savedSnapshot) return false;
    return JSON.stringify(routing) !== savedSnapshot;
  }, [routing, savedSnapshot]);

  // Live Dry-Run: re-simulates unsaved draft routing on the server.
  useEffect(() => {
    if (!routing || !isDirty) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch("/api/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "simulate", routing }),
        signal: controller.signal,
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { simulations?: Record<AgentRoleKey, Simulation> } | null) => {
          if (data?.simulations) setSimulations(data.simulations);
        })
        .catch(() => {});
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [routing, isDirty]);

  const configuredProviderIds = useMemo(
    () => new Set(providers.filter((p) => p.configured).map((p) => p.id)),
    [providers],
  );

  // Build grouped model options for dropdowns (live discovered models first)
  const modelGroups = useMemo(() => {
    return providers.map((p) => {
      const liveModels = p.discoveredModels;
      const hasLive = p.discoverySource === "live" && liveModels.length > 0;
      const models = hasLive ? liveModels : p.suggestedModels;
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

  const editingProvider = useMemo(
    () => providers.find((p) => p.id === editingProviderId) ?? null,
    [providers, editingProviderId],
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
        ? `${items.length} ${t.models.liveGroupSuffix}`
        : t.models.suggestedGroupSuffix;
      const statusTag = g.configured ? "" : " · no key";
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

  function openSetup(provider: Provider) {
    setProbeError(null);
    setConfigNotice(null);
    setEditingProviderId(provider.id);
    setApiKeyDraft("");
    setBaseUrlDraft(provider.baseUrlSource === "env" ? provider.baseUrlOrigin ?? "" : "");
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

  async function handleProbe(providerId?: string) {
    setProbeError(null);
    setConfigNotice(null);
    setProbingId(providerId ?? "all");
    try {
      const res = await fetch("/api/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "probe",
          ...(providerId ? { providerId } : {}),
          force: true,
        }),
      });
      if (res.status === 403) {
        setProbeError(t.models.probeForbidden);
        return;
      }
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setProbeError(err.error ?? t.models.probeError);
        return;
      }
      const data = (await res.json()) as ModelsApiPayload;
      setProviders(data.providers);
      if (data.simulations) setSimulations(data.simulations);
      if (data.telemetry) setTelemetry(data.telemetry);
    } catch {
      setProbeError(t.models.probeError);
    } finally {
      setProbingId(null);
    }
  }

  async function handleSaveProviderConfig(clearKey: boolean = false) {
    if (!editingProvider) return;
    setProbeError(null);
    setConfigNotice(null);
    setConfiguring(true);
    try {
      const body: Record<string, unknown> = {
        action: "configure_provider",
        providerId: editingProvider.id,
        probeAfterSave: !clearKey,
      };
      if (!editingProvider.requiresBaseUrlOnly) {
        if (clearKey) {
          body.apiKey = null;
        } else if (apiKeyDraft.trim()) {
          body.apiKey = apiKeyDraft.trim();
        }
      }
      if (editingProvider.baseUrlEnvVar) {
        if (baseUrlDraft.trim()) {
          body.baseUrl = baseUrlDraft.trim();
        } else if (clearKey && editingProvider.requiresBaseUrlOnly) {
          body.baseUrl = null;
        }
      }

      const res = await fetch("/api/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.status === 403) {
        setProbeError(t.models.configForbidden);
        return;
      }
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setProbeError(err.error ?? t.models.configError);
        return;
      }
      const data = (await res.json()) as ModelsApiPayload;
      setProviders(data.providers);
      if (data.simulations) setSimulations(data.simulations);
      if (data.telemetry) setTelemetry(data.telemetry);
      setApiKeyDraft("");
      setConfigNotice(t.models.configSaved);
      if (clearKey) {
        setEditingProviderId(null);
      }
    } catch {
      setProbeError(t.models.configError);
    } finally {
      setConfiguring(false);
    }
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
    const data = (await res.json()) as ModelsApiPayload;
    applyPayload(data);
    setSaved(true);
    setTimeout(() => setSaved(false), 1800);
  }

  const probingAll = probingId === "all";

  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-5xl px-4 py-8 sm:px-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight text-ink">
              {t.models.title}
            </h1>
            {isDirty && (
              <span className="rounded bg-warn-soft px-2 py-0.5 text-[11px] font-medium text-warn-text">
                {t.models.unsavedBadge}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleProbe()}
              disabled={probingId !== null}
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-sidebar disabled:opacity-60"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 text-accent ${probingAll ? "animate-spin" : ""}`}
              />
              {probingAll ? t.models.probing : t.models.probeAll}
            </button>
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

        {(saveError || probeError) && (
          <p className="mt-3 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-text">
            {saveError ?? probeError}
          </p>
        )}

        {configNotice && (
          <p className="mt-3 rounded-md border border-line bg-accent-soft px-3 py-2 text-xs text-accent">
            {configNotice}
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

        <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {providers.map((p) => {
            const isProbingThis = probingId === p.id;
            const isEditingThis = editingProviderId === p.id;
            return (
              <div
                key={p.id}
                className={`min-w-0 rounded-lg border bg-surface px-4 py-3.5 transition-colors ${
                  isEditingThis ? "border-accent" : "border-line"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${getProbeDotClass(p.probe.status, p.configured)}`}
                    />
                    <span className="truncate text-xs font-semibold text-ink">
                      {p.label}
                    </span>
                  </div>
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] ${getCircuitBadgeClass(p.circuit.state)}`}
                  >
                    {p.circuit.state}
                  </span>
                </div>

                <div className="mt-1.5 flex items-center justify-between gap-2 font-mono text-[10px] text-ink-faint">
                  <span className="truncate">
                    {p.customCompatible && p.baseUrlEnvVar ? p.baseUrlEnvVar : p.envVar}
                  </span>
                  {p.keyHint && (
                    <span className="shrink-0 text-ink-muted">{p.keyHint}</span>
                  )}
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] text-ink-muted tabular-nums">
                  <span>probe: {p.probe.status}</span>
                  {p.probe.latencyMs !== null && <span>{p.probe.latencyMs}ms</span>}
                  {p.discoverySource === "live" && (
                    <span className="text-accent">
                      {p.discoveredModels.length} live
                    </span>
                  )}
                </div>

                {p.probe.errorMessage && (
                  <p className="mt-1.5 truncate font-mono text-[10px] text-danger-text">
                    {p.probe.errorClass}: {p.probe.errorMessage}
                  </p>
                )}

                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line-subtle pt-2.5">
                  <button
                    type="button"
                    onClick={() =>
                      isEditingThis ? setEditingProviderId(null) : openSetup(p)
                    }
                    className="inline-flex items-center gap-1 rounded border border-line bg-surface-subtle px-2 py-1 text-[11px] font-medium text-ink hover:bg-surface-sidebar"
                  >
                    <KeyRound className="h-3 w-3 text-accent" />
                    {t.models.setupApi}
                  </button>
                  {p.configured && (
                    <button
                      type="button"
                      onClick={() => handleProbe(p.id)}
                      disabled={probingId !== null}
                      className="inline-flex items-center gap-1 rounded border border-line bg-surface-subtle px-2 py-1 text-[11px] font-medium text-ink-muted hover:bg-surface-sidebar hover:text-ink disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${isProbingThis ? "animate-spin" : ""}`}
                      />
                      {t.models.fetchModels}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Inline Provider API Setup drawer */}
        {editingProvider && (
          <div className="mt-4 rounded-lg border border-accent/50 bg-surface p-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-accent" />
                <h2 className="text-sm font-semibold text-ink">
                  {editingProvider.label} — {t.models.setupApi}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setEditingProviderId(null)}
                className="rounded p-1 text-ink-faint hover:bg-surface-sidebar hover:text-ink"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              {!editingProvider.requiresBaseUrlOnly && (
                <label className="block text-xs">
                  <span className="font-medium text-ink-muted">
                    {editingProvider.envVar}
                  </span>
                  <input
                    type="password"
                    autoComplete="off"
                    value={apiKeyDraft}
                    onChange={(e) => setApiKeyDraft(e.target.value)}
                    placeholder={
                      editingProvider.keyHint ?? "Paste API key (stored in .env.local)"
                    }
                    className="mt-1.5 w-full rounded-md border border-line bg-surface-subtle px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                  />
                </label>
              )}

              {editingProvider.baseUrlEnvVar && (
                <label className="block text-xs">
                  <span className="font-medium text-ink-muted">
                    {editingProvider.baseUrlEnvVar}
                  </span>
                  <input
                    type="url"
                    value={baseUrlDraft}
                    onChange={(e) => setBaseUrlDraft(e.target.value)}
                    placeholder={
                      editingProvider.id === "ollama"
                        ? "http://127.0.0.1:11434"
                        : "https://api.example.com/v1"
                    }
                    className="mt-1.5 w-full rounded-md border border-line bg-surface-subtle px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                  />
                </label>
              )}
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleSaveProviderConfig(false)}
                  disabled={
                    configuring ||
                    (!apiKeyDraft.trim() && !baseUrlDraft.trim())
                  }
                  className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${configuring ? "animate-spin" : ""}`}
                  />
                  {t.models.saveAndFetch}
                </button>
                {editingProvider.configured && (
                  <button
                    type="button"
                    onClick={() => handleSaveProviderConfig(true)}
                    disabled={configuring}
                    className="inline-flex items-center gap-1.5 rounded-md border border-danger-border bg-danger-soft px-3 py-1.5 text-xs font-medium text-danger-text hover:opacity-90 disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    {t.models.clearKey}
                  </button>
                )}
              </div>
              {editingProvider.discoverySource === "live" && (
                <span className="font-mono text-[11px] text-accent">
                  {editingProvider.discoveredModels.length}{" "}
                  {t.models.liveGroupSuffix}
                </span>
              )}
            </div>
          </div>
        )}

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
                  const rowKey = `${key}:${activeTier}`;
                  const isCustomMode =
                    Boolean(customInputRows[rowKey]) ||
                    !knownModelSet.has(tierCfg.model);
                  const fallbackSet = new Set(tierCfg.fallback);
                  fallbackSet.add(tierCfg.model);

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
                        <div className="flex flex-col gap-1.5">
                          <select
                            aria-label={`${label} ${activeTier} model`}
                            value={
                              isCustomMode ? CUSTOM_OPTION_VALUE : tierCfg.model
                            }
                            onChange={(e) => {
                              const val = e.target.value;
                              if (val === CUSTOM_OPTION_VALUE) {
                                setCustomInputRows((prev) => ({
                                  ...prev,
                                  [rowKey]: true,
                                }));
                                return;
                              }
                              setCustomInputRows((prev) => ({
                                ...prev,
                                [rowKey]: false,
                              }));
                              updateTier(key, activeTier, { model: val });
                            }}
                            className="w-full min-w-[220px] rounded-md border border-line bg-surface px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                          >
                            {renderModelOptGroups()}
                            <option value={CUSTOM_OPTION_VALUE}>
                              {t.models.customModelOption}
                            </option>
                          </select>

                          {isCustomMode && (
                            <input
                              value={tierCfg.model}
                              onChange={(e) =>
                                updateTier(key, activeTier, {
                                  model: e.target.value,
                                })
                              }
                              placeholder="provider/model-id"
                              className="w-full min-w-[220px] rounded-md border border-line bg-surface-subtle px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                            />
                          )}
                        </div>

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
                                        fallback: tierCfg.fallback.filter(
                                          (m) => m !== fb,
                                        ),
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
                              <option value="">
                                {t.models.addFallbackPlaceholder}
                              </option>
                              {renderModelOptGroups(fallbackSet)}
                            </select>
                          )}
                        </div>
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
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-faint">
                {t.models.dryRunTitle}
              </h2>
              {isDirty && (
                <span className="font-mono text-[10px] text-warn-text">
                  {t.models.unsavedBadge}
                </span>
              )}
            </div>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              {ROLES.map(({ key, label }) => {
                const sim = simulations[key];
                if (!sim) return null;
                const skippedUnavailable = sim.skipped.filter(
                  (s) =>
                    s.reason === "missing_provider_key" ||
                    s.reason === "circuit_open",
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
                      <p className="mt-2 text-danger-text">
                        {t.models.dryRunNoCandidates}
                      </p>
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
                        {t.models.dryRunSkipped}:{" "}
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

        <div className="mt-6 rounded-lg border border-line bg-surface-subtle p-5">
          <div className="flex items-center gap-2">
            <Activity className="h-3.5 w-3.5 text-accent" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-faint">
              {t.models.telemetryTitle}
            </h2>
          </div>
          {telemetry.length === 0 ? (
            <p className="mt-3 text-xs text-ink-faint">{t.models.telemetryEmpty}</p>
          ) : (
            <div className="mt-3 overflow-x-auto rounded-md border border-line bg-surface">
              <table className="w-full text-left font-mono text-[11px] tabular-nums">
                <thead>
                  <tr className="border-b border-line text-[10px] uppercase tracking-wider text-ink-faint">
                    <th className="px-3 py-2">Role</th>
                    <th className="px-3 py-2">Model</th>
                    <th className="px-3 py-2">Tier</th>
                    <th className="px-3 py-2 text-right">Attempts</th>
                    <th className="px-3 py-2 text-right">Fallbacks</th>
                    <th className="px-3 py-2 text-right">Latency</th>
                    <th className="px-3 py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-subtle">
                  {telemetry.map((ev) => (
                    <tr key={ev.id}>
                      <td className="px-3 py-2 text-ink">{ev.role}</td>
                      <td className="max-w-[220px] truncate px-3 py-2 text-ink-body">
                        {ev.model ?? "—"}
                      </td>
                      <td className="px-3 py-2 text-ink-faint">
                        {ev.finalTier ?? ev.startTier}
                      </td>
                      <td className="px-3 py-2 text-right text-ink-muted">
                        {ev.attempts}
                      </td>
                      <td className="px-3 py-2 text-right text-ink-muted">
                        {ev.fallbacksUsed}
                      </td>
                      <td className="px-3 py-2 text-right text-ink-muted">
                        {ev.latencyMs}ms
                      </td>
                      <td className="px-3 py-2">
                        <span
                          className={
                            ev.outcome === "ok"
                              ? "text-[#10b981]"
                              : "text-danger-text"
                          }
                        >
                          {ev.errorClass ? `${ev.outcome}:${ev.errorClass}` : ev.outcome}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </WorkspaceShell>
  );
}
