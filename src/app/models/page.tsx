"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, Play, RefreshCw, Save } from "lucide-react";
import { WorkspaceShell } from "@/components/workspace-shell";
import { useI18n } from "@/i18n/context";
import { PricingTab, TelemetryTab } from "./components/pricing-telemetry-tab";
import { ProvidersTab } from "./components/providers-tab";
import { RoutingTab } from "./components/routing-tab";
import { ThresholdsQualityTab } from "./components/thresholds-quality-tab";
import type {
  AgentRoleKey,
  CredentialStatusItem,
  ModelsApiPayload,
  ModelsPageTab,
  PricingEntry,
  ProbeResult,
  Provider,
  Routing,
  RoutingValidationReport,
  SecretStoreMode,
  Simulation,
  TelemetryEvent,
  UsageSummary,
} from "./components/types";

export default function ModelsPage() {
  const { t, intlLocale } = useI18n();
  const [activeTab, setActiveTab] = useState<ModelsPageTab>("providers");
  const [secretStoreMode, setSecretStoreMode] = useState<SecretStoreMode>("env");
  const [providers, setProviders] = useState<Provider[]>([]);
  const [credentials, setCredentials] = useState<CredentialStatusItem[]>([]);
  const [pricing, setPricing] = useState<PricingEntry[]>([]);
  const [routing, setRouting] = useState<Routing | null>(null);
  const [routingValidation, setRoutingValidation] = useState<RoutingValidationReport | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState("");
  const [simulations, setSimulations] = useState<Record<AgentRoleKey, Simulation> | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetryEvent[]>([]);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [probingId, setProbingId] = useState<string | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [showSim, setShowSim] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [baseUrlDraft, setBaseUrlDraft] = useState("");
  const [configuring, setConfiguring] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ProbeResult | null>(null);
  const [configNotice, setConfigNotice] = useState<string | null>(null);

  function applyPayload(data: ModelsApiPayload) {
    setProviders(data.providers);
    if (data.credentials) setCredentials(data.credentials);
    if (data.secretStoreMode) setSecretStoreMode(data.secretStoreMode);
    setPricing(data.pricing ?? []);
    setRouting(data.routing);
    if (data.routingValidation) setRoutingValidation(data.routingValidation);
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
      .then((data: { usage: UsageSummary }) => setUsage(data.usage))
      .catch(() => {});
  }, []);

  const isDirty = useMemo(
    () => Boolean(routing && savedSnapshot && JSON.stringify(routing) !== savedSnapshot),
    [routing, savedSnapshot],
  );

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
        .then((data: {
          simulations?: Record<AgentRoleKey, Simulation>;
          routingValidation?: RoutingValidationReport;
        } | null) => {
          if (data?.simulations) setSimulations(data.simulations);
          if (data?.routingValidation) setRoutingValidation(data.routingValidation);
        })
        .catch(() => {});
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [routing, isDirty]);

  const providerMap = useMemo(() => new Map(providers.map((p) => [p.id, p])), [providers]);
  const effectiveCredentials = useMemo<CredentialStatusItem[]>(
    () => (credentials.length > 0 ? credentials : providers.map((p) => ({
      id: p.id, label: p.label, category: "llm", envVar: p.envVar,
      baseUrlEnvVar: p.baseUrlEnvVar, requiresBaseUrlOnly: p.requiresBaseUrlOnly,
      configured: p.configured, keyHint: p.keyHint, baseUrlConfigured: p.baseUrlConfigured,
      baseUrlOrigin: p.baseUrlOrigin, source: p.configured ? "env" : "unset", updatedAt: null,
    }))),
    [credentials, providers],
  );

  const editingCredential = effectiveCredentials.find((c) => c.id === editingId) ?? null;

  function openSetup(cred: CredentialStatusItem) {
    setProbeError(null);
    setConfigNotice(null);
    setTestResult(null);
    setEditingId(cred.id);
    setApiKeyDraft("");
    setBaseUrlDraft(cred.baseUrlConfigured ? cred.baseUrlOrigin ?? "" : "");
  }

  async function handleProbe(providerId?: string) {
    setProbeError(null);
    setConfigNotice(null);
    setProbingId(providerId ?? "all");
    try {
      const res = await fetch("/api/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "probe", ...(providerId ? { providerId } : {}), force: true }),
      });
      if (res.status === 403) return setProbeError(t.models.probeForbidden);
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        return setProbeError(err.error ?? t.models.probeError);
      }
      applyPayload((await res.json()) as ModelsApiPayload);
    } catch {
      setProbeError(t.models.probeError);
    } finally {
      setProbingId(null);
    }
  }

  async function handleResetBreaker(providerId: string) {
    setProbeError(null);
    setConfigNotice(null);
    try {
      const res = await fetch("/api/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reset_breaker", providerId }),
      });
      if (res.status === 403) return setProbeError(t.models.probeForbidden);
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        return setProbeError(err.error ?? t.models.probeError);
      }
      applyPayload((await res.json()) as ModelsApiPayload);
      setConfigNotice(`Circuit breaker reset for ${providerId}.`);
    } catch {
      setProbeError(t.models.probeError);
    }
  }

  async function handleTestConnection() {
    if (!editingCredential) return;
    setProbeError(null);
    setTestResult(null);
    setTesting(true);
    try {
      const res = await fetch("/api/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "test_connection",
          providerId: editingCredential.id,
          ...(apiKeyDraft.trim() ? { apiKey: apiKeyDraft.trim() } : {}),
          ...(baseUrlDraft.trim() ? { baseUrl: baseUrlDraft.trim() } : {}),
        }),
      });
      if (res.status === 403) return setProbeError(t.models.probeForbidden);
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        return setProbeError(err.error ?? t.models.probeError);
      }
      setTestResult(((await res.json()) as { probe: ProbeResult }).probe);
    } catch {
      setProbeError(t.models.probeError);
    } finally {
      setTesting(false);
    }
  }

  async function handleSaveCredential(clearKey: boolean) {
    if (!editingCredential) return;
    setProbeError(null);
    setConfigNotice(null);
    setConfiguring(true);
    try {
      const body: Record<string, unknown> = {
        action: "configure_provider",
        providerId: editingCredential.id,
        probeAfterSave: editingCredential.category === "llm" && !clearKey,
      };
      if (!editingCredential.requiresBaseUrlOnly) {
        if (clearKey) body.apiKey = null;
        else if (apiKeyDraft.trim()) body.apiKey = apiKeyDraft.trim();
      }
      if (editingCredential.baseUrlEnvVar) {
        if (baseUrlDraft.trim()) body.baseUrl = baseUrlDraft.trim();
        else if (clearKey && editingCredential.requiresBaseUrlOnly) body.baseUrl = null;
      }
      const res = await fetch("/api/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.status === 403) return setProbeError(t.models.configForbidden);
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        return setProbeError(err.error ?? t.models.configError);
      }
      applyPayload((await res.json()) as ModelsApiPayload);
      setApiKeyDraft("");
      setTestResult(null);
      setConfigNotice(t.models.configSaved);
      if (clearKey) setEditingId(null);
    } catch {
      setProbeError(t.models.configError);
    } finally {
      setConfiguring(false);
    }
  }

  async function handleSaveRouting() {
    if (!routing) return;
    setSaveError(null);
    const res = await fetch("/api/models", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(routing),
    });
    if (res.status === 403) return setSaveError(t.models.saveForbidden);
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      return setSaveError(err.error ?? t.models.saveError);
    }
    applyPayload((await res.json()) as ModelsApiPayload);
    setSaved(true);
    setTimeout(() => setSaved(false), 1800);
  }

  const tabs: Array<{ key: ModelsPageTab; label: string }> = [
    { key: "providers", label: t.models.tabProviders },
    { key: "routing", label: t.models.tabRouting },
    { key: "thresholds", label: t.models.tabThresholds },
    { key: "pricing", label: t.models.tabPricing },
    { key: "telemetry", label: t.models.tabTelemetry },
  ];

  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-5xl px-4 py-8 sm:px-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight text-ink">{t.models.title}</h1>
            <span className="rounded bg-surface-subtle px-2 py-0.5 font-mono text-[10px] text-ink-faint">
              store: {secretStoreMode}
            </span>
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
              <RefreshCw className={`h-3.5 w-3.5 text-accent ${probingId === "all" ? "animate-spin" : ""}`} />
              {probingId === "all" ? t.models.probing : t.models.probeAll}
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab("routing");
                setShowSim((v) => !v);
              }}
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-sidebar"
            >
              <Play className="h-3.5 w-3.5 text-accent" />
              Dry-Run
            </button>
            <button
              type="button"
              onClick={handleSaveRouting}
              disabled={!routing}
              className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {saved ? <Check className="h-3.5 w-3.5" /> : <Save className="h-3.5 w-3.5" />}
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
            <span>{t.models.runsLogged}: {usage.totalEntries}</span>
            <span>
              {t.models.tokens}: {(usage.totalInputTokens + usage.totalOutputTokens).toLocaleString(intlLocale)}
            </span>
            <span>{t.models.estCost}: ${usage.totalCostUsd.toFixed(4)}</span>
          </div>
        )}

        <div className="mt-5 inline-flex flex-wrap rounded-md border border-line bg-surface p-0.5">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`rounded px-3.5 py-1.5 text-xs font-medium transition-colors ${
                activeTab === tab.key ? "bg-surface-sidebar text-ink" : "text-ink-faint hover:text-ink"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {activeTab === "providers" && (
          <ProvidersTab
            credentials={effectiveCredentials}
            providerMap={providerMap}
            secretStoreMode={secretStoreMode}
            editingId={editingId}
            probingId={probingId}
            apiKeyDraft={apiKeyDraft}
            baseUrlDraft={baseUrlDraft}
            configuring={configuring}
            testing={testing}
            testResult={testResult}
            labels={{
              setupApi: t.models.setupApi,
              fetchModels: t.models.fetchModels,
              saveAndFetch: t.models.saveAndFetch,
              clearKey: t.models.clearKey,
              liveGroupSuffix: t.models.liveGroupSuffix,
            }}
            onOpenSetup={openSetup}
            onCloseSetup={() => setEditingId(null)}
            onProbe={handleProbe}
            onResetBreaker={handleResetBreaker}
            onApiKeyChange={setApiKeyDraft}
            onBaseUrlChange={setBaseUrlDraft}
            onTestConnection={handleTestConnection}
            onSave={handleSaveCredential}
          />
        )}

        {activeTab === "routing" && (
          <RoutingTab
            providers={providers}
            pricing={pricing}
            routing={routing}
            routingValidation={routingValidation}
            simulations={simulations}
            isDirty={isDirty}
            showSim={showSim}
            labels={{
              tierFast: t.models.tierFast, tierStandard: t.models.tierStandard, tierDeep: t.models.tierDeep,
              colAgent: t.models.colAgent, colDefaultTier: t.models.colDefaultTier, colPrimary: t.models.colPrimary,
              colFallback: t.models.colFallback, colRetries: t.models.colRetries, configuredOk: t.models.configuredOk,
              missingKey: t.models.missingKey, priceUnknown: t.models.priceUnknown, priceLocal: t.models.priceLocal,
              liveGroupSuffix: t.models.liveGroupSuffix, suggestedGroupSuffix: t.models.suggestedGroupSuffix,
              customModelOption: t.models.customModelOption, addFallbackPlaceholder: t.models.addFallbackPlaceholder,
              dryRunTitle: t.models.dryRunTitle, dryRunNoCandidates: t.models.dryRunNoCandidates,
              dryRunSkipped: t.models.dryRunSkipped, unsavedBadge: t.models.unsavedBadge,
              presetGoogleOnly: t.models.presetGoogleOnly, presetFlashLiteAll: t.models.presetFlashLiteAll,
              preFlightTitle: t.models.preFlightTitle, preFlightSlots: t.models.preFlightSlots,
              preFlightErrors: t.models.preFlightErrors, preFlightWarnings: t.models.preFlightWarnings,
              noKeyTag: t.models.noKeyTag,
            }}
            onRoutingChange={setRouting}
          />
        )}

        {activeTab === "thresholds" && <ThresholdsQualityTab />}
        {activeTab === "pricing" && <PricingTab pricing={pricing} />}
        {activeTab === "telemetry" && (
          <TelemetryTab telemetry={telemetry} title={t.models.telemetryTitle} emptyText={t.models.telemetryEmpty} />
        )}
      </div>
    </WorkspaceShell>
  );
}
