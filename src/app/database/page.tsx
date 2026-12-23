"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  Eye,
  Lock,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  Wrench,
} from "lucide-react";
import { WorkspaceShell } from "@/components/workspace-shell";
import { useI18n } from "@/i18n/context";

interface TableStat {
  name: string;
  group: "research" | "platform" | "governance" | "runtime";
  rowCount: number;
  columnCount: number;
  oldestAt: string | null;
  newestAt: string | null;
  immutable: boolean;
  prunable: boolean;
  pruneRule: string | null;
}

interface DatabaseOverviewResponse {
  checkedAt: string;
  connection: {
    kind: "local_file" | "remote";
    location: string;
    fileBytes: number | null;
    walBytes: number | null;
  };
  pragmas: {
    journalMode: string;
    foreignKeys: boolean;
    pageSize: number;
    pageCount: number;
    freelistCount: number;
    estimatedBytes: number;
    freeBytes: number;
  };
  totals: {
    tableCount: number;
    totalRows: number;
    legacyDemoRuns: number;
  };
  parity: {
    status: "in_sync" | "drift_detected";
    expectedTables: number;
    actualTables: number;
    missingTables: string[];
    extraTables: string[];
    columnMismatches: string[];
  };
  tables: TableStat[];
  permissions: {
    role: string;
    canInspect: boolean;
    canManageDatabase: boolean;
  };
}

interface TableBrowseResponse {
  table: string;
  group: string;
  immutable: boolean;
  columns: string[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  rows: Record<string, unknown>[];
}

interface MaintenanceResponse {
  result: {
    action: "integrity_check" | "optimize" | "vacuum";
    ok: boolean;
    durationMs: number;
    bytesBefore: number;
    bytesAfter: number;
    reclaimedBytes: number;
    details: string[];
  };
}

interface PruneResponse {
  result: {
    dryRun: boolean;
    target: string;
    olderThanDays: number;
    modeFilter: "all" | "demo";
    cutoffIso: string;
    matchedCount: number;
    deletedCount: number;
  };
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatShortCell(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "string") {
    return value.length > 72 ? `${value.slice(0, 72)}…` : value;
  }
  return String(value);
}

const PRUNABLE_OPTIONS = [
  "runtime_telemetry",
  "usage_ledger",
  "research_runs",
  "threads",
  "agent_lessons",
  "approval_requests",
] as const;

export default function DatabasePage() {
  const { t, intlLocale } = useI18n();
  const [tab, setTab] = useState<"tables" | "maintenance">("tables");
  const [overview, setOverview] = useState<DatabaseOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);

  // Table inspector state
  const [selectedTable, setSelectedTable] = useState<string>("research_runs");
  const [tableData, setTableData] = useState<TableBrowseResponse | null>(null);
  const [tableLoading, setTableLoading] = useState(false);
  const [tableSearch, setTableSearch] = useState("");
  const [tablePage, setTablePage] = useState(1);
  const [expandedRowIdx, setExpandedRowIdx] = useState<number | null>(null);

  // Maintenance & prune state
  const [maintBusy, setMaintBusy] = useState<string | null>(null);
  const [maintResult, setMaintResult] = useState<MaintenanceResponse["result"] | null>(null);
  const [pruneTarget, setPruneTarget] = useState<string>("runtime_telemetry");
  const [pruneDays, setPruneDays] = useState<number>(30);
  const [pruneResult, setPruneResult] = useState<PruneResponse["result"] | null>(null);
  const [pruneBusy, setPruneBusy] = useState(false);
  const [actionNotice, setActionNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    setForbidden(false);
    try {
      const res = await fetch("/api/database", { cache: "no-store" });
      if (res.status === 403) {
        setForbidden(true);
        setOverview(null);
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(body.error ?? `HTTP ${res.status}`);
        return;
      }
      const json = (await res.json()) as DatabaseOverviewResponse;
      setOverview(json);
    } catch {
      setError("Failed to connect to /api/database");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/database", { cache: "no-store" });
        if (cancelled) return;
        if (res.status === 403) {
          setForbidden(true);
          setOverview(null);
          return;
        }
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          if (!cancelled) setError(body.error ?? `HTTP ${res.status}`);
          return;
        }
        const json = (await res.json()) as DatabaseOverviewResponse;
        if (!cancelled) setOverview(json);
      } catch {
        if (!cancelled) setError("Failed to connect to /api/database");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!overview || !selectedTable) return;
    let cancelled = false;
    void (async () => {
      const params = new URLSearchParams({
        page: String(tablePage),
        pageSize: "15",
      });
      if (tableSearch.trim()) params.set("search", tableSearch.trim());
      try {
        const res = await fetch(
          `/api/database/tables/${encodeURIComponent(selectedTable)}?${params.toString()}`,
          { cache: "no-store" },
        );
        if (cancelled) return;
        if (res.ok) {
          setTableData((await res.json()) as TableBrowseResponse);
        }
      } finally {
        if (!cancelled) setTableLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [overview, selectedTable, tablePage, tableSearch]);

  async function runMaintenance(action: "integrity_check" | "optimize" | "vacuum") {
    setMaintBusy(action);
    setActionNotice(null);
    try {
      const res = await fetch("/api/database/maintenance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<MaintenanceResponse> & {
        error?: string;
      };
      if (!res.ok || !body.result) {
        setActionNotice({ tone: "error", text: body.error ?? `HTTP ${res.status}` });
        return;
      }
      setMaintResult(body.result);
      setActionNotice({
        tone: body.result.ok ? "ok" : "error",
        text: `${action}: ${body.result.details.join(" | ")} (${body.result.durationMs}ms)`,
      });
      await loadOverview();
    } finally {
      setMaintBusy(null);
    }
  }

  async function runPrune(dryRun: boolean, modeFilter: "all" | "demo" = "all", targetOverride?: string, daysOverride?: number) {
    setPruneBusy(true);
    setActionNotice(null);
    try {
      const res = await fetch("/api/database/prune", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          target: targetOverride ?? pruneTarget,
          olderThanDays: daysOverride ?? pruneDays,
          modeFilter,
          dryRun,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<PruneResponse> & {
        error?: string;
      };
      if (!res.ok || !body.result) {
        setActionNotice({ tone: "error", text: body.error ?? `HTTP ${res.status}` });
        return;
      }
      setPruneResult(body.result);
      if (body.result.dryRun) {
        setActionNotice({
          tone: "ok",
          text: `Dry run (${body.result.target}): ${body.result.matchedCount} rows matched before ${new Date(body.result.cutoffIso).toLocaleString(intlLocale)}.`,
        });
      } else {
        setActionNotice({
          tone: "ok",
          text: `Pruned ${body.result.deletedCount} rows from ${body.result.target}.`,
        });
        await loadOverview();
      }
    } finally {
      setPruneBusy(false);
    }
  }

  const groupedTables = useMemo(() => {
    if (!overview) return [];
    const groups: Array<"research" | "platform" | "governance" | "runtime"> = [
      "research",
      "platform",
      "governance",
      "runtime",
    ];
    return groups.map((g) => ({
      group: g,
      items: overview.tables.filter((tbl) => tbl.group === g),
    }));
  }, [overview]);

  const canManage = overview?.permissions.canManageDatabase ?? false;

  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-6xl px-6 py-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight text-ink">
              <Database className="h-5 w-5 shrink-0 text-accent" />
              <span>{t.database.title}</span>
            </h1>
            <p className="mt-1 text-sm text-ink-muted">{t.database.subtitle}</p>
          </div>
          <button
            type="button"
            onClick={() => void loadOverview()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-surface-hover disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>{t.database.refresh}</span>
          </button>
        </div>

        {forbidden ? (
          <div className="mt-6 flex items-center gap-2.5 rounded-lg border border-warn-text/30 bg-warn-soft px-4 py-3 text-sm text-warn-text">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>{t.database.forbidden}</span>
          </div>
        ) : null}

        {error ? (
          <div className="mt-6 rounded-lg border border-danger-border bg-danger-soft px-4 py-3 text-sm text-danger-text">
            {error}
          </div>
        ) : null}

        {actionNotice ? (
          <div
            className={`mt-4 rounded-md border px-4 py-2.5 text-xs ${
              actionNotice.tone === "ok"
                ? "border-accent-border bg-accent-soft text-accent"
                : "border-danger-border bg-danger-soft text-danger-text"
            }`}
          >
            {actionNotice.text}
          </div>
        ) : null}

        {overview ? (
          <>
            {/* Summary cards */}
            <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="min-w-0 rounded-lg border border-line bg-surface p-4">
                <div className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                  {t.database.cardConnection}
                </div>
                <div className="mt-1.5 truncate font-mono text-xs font-medium text-ink" title={overview.connection.location}>
                  {overview.connection.location}
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5 text-[11px] text-ink-muted">
                  <span className="rounded bg-surface-sidebar px-1.5 py-0.5 font-mono">
                    {overview.pragmas.journalMode}
                  </span>
                  <span className="rounded bg-surface-sidebar px-1.5 py-0.5">
                    {overview.pragmas.foreignKeys ? t.database.fkEnabled : t.database.fkDisabled}
                  </span>
                </div>
              </div>

              <div className="min-w-0 rounded-lg border border-line bg-surface p-4">
                <div className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                  {t.database.cardSize}
                </div>
                <div className="mt-1.5 text-lg font-semibold tabular-nums text-ink">
                  {formatBytes(overview.connection.fileBytes ?? overview.pragmas.estimatedBytes)}
                </div>
                <div className="mt-1 text-[11px] tabular-nums text-ink-muted">
                  Pages: {overview.pragmas.pageCount} × {overview.pragmas.pageSize} B · Free:{" "}
                  {formatBytes(overview.pragmas.freeBytes)}
                  {overview.connection.walBytes !== null ? ` · WAL: ${formatBytes(overview.connection.walBytes)}` : ""}
                </div>
              </div>

              <div className="min-w-0 rounded-lg border border-line bg-surface p-4">
                <div className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                  {t.database.cardTotals}
                </div>
                <div className="mt-1.5 text-lg font-semibold tabular-nums text-ink">
                  {overview.totals.totalRows.toLocaleString(intlLocale)}
                </div>
                <div className="mt-1 text-[11px] tabular-nums text-ink-muted">
                  {overview.totals.tableCount} tables · Role:{" "}
                  <span className="font-mono text-ink">{overview.permissions.role}</span>
                </div>
              </div>

              <div className="min-w-0 rounded-lg border border-line bg-surface p-4">
                <div className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                  {t.database.cardParity}
                </div>
                <div className="mt-1.5 flex items-center gap-1.5 text-sm font-semibold">
                  {overview.parity.status === "in_sync" ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-accent" />
                      <span className="text-accent">{t.database.parityInSync}</span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="h-4 w-4 text-warn-text" />
                      <span className="text-warn-text">{t.database.parityDrift}</span>
                    </>
                  )}
                </div>
                <div className="mt-1 text-[11px] tabular-nums text-ink-muted">
                  {overview.parity.actualTables}/{overview.parity.expectedTables} tables
                </div>
              </div>
            </div>

            {overview.totals.legacyDemoRuns > 0 ? (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warn-text/30 bg-warn-soft px-4 py-3 text-xs text-warn-text">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>
                    {t.database.legacyDemoBanner} ({overview.totals.legacyDemoRuns} rows)
                  </span>
                </div>
                {canManage ? (
                  <button
                    type="button"
                    disabled={pruneBusy}
                    onClick={() => void runPrune(false, "demo", "research_runs", 0)}
                    className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
                  >
                    {t.database.legacyDemoAction}
                  </button>
                ) : null}
              </div>
            ) : null}

            {/* Tabs */}
            <div className="mt-6 inline-flex rounded-md border border-line bg-surface p-0.5">
              <button
                type="button"
                onClick={() => setTab("tables")}
                className={`rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                  tab === "tables" ? "bg-surface-sidebar text-ink" : "text-ink-faint hover:text-ink"
                }`}
              >
                {t.database.tabOverview}
              </button>
              <button
                type="button"
                onClick={() => setTab("maintenance")}
                className={`rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                  tab === "maintenance" ? "bg-surface-sidebar text-ink" : "text-ink-faint hover:text-ink"
                }`}
              >
                {t.database.tabMaintenance}
              </button>
            </div>

            {tab === "tables" ? (
              <div className="mt-5 space-y-6">
                {/* 15 Tables inventory */}
                <div className="overflow-x-auto rounded-lg border border-line bg-surface">
                  <table className="w-full min-w-[700px] text-left text-xs">
                    <thead>
                      <tr className="border-b border-line text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                        <th className="px-4 py-2.5">{t.database.colTable}</th>
                        <th className="px-4 py-2.5">{t.database.colGroup}</th>
                        <th className="px-4 py-2.5 text-right">{t.database.colRows}</th>
                        <th className="px-4 py-2.5 text-right">{t.database.colColumns}</th>
                        <th className="px-4 py-2.5">{t.database.colRange}</th>
                        <th className="px-4 py-2.5">{t.database.colRetention}</th>
                        <th className="px-4 py-2.5 text-right">{t.common.actions}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line-subtle">
                      {groupedTables.flatMap((grp) =>
                        grp.items.map((tbl) => {
                          const isSelected = selectedTable === tbl.name;
                          return (
                            <tr
                              key={tbl.name}
                              className={isSelected ? "bg-accent-tint" : "hover:bg-surface-row-hover"}
                            >
                              <td className="px-4 py-2.5 font-mono font-medium text-ink">
                                {tbl.name}
                              </td>
                              <td className="px-4 py-2.5 capitalize text-ink-muted">{tbl.group}</td>
                              <td className="px-4 py-2.5 text-right font-mono tabular-nums text-ink">
                                {tbl.rowCount.toLocaleString(intlLocale)}
                              </td>
                              <td className="px-4 py-2.5 text-right font-mono tabular-nums text-ink-muted">
                                {tbl.columnCount}
                              </td>
                              <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums text-ink-muted">
                                {tbl.newestAt
                                  ? new Date(tbl.newestAt).toLocaleDateString(intlLocale)
                                  : "—"}
                              </td>
                              <td className="px-4 py-2.5">
                                {tbl.immutable ? (
                                  <span className="inline-flex items-center gap-1 rounded bg-surface-sidebar px-2 py-0.5 text-[11px] text-ink-muted">
                                    <Lock className="h-3 w-3" />
                                    {t.database.immutableTag}
                                  </span>
                                ) : tbl.prunable ? (
                                  <span className="rounded bg-accent-soft px-2 py-0.5 text-[11px] text-accent">
                                    {t.database.prunableTag}
                                  </span>
                                ) : (
                                  <span className="rounded bg-surface-sidebar px-2 py-0.5 text-[11px] text-ink-faint">
                                    {t.database.protectedTag}
                                  </span>
                                )}
                              </td>
                              <td className="px-4 py-2.5 text-right">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setTableLoading(true);
                                    setExpandedRowIdx(null);
                                    setSelectedTable(tbl.name);
                                    setTablePage(1);
                                  }}
                                  className="inline-flex items-center gap-1 rounded border border-line bg-surface px-2.5 py-1 text-[11px] font-medium text-ink hover:bg-surface-hover"
                                >
                                  <Eye className="h-3 w-3" />
                                  {t.database.inspectBtn}
                                </button>
                              </td>
                            </tr>
                          );
                        }),
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Redacted Table Inspector */}
                <div className="rounded-lg border border-line bg-surface p-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="text-sm font-semibold text-ink">
                        {t.database.inspectorTitle}:{" "}
                        <span className="font-mono text-accent">{selectedTable}</span>
                      </h2>
                      {tableData ? (
                        <p className="mt-0.5 text-xs tabular-nums text-ink-faint">
                          {tableData.total.toLocaleString(intlLocale)} rows · Page {tableData.page}/
                          {tableData.totalPages}
                        </p>
                      ) : null}
                    </div>
                    <div className="relative min-w-0 flex-1 sm:max-w-xs">
                      <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-ink-faint" />
                      <input
                        type="text"
                        value={tableSearch}
                        onChange={(e) => {
                          setTableLoading(true);
                          setExpandedRowIdx(null);
                          setTableSearch(e.target.value);
                          setTablePage(1);
                        }}
                        placeholder={t.database.searchPlaceholder}
                        className="w-full rounded-md border border-line bg-surface-subtle py-1.5 pl-8 pr-3 text-xs text-ink placeholder:text-ink-placeholder focus:border-accent focus:outline-none"
                      />
                    </div>
                  </div>

                  {tableLoading ? (
                    <div className="py-8 text-center text-xs text-ink-faint">{t.common.loading}</div>
                  ) : !tableData || tableData.rows.length === 0 ? (
                    <div className="py-8 text-center text-xs text-ink-faint">
                      {t.database.emptyRows}
                    </div>
                  ) : (
                    <>
                      <div className="mt-4 overflow-x-auto rounded border border-line-subtle">
                        <table className="w-full text-left text-[11px]">
                          <thead>
                            <tr className="border-b border-line bg-surface-subtle font-mono text-ink-faint">
                              {tableData.columns.slice(0, 6).map((col) => (
                                <th key={col} className="px-3 py-2 font-medium">
                                  {col}
                                </th>
                              ))}
                              <th className="px-3 py-2 text-right font-sans">JSON</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-line-subtle">
                            {tableData.rows.map((row, idx) => (
                              <tr key={idx} className="hover:bg-surface-row-hover">
                                {tableData.columns.slice(0, 6).map((col) => (
                                  <td
                                    key={col}
                                    className="max-w-[220px] truncate px-3 py-2 font-mono text-ink-body"
                                    title={String(row[col] ?? "")}
                                  >
                                    {formatShortCell(row[col])}
                                  </td>
                                ))}
                                <td className="px-3 py-2 text-right">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedRowIdx(expandedRowIdx === idx ? null : idx)
                                    }
                                    className="rounded border border-line px-2 py-0.5 text-[10px] text-ink-muted hover:bg-surface-hover"
                                  >
                                    {expandedRowIdx === idx ? "Hide" : "View"}
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      {expandedRowIdx !== null && tableData.rows[expandedRowIdx] ? (
                        <pre className="mt-3 max-h-72 overflow-auto rounded-md border border-line bg-surface-sidebar p-3 font-mono text-[11px] text-ink-body">
                          {JSON.stringify(tableData.rows[expandedRowIdx], null, 2)}
                        </pre>
                      ) : null}

                      <div className="mt-3 flex items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={tableData.page <= 1}
                          onClick={() => {
                            setTableLoading(true);
                            setExpandedRowIdx(null);
                            setTablePage((p) => Math.max(1, p - 1));
                          }}
                          className="rounded border border-line px-2.5 py-1 text-xs text-ink disabled:opacity-40"
                        >
                          {t.database.prevPage}
                        </button>
                        <span className="font-mono text-xs tabular-nums text-ink-muted">
                          {tableData.page} / {tableData.totalPages}
                        </span>
                        <button
                          type="button"
                          disabled={tableData.page >= tableData.totalPages}
                          onClick={() => {
                            setTableLoading(true);
                            setExpandedRowIdx(null);
                            setTablePage((p) => p + 1);
                          }}
                          className="rounded border border-line px-2.5 py-1 text-xs text-ink disabled:opacity-40"
                        >
                          {t.database.nextPage}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div className="mt-5 grid gap-5 lg:grid-cols-2">
                {/* Maintenance Card */}
                <div className="min-w-0 rounded-lg border border-line bg-surface p-5">
                  <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
                    <Wrench className="h-4 w-4 text-accent" />
                    <span>{t.database.maintenanceTitle}</span>
                  </h2>
                  <p className="mt-1 text-xs text-ink-muted">{t.database.maintenanceHint}</p>

                  <div className="mt-4 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={maintBusy !== null}
                      onClick={() => void runMaintenance("integrity_check")}
                      className="rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover disabled:opacity-50"
                    >
                      {t.database.runIntegrity}
                    </button>
                    <button
                      type="button"
                      disabled={maintBusy !== null}
                      onClick={() => void runMaintenance("optimize")}
                      className="rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover disabled:opacity-50"
                    >
                      {t.database.runOptimize}
                    </button>
                    <button
                      type="button"
                      disabled={!canManage || maintBusy !== null}
                      onClick={() => void runMaintenance("vacuum")}
                      className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-40"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      {t.database.runVacuum}
                    </button>
                  </div>

                  {maintResult ? (
                    <div className="mt-4 rounded-md border border-line bg-surface-subtle p-3 text-xs">
                      <div className="flex items-center justify-between font-medium text-ink">
                        <span className="font-mono">{maintResult.action}</span>
                        <span className="tabular-nums text-ink-muted">
                          {maintResult.durationMs} ms · Reclaimed:{" "}
                          {formatBytes(maintResult.reclaimedBytes)}
                        </span>
                      </div>
                      <div className="mt-1.5 font-mono text-[11px] text-ink-muted">
                        {maintResult.details.join(" | ")}
                      </div>
                    </div>
                  ) : null}

                  {/* Export */}
                  <div className="mt-6 border-t border-line pt-5">
                    <h3 className="text-sm font-semibold text-ink">{t.database.exportTitle}</h3>
                    <p className="mt-1 text-xs text-ink-muted">{t.database.exportHint}</p>
                    <a
                      href={canManage ? "/api/database/export" : undefined}
                      aria-disabled={!canManage}
                      onClick={(e) => {
                        if (!canManage) e.preventDefault();
                      }}
                      className={`mt-3 inline-flex items-center gap-1.5 rounded-md border border-line px-3 py-1.5 text-xs font-medium ${
                        canManage
                          ? "bg-surface text-ink hover:bg-surface-hover"
                          : "cursor-not-allowed bg-surface-subtle text-ink-faint opacity-50"
                      }`}
                    >
                      <Download className="h-3.5 w-3.5" />
                      {t.database.exportButton}
                    </a>
                  </div>
                </div>

                {/* Retention Prune Card */}
                <div className="min-w-0 rounded-lg border border-line bg-surface p-5">
                  <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
                    <Trash2 className="h-4 w-4 text-danger-text" />
                    <span>{t.database.pruneTitle}</span>
                  </h2>
                  <p className="mt-1 text-xs text-ink-muted">{t.database.pruneHint}</p>

                  <div className="mt-4 grid gap-3 sm:grid-cols-2">
                    <label className="block text-xs">
                      <span className="font-medium text-ink-secondary">{t.database.pruneTarget}</span>
                      <select
                        value={pruneTarget}
                        onChange={(e) => {
                          setPruneTarget(e.target.value);
                          setPruneResult(null);
                        }}
                        className="mt-1 w-full rounded-md border border-line bg-surface px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                      >
                        {PRUNABLE_OPTIONS.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="block text-xs">
                      <span className="font-medium text-ink-secondary">{t.database.pruneDays}</span>
                      <input
                        type="number"
                        min={7}
                        max={3650}
                        value={pruneDays}
                        onChange={(e) => {
                          setPruneDays(Math.max(7, Number(e.target.value) || 7));
                          setPruneResult(null);
                        }}
                        className="mt-1 w-full rounded-md border border-line bg-surface px-2.5 py-1.5 font-mono text-xs tabular-nums text-ink focus:border-accent focus:outline-none"
                      />
                    </label>
                  </div>

                  <div className="mt-4 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={!canManage || pruneBusy}
                      onClick={() => void runPrune(true, "all")}
                      className="rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover disabled:opacity-40"
                    >
                      {t.database.prunePreview}
                    </button>
                    <button
                      type="button"
                      disabled={
                        !canManage ||
                        pruneBusy ||
                        !pruneResult ||
                        !pruneResult.dryRun ||
                        pruneResult.target !== pruneTarget ||
                        pruneResult.matchedCount === 0
                      }
                      onClick={() => void runPrune(false, "all")}
                      className="rounded-md border border-danger-border bg-danger-soft px-3 py-1.5 text-xs font-medium text-danger-text hover:opacity-90 disabled:opacity-40"
                    >
                      {t.database.pruneExecute}
                    </button>
                  </div>

                  {pruneResult ? (
                    <div className="mt-4 rounded-md border border-line bg-surface-subtle p-3 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-medium text-ink">{pruneResult.target}</span>
                        <span className="rounded bg-surface-sidebar px-2 py-0.5 text-[11px] text-ink-muted">
                          {pruneResult.dryRun ? "DRY RUN" : "EXECUTED"}
                        </span>
                      </div>
                      <div className="mt-1.5 tabular-nums text-ink-muted">
                        Matched: <strong className="text-ink">{pruneResult.matchedCount}</strong> ·
                        Deleted: <strong className="text-ink">{pruneResult.deletedCount}</strong> ·
                        Cutoff: {new Date(pruneResult.cutoffIso).toLocaleString(intlLocale)}
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            )}
          </>
        ) : null}
      </div>
    </WorkspaceShell>
  );
}
