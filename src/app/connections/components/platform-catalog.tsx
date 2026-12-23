"use client";

import { Plus } from "lucide-react";
import type { McpPlatformTemplate } from "../types";
import { PlatformLogo } from "./platform-logo";

interface PlatformCatalogProps {
  catalog: McpPlatformTemplate[];
  onPick: (template: McpPlatformTemplate) => void;
}

export function PlatformCatalog({ catalog, onPick }: PlatformCatalogProps) {
  return (
    <section className="mt-10">
      <div className="mb-3">
        <h2 className="text-sm font-semibold text-ink">
          Thư viện nền tảng phổ biến
        </h2>
        <p className="mt-0.5 text-xs text-ink-faint">
          Chọn template mẫu để điền sẵn cấu hình. Các mẫu này chỉ tạo kết nối thật sau khi bạn lưu.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {catalog.map((tpl) => (
          <button
            key={tpl.templateId}
            type="button"
            onClick={() => onPick(tpl)}
            className="flex min-w-0 flex-col items-start rounded-lg border border-line bg-surface p-4 text-left transition-colors hover:border-accent/60 hover:bg-surface-subtle"
          >
            <div className="flex w-full items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2.5">
                <PlatformLogo platform={tpl.platform} size="md" />
                <span className="truncate text-sm font-medium text-ink">
                  {tpl.label}
                </span>
              </div>
              <span className="shrink-0 rounded border border-line bg-surface-subtle px-1.5 py-0.5 font-mono text-[10px] uppercase text-ink-subtle">
                {tpl.transport}
              </span>
            </div>
            <p className="mt-1.5 line-clamp-2 text-xs text-ink-faint">
              {tpl.shortDesc}
            </p>
            <span className="mt-3 inline-flex items-center gap-1 text-[11px] font-medium text-accent">
              <Plus className="h-3 w-3" />
              Thiết lập ngay
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
