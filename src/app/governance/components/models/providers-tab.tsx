"use client";

import { KeyRound, RefreshCw } from "lucide-react";
import { ProviderSetupDrawer } from "./provider-setup-drawer";
import {
  getCircuitBadgeClass,
  getProbeDotClass,
  getSourceBadgeClass,
  type CredentialCategory,
  type CredentialStatusItem,
  type ProbeResult,
  type Provider,
  type SecretStoreMode,
} from "./types";

const CATEGORY_META: Array<{ key: CredentialCategory; label: string }> = [
  { key: "llm", label: "LLM Providers" },
  { key: "tools", label: "Search & Scrape Tools" },
  { key: "queue", label: "Background Queues" },
];

type ProvidersTabProps = {
  credentials: CredentialStatusItem[];
  providerMap: Map<string, Provider>;
  secretStoreMode: SecretStoreMode;
  editingId: string | null;
  probingId: string | null;
  apiKeyDraft: string;
  baseUrlDraft: string;
  configuring: boolean;
  testing: boolean;
  testResult: ProbeResult | null;
  labels: {
    setupApi: string;
    fetchModels: string;
    saveAndFetch: string;
    clearKey: string;
    liveGroupSuffix: string;
  };
  onOpenSetup: (cred: CredentialStatusItem) => void;
  onCloseSetup: () => void;
  onProbe: (providerId: string) => void;
  onResetBreaker: (providerId: string) => void;
  onApiKeyChange: (val: string) => void;
  onBaseUrlChange: (val: string) => void;
  onTestConnection: () => void;
  onSave: (clearKey: boolean) => void;
};

export function ProvidersTab({
  credentials,
  providerMap,
  secretStoreMode,
  editingId,
  probingId,
  apiKeyDraft,
  baseUrlDraft,
  configuring,
  testing,
  testResult,
  labels,
  onOpenSetup,
  onCloseSetup,
  onProbe,
  onResetBreaker,
  onApiKeyChange,
  onBaseUrlChange,
  onTestConnection,
  onSave,
}: ProvidersTabProps) {
  const editingCredential = credentials.find((c) => c.id === editingId) ?? null;

  return (
    <div className="mt-5 space-y-6">
      {CATEGORY_META.map(({ key, label }) => {
        const items = credentials.filter((c) => c.category === key);
        if (items.length === 0) return null;
        return (
          <section key={key}>
            <h2 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-ink-faint">
              {label}
            </h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {items.map((cred) => {
                const provider = providerMap.get(cred.id);
                const isEditing = editingId === cred.id;
                const isProbing = probingId === cred.id;
                return (
                  <div
                    key={cred.id}
                    className={`min-w-0 rounded-lg border bg-surface px-4 py-3.5 ${
                      isEditing ? "border-accent" : "border-line"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            provider
                              ? getProbeDotClass(provider.probe.status, cred.configured)
                              : cred.configured
                                ? "bg-[#10b981]"
                                : "bg-switch-off"
                          }`}
                        />
                        <span className="truncate text-xs font-semibold text-ink">
                          {cred.label}
                        </span>
                      </div>
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] ${getSourceBadgeClass(cred.source)}`}
                        title={`origin: ${cred.origin ?? cred.source}`}
                      >
                        {cred.origin === "os_env"
                          ? "os_env"
                          : cred.origin === "env_file"
                            ? "env_file"
                            : cred.source}
                      </span>
                    </div>
                    <div className="mt-1.5 flex items-center justify-between gap-2 font-mono text-[10px] text-ink-faint">
                      <span className="truncate">{cred.envVar}</span>
                      {cred.keyHint && (
                        <span className="shrink-0 text-ink-muted">{cred.keyHint}</span>
                      )}
                    </div>
                    {provider && (
                      <div className="mt-2 space-y-1 font-mono text-[10px] text-ink-muted tabular-nums">
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                          <span>probe: {provider.probe.status}</span>
                          {provider.probe.latencyMs !== null && (
                            <span>{provider.probe.latencyMs}ms</span>
                          )}
                          <span
                            className={`rounded px-1 py-0.5 text-[9px] ${getCircuitBadgeClass(provider.circuit.state)}`}
                          >
                            {provider.circuit.state}
                          </span>
                        </div>
                        {(provider.probe.errorClass || provider.probe.errorMessage) &&
                          provider.probe.status !== "healthy" &&
                          provider.probe.status !== "unconfigured" && (
                            <p
                              className="truncate text-[10px] text-danger-text"
                              title={provider.probe.errorMessage ?? provider.probe.errorClass ?? undefined}
                            >
                              {provider.probe.errorClass ? `[${provider.probe.errorClass}] ` : ""}
                              {provider.probe.errorMessage ?? ""}
                            </p>
                          )}
                      </div>
                    )}
                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line-subtle pt-2.5">
                      <button
                        type="button"
                        onClick={() => (isEditing ? onCloseSetup() : onOpenSetup(cred))}
                        className="inline-flex items-center gap-1 rounded border border-line bg-surface-subtle px-2 py-1 text-[11px] font-medium text-ink hover:bg-surface-sidebar"
                      >
                        <KeyRound className="h-3 w-3 text-accent" />
                        {labels.setupApi}
                      </button>
                      {provider && cred.configured && (
                        <button
                          type="button"
                          onClick={() => onProbe(cred.id)}
                          disabled={probingId !== null}
                          className="inline-flex items-center gap-1 rounded border border-line bg-surface-subtle px-2 py-1 text-[11px] font-medium text-ink-muted hover:bg-surface-sidebar hover:text-ink disabled:opacity-50"
                        >
                          <RefreshCw className={`h-3 w-3 ${isProbing ? "animate-spin" : ""}`} />
                          {labels.fetchModels}
                        </button>
                      )}
                      {provider && provider.circuit.state !== "closed" && (
                        <button
                          type="button"
                          onClick={() => onResetBreaker(cred.id)}
                          className="inline-flex items-center gap-1 rounded border border-danger-border bg-danger-soft px-2 py-1 text-[11px] font-medium text-danger-text hover:opacity-90"
                        >
                          Reset Breaker
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}

      {editingCredential && (
        <ProviderSetupDrawer
          credential={editingCredential}
          provider={providerMap.get(editingCredential.id)}
          secretStoreMode={secretStoreMode}
          apiKeyDraft={apiKeyDraft}
          baseUrlDraft={baseUrlDraft}
          configuring={configuring}
          testing={testing}
          testResult={testResult}
          saveAndFetchLabel={labels.saveAndFetch}
          setupApiLabel={labels.setupApi}
          clearKeyLabel={labels.clearKey}
          liveGroupSuffix={labels.liveGroupSuffix}
          onApiKeyChange={onApiKeyChange}
          onBaseUrlChange={onBaseUrlChange}
          onTestConnection={onTestConnection}
          onResetBreaker={onResetBreaker}
          onSave={onSave}
          onClose={onCloseSetup}
        />
      )}
    </div>
  );
}
