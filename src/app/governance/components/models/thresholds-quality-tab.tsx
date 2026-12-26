"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Lock,
  Play,
  RotateCcw,
  Save,
  ShieldCheck,
} from "lucide-react";
import { useI18n } from "@/i18n/context";

type PolicyGroupKey = "budget" | "resilience" | "quality" | "escalation";

type PolicyConfig = {
  budget: {
    maxCostUsdPerRun: number;
    maxCostUsdPerDay: number;
    maxSteps: number;
    requireApprovalAboveUsd: number;
  };
  resilience: {
    failureThreshold: number;
    cooldownMs: number;
    maxRetries: number;
    timeoutMs: number;
    probeTimeoutMs: number;
    probeCacheTtlMs: number;
  };
  quality: {
    minCitationCoverage: number;
    maxHallucinatedCitations: 0;
    minCritiquePassScore: number;
    passScoreThreshold: number;
    warnScoreThreshold: number;
    enforceStructuredOutput: true;
  };
  escalation: {
    enabled: boolean;
    escalationScoreThreshold: number;
    maxEscalationTier: "standard" | "deep";
  };
};

type PolicyFieldMeta = {
  group: PolicyGroupKey;
  key: string;
  label: { vi: string; en: string };
  description: { vi: string; en: string };
  unit?: string;
  type: "number" | "boolean" | "enum";
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  locked?: boolean;
};

type ImpactReport = {
  baseline: { total: number; passed: number; failed: number };
  candidate: { total: number; passed: number; failed: number };
  deltaPassed: number;
  deltaFailed: number;
  regressions: Array<{
    id: string;
    category: string;
    name: string;
    beforeDetail: string;
    afterDetail: string;
  }>;
  improvements: Array<{
    id: string;
    category: string;
    name: string;
    beforeDetail: string;
    afterDetail: string;
  }>;
  hardInvariantViolations: string[];
  canSave: boolean;
};

type PolicyApiPayload = {
  source: "file" | "default";
  version: number;
  updatedAt: string | null;
  policy: PolicyConfig;
  defaults: PolicyConfig;
  metadata: PolicyFieldMeta[];
  impact?: ImpactReport;
  liveJudge: {
    status: "ready" | "ENVIRONMENT_BLOCKED";
    reason: string;
  };
};

const GROUP_META: Record<
  PolicyGroupKey,
  { title: { vi: string; en: string }; subtitle: { vi: string; en: string } }
> = {
  budget: {
    title: { vi: "1. Chi phí & Bước chạy", en: "1. Cost & Step Budget" },
    subtitle: {
      vi: "Chặn fail-closed khi vượt trần ngân sách hoặc số bước.",
      en: "Fails closed when spend or step limits are reached.",
    },
  },
  resilience: {
    title: { vi: "2. Độ tin cậy & Circuit Breaker", en: "2. Resilience & Circuit Breaker" },
    subtitle: {
      vi: "Ngắt mạch provider lỗi, retry có giới hạn và timeout.",
      en: "Provider breaker thresholds, bounded retries, and timeouts.",
    },
  },
  quality: {
    title: { vi: "3. Cổng chất lượng & Trích dẫn", en: "3. Quality & Accuracy Gates" },
    subtitle: {
      vi: "Bất biến cứng: 0 trích dẫn bịa đặt & luôn ép Zod structured output.",
      en: "Hard invariants: 0 hallucinated citations & strict structured output.",
    },
  },
  escalation: {
    title: { vi: "4. Tự động nâng tier", en: "4. Auto-Escalation" },
    subtitle: {
      vi: "Tự nâng fast → standard → deep khi điểm thấp và còn ngân sách.",
      en: "Promotes fast → standard → deep on low scores within budget cap.",
    },
  },
};

const GROUP_ORDER: PolicyGroupKey[] = ["budget", "resilience", "quality", "escalation"];

export function ThresholdsQualityTab() {
  const { locale } = useI18n();
  const lang: "vi" | "en" = locale.startsWith("vi") ? "vi" : "en";

  const [payload, setPayload] = useState<PolicyApiPayload | null>(null);
  const [draft, setDraft] = useState<PolicyConfig | null>(null);
  const [impact, setImpact] = useState<ImpactReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [runningDryRun, setRunningDryRun] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedOk, setSavedOk] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  function applyPayload(data: PolicyApiPayload) {
    setPayload(data);
    setDraft(structuredClone(data.policy));
    if (data.impact) setImpact(data.impact);
  }

  useEffect(() => {
    let cancelled = false;
    fetch("/api/policy", { cache: "no-store" })
      .then((r) => r.json())
      .then((data: PolicyApiPayload) => {
        if (!cancelled) applyPayload(data);
      })
      .catch(() => {
        if (!cancelled) setErrorMsg("Failed to load policy configuration.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const isDirty = useMemo(() => {
    if (!payload || !draft) return false;
    return JSON.stringify(payload.policy) !== JSON.stringify(draft);
  }, [payload, draft]);

  function updateField(
    group: PolicyGroupKey,
    key: string,
    value: number | boolean | string,
  ) {
    if (!draft) return;
    setDraft({
      ...draft,
      [group]: {
        ...draft[group],
        [key]: value,
      },
    });
    setImpact(null);
    setErrorMsg(null);
    setNoticeMsg(null);
  }

  async function handleDryRun() {
    if (!draft) return;
    setRunningDryRun(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await fetch("/api/policy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "dry_run", policy: draft }),
      });
      const body = (await res.json()) as {
        error?: string;
        impact?: ImpactReport;
      };
      if (body.impact) setImpact(body.impact);
      if (!res.ok) {
        setErrorMsg(body.error ?? `Dry-run failed (${res.status}).`);
        return;
      }
      setNoticeMsg(
        lang === "vi"
          ? "Đã chạy kiểm tra tác động trên 62 golden eval scenarios."
          : "Completed impact dry-run across 62 golden eval scenarios.",
      );
    } catch {
      setErrorMsg("Dry-run request failed.");
    } finally {
      setRunningDryRun(false);
    }
  }

  async function handleSave() {
    if (!draft || !payload) return;
    setSaving(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await fetch("/api/policy", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update",
          policy: draft,
          expectedVersion: payload.version,
        }),
      });
      const body = (await res.json()) as PolicyApiPayload & {
        error?: string;
        currentVersion?: number;
      };
      if (res.status === 409) {
        setErrorMsg(
          body.error ??
            `Version conflict (current: v${body.currentVersion ?? "?"}). Reload to sync.`,
        );
        return;
      }
      if (res.status === 403) {
        setErrorMsg(
          body.error ?? "Forbidden: only admin can update policy thresholds.",
        );
        return;
      }
      if (!res.ok) {
        if (body.impact) setImpact(body.impact);
        setErrorMsg(body.error ?? `Save failed (${res.status}).`);
        return;
      }
      applyPayload(body);
      setSavedOk(true);
      setTimeout(() => setSavedOk(false), 1800);
    } catch {
      setErrorMsg("Save request failed.");
    } finally {
      setSaving(false);
    }
  }

  async function handleResetGroup(group: PolicyGroupKey) {
    if (!payload) return;
    setSaving(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await fetch("/api/policy", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "reset_group",
          group,
          expectedVersion: payload.version,
        }),
      });
      const body = (await res.json()) as PolicyApiPayload & { error?: string };
      if (!res.ok) {
        setErrorMsg(body.error ?? `Reset failed (${res.status}).`);
        return;
      }
      applyPayload(body);
      setImpact(null);
      setNoticeMsg(
        lang === "vi"
          ? `Đã đặt lại nhóm "${group}" về giá trị mặc định.`
          : `Reset "${group}" thresholds to default values.`,
      );
    } catch {
      setErrorMsg("Reset request failed.");
    } finally {
      setSaving(false);
    }
  }

  if (loading || !payload || !draft) {
    return (
      <div className="mt-6 rounded-lg border border-line bg-surface p-6 text-xs text-ink-faint">
        Loading unified policy control plane...
      </div>
    );
  }

  const saveBlockedByImpact = impact !== null && !impact.canSave;

  return (
    <div className="mt-5 space-y-5">
      {/* Header status & actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5 text-xs">
          <span className="inline-flex items-center gap-1.5 font-medium text-ink">
            <ShieldCheck className="h-4 w-4 text-accent" />
            Policy v{payload.version}
          </span>
          <span className="rounded bg-surface-subtle px-2 py-0.5 font-mono text-[10px] text-ink-faint">
            source: {payload.source}
          </span>
          {isDirty && (
            <span className="rounded bg-warn-soft px-2 py-0.5 text-[10px] font-medium text-warn-text">
              {lang === "vi" ? "Chưa lưu" : "Unsaved changes"}
            </span>
          )}
          <span
            title={payload.liveJudge.reason}
            className={`rounded px-2 py-0.5 font-mono text-[10px] ${
              payload.liveJudge.status === "ready"
                ? "bg-accent-soft text-accent"
                : "bg-warn-soft text-warn-text"
            }`}
          >
            LLM-Judge: {payload.liveJudge.status}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleDryRun}
            disabled={runningDryRun}
            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-sidebar disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5 text-accent" />
            {runningDryRun
              ? lang === "vi"
                ? "Đang kiểm tra..."
                : "Running..."
              : lang === "vi"
                ? "Dry-Run 62 evals"
                : "Dry-Run 62 evals"}
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || saveBlockedByImpact}
            className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {savedOk ? <Check className="h-3.5 w-3.5" /> : <Save className="h-3.5 w-3.5" />}
            {savedOk
              ? lang === "vi"
                ? "Đã lưu"
                : "Saved"
              : lang === "vi"
                ? "Lưu Policy"
                : "Save Policy"}
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-text">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 break-words">{errorMsg}</span>
        </div>
      )}

      {noticeMsg && (
        <div className="rounded-md border border-line bg-accent-soft px-3 py-2 text-xs text-accent">
          {noticeMsg}
        </div>
      )}

      {/* Dry-run Impact Panel */}
      {impact && (
        <div className="rounded-lg border border-line bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
              {lang === "vi"
                ? "Báo cáo tác động Pre-Flight (62 Golden Evals)"
                : "Pre-Flight Impact Report (62 Golden Evals)"}
            </h3>
            <span
              className={`rounded px-2 py-0.5 font-mono text-[10px] font-medium ${
                impact.canSave
                  ? "bg-accent-soft text-accent"
                  : "bg-danger-soft text-danger-text"
              }`}
            >
              {impact.canSave ? "CAN SAVE" : "BLOCKED BY INVARIANT"}
            </span>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-3 font-mono text-xs tabular-nums sm:grid-cols-4">
            <div className="rounded border border-line-subtle bg-surface-subtle px-3 py-2">
              <div className="text-[10px] text-ink-faint">Baseline</div>
              <div className="font-semibold text-ink">
                {impact.baseline.passed}/{impact.baseline.total} PASS
              </div>
            </div>
            <div className="rounded border border-line-subtle bg-surface-subtle px-3 py-2">
              <div className="text-[10px] text-ink-faint">Candidate</div>
              <div className="font-semibold text-ink">
                {impact.candidate.passed}/{impact.candidate.total} PASS
              </div>
            </div>
            <div className="rounded border border-line-subtle bg-surface-subtle px-3 py-2">
              <div className="text-[10px] text-ink-faint">Delta PASS</div>
              <div
                className={`font-semibold ${
                  impact.deltaPassed < 0
                    ? "text-danger-text"
                    : impact.deltaPassed > 0
                      ? "text-accent"
                      : "text-ink"
                }`}
              >
                {impact.deltaPassed >= 0 ? `+${impact.deltaPassed}` : impact.deltaPassed}
              </div>
            </div>
            <div className="rounded border border-line-subtle bg-surface-subtle px-3 py-2">
              <div className="text-[10px] text-ink-faint">Regressions</div>
              <div
                className={`font-semibold ${
                  impact.regressions.length > 0 ? "text-danger-text" : "text-ink"
                }`}
              >
                {impact.regressions.length}
              </div>
            </div>
          </div>

          {impact.hardInvariantViolations.length > 0 && (
            <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-danger-text">
              {impact.hardInvariantViolations.map((v) => (
                <li key={v}>{v}</li>
              ))}
            </ul>
          )}

          {impact.regressions.length > 0 && (
            <div className="mt-3 space-y-1.5">
              <div className="text-[11px] font-medium text-warn-text">
                {lang === "vi" ? "Các scenario chuyển PASS → FAIL:" : "Scenarios changed PASS → FAIL:"}
              </div>
              <div className="max-h-36 overflow-auto rounded border border-line-subtle bg-surface-subtle p-2 font-mono text-[11px]">
                {impact.regressions.map((r) => (
                  <div key={r.id} className="py-0.5 text-ink-muted">
                    <span className="font-semibold text-danger-text">{r.id}</span>{" "}
                    {r.name}: {r.afterDetail}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* 4 Policy Groups */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {GROUP_ORDER.map((group) => {
          const fields = payload.metadata.filter((m) => m.group === group);
          const groupMeta = GROUP_META[group];
          return (
            <section
              key={group}
              className="flex min-w-0 flex-col rounded-lg border border-line bg-surface"
            >
              <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-ink">
                    {groupMeta.title[lang]}
                  </h2>
                  <p className="mt-0.5 text-[11px] text-ink-faint">
                    {groupMeta.subtitle[lang]}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleResetGroup(group)}
                  disabled={saving}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-line px-2 py-1 text-[10px] font-medium text-ink-muted hover:bg-surface-subtle hover:text-ink disabled:opacity-50"
                  title="Reset group to default"
                >
                  <RotateCcw className="h-3 w-3" />
                  Reset
                </button>
              </div>

              <div className="divide-y divide-line-subtle px-4">
                {fields.map((field) => {
                  const groupValues = draft[group] as Record<string, unknown>;
                  const defaultValues = payload.defaults[group] as Record<string, unknown>;
                  const val = groupValues[field.key];
                  const defVal = defaultValues[field.key];

                  return (
                    <div
                      key={`${field.group}.${field.key}`}
                      className="flex flex-col gap-1.5 py-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 flex-1 pr-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-medium text-ink">
                            {field.label[lang]}
                          </span>
                          {field.locked && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-surface-sidebar px-1.5 py-0.5 font-mono text-[9px] text-ink-muted">
                              <Lock className="h-2.5 w-2.5" />
                              LOCKED
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-[11px] text-ink-faint">
                          {field.description[lang]}
                        </p>
                        <div className="mt-1 font-mono text-[10px] text-ink-faint tabular-nums">
                          default: {String(defVal)}
                          {field.unit ? ` ${field.unit}` : ""}
                          {field.type === "number" && field.min !== undefined && field.max !== undefined
                            ? ` · bounds: [${field.min}–${field.max}]`
                            : ""}
                        </div>
                      </div>

                      <div className="shrink-0">
                        {field.type === "boolean" ? (
                          <button
                            type="button"
                            disabled={field.locked}
                            onClick={() => updateField(group, field.key, !Boolean(val))}
                            className={`rounded-md border px-3 py-1 font-mono text-xs font-medium transition-colors ${
                              val
                                ? "border-accent bg-accent-soft text-accent"
                                : "border-line bg-surface-subtle text-ink-faint"
                            } disabled:cursor-not-allowed disabled:opacity-70`}
                          >
                            {val ? "ON" : "OFF"}
                          </button>
                        ) : field.type === "enum" && field.options ? (
                          <select
                            value={String(val)}
                            disabled={field.locked}
                            onChange={(e) => updateField(group, field.key, e.target.value)}
                            className="rounded-md border border-line bg-surface-subtle px-2.5 py-1 font-mono text-xs text-ink focus:border-accent focus:outline-none disabled:opacity-60"
                          >
                            {field.options.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="number"
                              value={Number(val)}
                              min={field.min}
                              max={field.max}
                              step={field.step ?? 1}
                              disabled={field.locked}
                              onChange={(e) => {
                                const parsed = Number(e.target.value);
                                if (Number.isFinite(parsed)) {
                                  updateField(group, field.key, parsed);
                                }
                              }}
                              className="w-24 rounded-md border border-line bg-surface-subtle px-2.5 py-1 text-right font-mono text-xs text-ink tabular-nums focus:border-accent focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                            />
                            {field.unit && (
                              <span className="w-10 font-mono text-[10px] text-ink-faint">
                                {field.unit}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
