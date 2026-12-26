"use client";

import { Activity, DollarSign } from "lucide-react";
import type { PricingEntry, TelemetryEvent } from "./types";

export function PricingTab({ pricing }: { pricing: PricingEntry[] }) {
  return (
    <div className="mt-5 rounded-lg border border-line bg-surface-subtle p-5">
      <div className="flex items-center gap-2">
        <DollarSign className="h-3.5 w-3.5 text-accent" />
        <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-faint">
          Model Pricing Catalog (USD / 1M Tokens)
        </h2>
      </div>
      {pricing.length === 0 ? (
        <p className="mt-3 text-xs text-ink-faint">No pricing entries loaded.</p>
      ) : (
        <div className="mt-3 overflow-x-auto rounded-md border border-line bg-surface">
          <table className="w-full text-left font-mono text-[11px] tabular-nums">
            <thead>
              <tr className="border-b border-line text-[10px] uppercase tracking-wider text-ink-faint">
                <th className="px-4 py-2.5">Model Prefix</th>
                <th className="px-4 py-2.5 text-right">Input / 1M</th>
                <th className="px-4 py-2.5 text-right">Output / 1M</th>
                <th className="px-4 py-2.5 text-right">Cached Input</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle">
              {pricing.map((entry) => (
                <tr key={entry.prefix} className="hover:bg-surface-subtle">
                  <td className="px-4 py-2 text-ink">{entry.prefix}</td>
                  <td className="px-4 py-2 text-right text-ink-muted">
                    ${entry.inputPer1M.toFixed(2)}
                  </td>
                  <td className="px-4 py-2 text-right text-ink-muted">
                    ${entry.outputPer1M.toFixed(2)}
                  </td>
                  <td className="px-4 py-2 text-right text-ink-faint">
                    {entry.cachedInputPer1M !== null
                      ? `$${entry.cachedInputPer1M.toFixed(2)}`
                      : "—"}
                  </td>
                  <td className="px-4 py-2">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] ${
                        entry.status === "free_local"
                          ? "bg-accent-soft text-accent"
                          : "bg-surface-sidebar text-ink-muted"
                      }`}
                    >
                      {entry.status}
                    </span>
                  </td>
                  <td className="px-4 py-2 text-ink-faint">{entry.updatedAt}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function TelemetryTab({
  telemetry,
  title,
  emptyText,
}: {
  telemetry: TelemetryEvent[];
  title: string;
  emptyText: string;
}) {
  return (
    <div className="mt-5 rounded-lg border border-line bg-surface-subtle p-5">
      <div className="flex items-center gap-2">
        <Activity className="h-3.5 w-3.5 text-accent" />
        <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-faint">
          {title}
        </h2>
      </div>
      {telemetry.length === 0 ? (
        <p className="mt-3 text-xs text-ink-faint">{emptyText}</p>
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
                  <td className="px-3 py-2 text-right text-ink-muted">{ev.attempts}</td>
                  <td className="px-3 py-2 text-right text-ink-muted">
                    {ev.fallbacksUsed}
                  </td>
                  <td className="px-3 py-2 text-right text-ink-muted">
                    {ev.latencyMs}ms
                  </td>
                  <td className="px-3 py-2">
                    <span
                      className={
                        ev.outcome === "ok" ? "text-[#10b981]" : "text-danger-text"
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
  );
}
