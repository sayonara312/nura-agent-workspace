"use client";

import { useRef, type ChangeEvent } from "react";
import { Download, Loader2, Plus, RefreshCw, Upload } from "lucide-react";
import { useI18n } from "@/i18n/context";

interface ConnectionsHeaderProps {
  probing: boolean;
  onImportFile: (event: ChangeEvent<HTMLInputElement>) => void;
  onExport: () => void;
  onProbe: () => void;
  onCreate: () => void;
}

export function ConnectionsHeader({
  probing,
  onImportFile,
  onExport,
  onProbe,
  onCreate,
}: ConnectionsHeaderProps) {
  const { t } = useI18n();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight text-ink">
          {t.connections.title}
        </h1>
        <p className="mt-0.5 text-xs text-ink-faint">
          Quản lý MCP Gateway thật, policy từng tool và Tool Playground.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileInputRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={onImportFile}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-sidebar"
        >
          <Upload className="h-3.5 w-3.5 text-ink-subtle" />
          Import
        </button>
        <button
          type="button"
          onClick={onExport}
          className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-sidebar"
        >
          <Download className="h-3.5 w-3.5 text-ink-subtle" />
          Export
        </button>
        <button
          type="button"
          onClick={onProbe}
          disabled={probing}
          className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-sidebar disabled:opacity-50"
        >
          {probing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5 text-ink-subtle" />
          )}
          {t.connections.probe}
        </button>
        <button
          type="button"
          onClick={onCreate}
          className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90"
        >
          <Plus className="h-3.5 w-3.5" />
          Thêm kết nối
        </button>
      </div>
    </div>
  );
}
