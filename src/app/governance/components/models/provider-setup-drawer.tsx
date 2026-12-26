"use client";

import { useState } from "react";
import {
  AlertTriangle,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import {
  getSourceBadgeClass,
  type CredentialStatusItem,
  type ProbeResult,
  type Provider,
  type SecretStoreMode,
} from "./types";

type ProviderSetupDrawerProps = {
  credential: CredentialStatusItem;
  provider?: Provider | null;
  secretStoreMode: SecretStoreMode;
  apiKeyDraft: string;
  baseUrlDraft: string;
  configuring: boolean;
  testing: boolean;
  testResult: ProbeResult | null;
  saveAndFetchLabel: string;
  setupApiLabel: string;
  clearKeyLabel: string;
  liveGroupSuffix: string;
  onApiKeyChange: (val: string) => void;
  onBaseUrlChange: (val: string) => void;
  onTestConnection: () => void;
  onResetBreaker?: (providerId: string) => void;
  onSave: (clearKey: boolean) => void;
  onClose: () => void;
};

export function ProviderSetupDrawer({
  credential,
  provider,
  secretStoreMode,
  apiKeyDraft,
  baseUrlDraft,
  configuring,
  testing,
  testResult,
  saveAndFetchLabel,
  setupApiLabel,
  clearKeyLabel,
  liveGroupSuffix,
  onApiKeyChange,
  onBaseUrlChange,
  onTestConnection,
  onResetBreaker,
  onSave,
  onClose,
}: ProviderSetupDrawerProps) {
  const [showKey, setShowKey] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  const isLlm = credential.category === "llm";
  const hasControlChars = /[\r\n\0]/.test(apiKeyDraft) || /[\r\n\0]/.test(baseUrlDraft);
  const invalidBaseUrl = (() => {
    const trimmed = baseUrlDraft.trim();
    if (!trimmed) return false;
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol !== "http:" && parsed.protocol !== "https:";
    } catch {
      return true;
    }
  })();
  const validationError = hasControlChars
    ? "Input contains invalid control characters or newlines."
    : invalidBaseUrl
      ? "Base URL must be a valid http:// or https:// URL."
      : null;
  const canSave = Boolean((apiKeyDraft.trim() || baseUrlDraft.trim()) && !validationError);
  const originLabel = credential.origin ?? credential.source;

  return (
    <div className="mt-4 min-w-0 rounded-lg border border-accent/50 bg-surface p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <KeyRound className="h-4 w-4 shrink-0 text-accent" />
          <h2 className="truncate text-sm font-semibold text-ink">
            {credential.label} — {setupApiLabel}
          </h2>
          <span
            className={`rounded px-1.5 py-0.5 font-mono text-[10px] uppercase ${getSourceBadgeClass(credential.source)}`}
          >
            origin: {originLabel}
          </span>
          <span className="rounded bg-surface-subtle px-1.5 py-0.5 font-mono text-[10px] text-ink-faint">
            store: {secretStoreMode}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {credential.consoleUrl && (
            <a
              href={credential.consoleUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-1 rounded border border-line bg-surface-subtle px-2 py-1 text-[11px] font-medium text-accent hover:bg-surface-sidebar"
            >
              Console
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-ink-faint hover:bg-surface-sidebar hover:text-ink"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Non-admin warning shown before users click save/test */}
      <div className="mt-3 flex items-start gap-2 rounded-md border border-line bg-warn-soft/50 px-3 py-2 text-[11px] text-warn-text">
        <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>
          Admin role required to test connections, save, or clear credentials. Non-admin requests
          are rejected with HTTP 403 and logged to <code>audit_logs</code>.
        </span>
      </div>

      {credential.origin === "os_env" && (
        <div className="mt-2 flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft/70 px-3 py-2 text-[11px] text-danger-text">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            This variable is inherited from <strong>OS / User environment</strong> (not{" "}
            <code>.env.local</code>). Clearing it here only removes it from the current Node.js
            process — remove <code>{credential.envVar}</code> from your OS environment variables so
            it does not reload after restart.
          </span>
        </div>
      )}

      {validationError && (
        <p className="mt-2 rounded-md border border-danger-border bg-danger-soft px-3 py-1.5 text-[11px] text-danger-text">
          {validationError}
        </p>
      )}

      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
        {!credential.requiresBaseUrlOnly && (
          <label className="block min-w-0 text-xs">
            <span className="font-medium text-ink-muted">{credential.envVar}</span>
            <div className="relative mt-1.5">
              <input
                type={showKey ? "text" : "password"}
                autoComplete="off"
                value={apiKeyDraft}
                onChange={(e) => onApiKeyChange(e.target.value)}
                placeholder={
                  credential.keyHint
                    ? `${credential.keyHint} (leave blank to keep current)`
                    : secretStoreMode === "vault"
                      ? "Paste API key (encrypted in vault)"
                      : "Paste API key (stored in .env.local)"
                }
                className="w-full rounded-md border border-line bg-surface-subtle py-2 pl-3 pr-9 font-mono text-xs text-ink focus:border-accent focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowKey((prev) => !prev)}
                aria-label={showKey ? "Hide API key" : "Show API key"}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-ink-faint hover:text-ink"
              >
                {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </label>
        )}

        {credential.baseUrlEnvVar && (
          <label className="block min-w-0 text-xs">
            <span className="font-medium text-ink-muted">{credential.baseUrlEnvVar}</span>
            <input
              type="url"
              value={baseUrlDraft}
              onChange={(e) => onBaseUrlChange(e.target.value)}
              placeholder={
                credential.id === "ollama"
                  ? "http://127.0.0.1:11434"
                  : credential.baseUrlOrigin ?? "https://api.example.com/v1"
              }
              className="mt-1.5 w-full rounded-md border border-line bg-surface-subtle px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
            />
          </label>
        )}
      </div>

      {testResult && (
        <div
          className={`mt-3 rounded-md border px-3 py-2 font-mono text-[11px] tabular-nums ${
            testResult.status === "healthy"
              ? "border-line bg-accent-soft text-accent"
              : "border-danger-border bg-danger-soft text-danger-text"
          }`}
        >
          Dry-run test: <strong>{testResult.status}</strong>
          {testResult.httpStatus !== null ? ` · HTTP ${testResult.httpStatus}` : ""}
          {testResult.latencyMs !== null ? ` · ${testResult.latencyMs}ms` : ""}
          {testResult.errorClass ? ` · ${testResult.errorClass}` : ""}
          {testResult.errorMessage ? ` — ${testResult.errorMessage}` : ""}
          {testResult.discoveredModels && testResult.discoveredModels.length > 0
            ? ` · ${testResult.discoveredModels.length} models`
            : ""}
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onTestConnection}
            disabled={testing || configuring || Boolean(validationError)}
            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface-subtle px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-sidebar disabled:opacity-50"
          >
            <Zap className={`h-3.5 w-3.5 text-accent ${testing ? "animate-pulse" : ""}`} />
            {testing ? "Testing..." : "Test Connection"}
          </button>

          {provider && provider.circuit.state !== "closed" && onResetBreaker && (
            <button
              type="button"
              onClick={() => onResetBreaker(credential.id)}
              disabled={configuring || testing}
              className="inline-flex items-center gap-1.5 rounded-md border border-danger-border bg-danger-soft px-3 py-1.5 text-xs font-medium text-danger-text hover:opacity-90 disabled:opacity-50"
            >
              Reset Breaker
            </button>
          )}

          <button
            type="button"
            onClick={() => onSave(false)}
            disabled={configuring || testing || !canSave}
            className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${configuring ? "animate-spin" : ""}`} />
            {isLlm ? saveAndFetchLabel : "Save Key"}
          </button>

          {credential.configured && !confirmClear && (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              disabled={configuring || testing}
              className="inline-flex items-center gap-1.5 rounded-md border border-danger-border bg-danger-soft px-3 py-1.5 text-xs font-medium text-danger-text hover:opacity-90 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {clearKeyLabel}
            </button>
          )}

          {credential.configured && confirmClear && (
            <div className="inline-flex items-center gap-1.5 rounded-md border border-danger-border bg-danger-soft px-2 py-1">
              <AlertTriangle className="h-3.5 w-3.5 text-danger-text" />
              <span className="text-[11px] text-danger-text">Confirm clear?</span>
              <button
                type="button"
                onClick={() => {
                  setConfirmClear(false);
                  onSave(true);
                }}
                disabled={configuring}
                className="rounded bg-danger-text px-2 py-0.5 text-[11px] font-medium text-white hover:opacity-90"
              >
                Yes, Clear
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="rounded border border-line bg-surface px-2 py-0.5 text-[11px] text-ink-muted hover:text-ink"
              >
                Cancel
              </button>
            </div>
          )}
        </div>

        {provider && provider.discoverySource === "live" && (
          <span className="font-mono text-[11px] text-accent tabular-nums">
            {provider.discoveredModels.length} {liveGroupSuffix}
          </span>
        )}
      </div>
    </div>
  );
}
