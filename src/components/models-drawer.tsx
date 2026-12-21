"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Cpu, Loader2, Save, X } from "lucide-react";

type ProviderStatus = {
  id: string;
  label: string;
  envVar: string;
  configured: boolean;
  local?: boolean;
  suggestedModels: string[];
};

type RoleRouting = {
  primary: string;
  fallback?: string;
};

type ModelRoutingConfig = {
  orchestrator: RoleRouting;
  researcher: RoleRouting;
  critic: RoleRouting;
  synthesizer: RoleRouting;
};

const ROLE_LABELS: Array<{ key: keyof ModelRoutingConfig; title: string; hint: string }> = [
  { key: "orchestrator", title: "Orchestrator", hint: "Ưu tiên reasoning mạnh" },
  { key: "researcher", title: "Sub-Researcher", hint: "Ưu tiên nhanh & rẻ (gọi song song)" },
  { key: "critic", title: "Critic Gate", hint: "Structured output & kiểm chứng" },
  { key: "synthesizer", title: "Synthesizer", hint: "Viết báo cáo dài & trích dẫn" },
];

export function ModelsDrawer({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [source, setSource] = useState<"file" | "env">("env");
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [routing, setRouting] = useState<ModelRoutingConfig | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const loadModels = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/models", { cache: "no-store" });
      if (!res.ok) throw new Error(`Failed to load models (${res.status})`);
      const data = (await res.json()) as {
        source: "file" | "env";
        providers: ProviderStatus[];
        routing: ModelRoutingConfig;
      };
      setSource(data.source);
      setProviders(data.providers);
      setRouting(data.routing);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể tải cấu hình model.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      setSavedNotice(false);
      loadModels();
    }
  }, [open, loadModels]);

  async function handleSave() {
    if (!routing) return;
    setSaving(true);
    setError(null);
    setSavedNotice(false);
    try {
      const res = await fetch("/api/models", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(routing),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? "Lưu thất bại.");
      }
      const data = (await res.json()) as {
        source: "file" | "env";
        routing: ModelRoutingConfig;
      };
      setSource(data.source);
      setRouting(data.routing);
      setSavedNotice(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể lưu cấu hình.");
    } finally {
      setSaving(false);
    }
  }

  function updateRole(
    role: keyof ModelRoutingConfig,
    field: "primary" | "fallback",
    value: string,
  ) {
    setRouting((prev) =>
      prev
        ? {
            ...prev,
            [role]: { ...prev[role], [field]: value },
          }
        : prev,
    );
    setSavedNotice(false);
  }

  if (!open) return null;

  const suggestions = providers.flatMap((p) => p.suggestedModels);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-[#14171a]/25 backdrop-blur-[1px]">
      <div className="flex h-full w-full max-w-lg flex-col border-l border-[#dededa] bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-[#ecece8] px-5 py-4">
          <div>
            <div className="flex items-center gap-2">
              <Cpu className="h-4 w-4 text-[#0f5c53]" />
              <h2 className="text-sm font-semibold text-[#14171a]">
                Providers & Model Routing
              </h2>
            </div>
            <p className="mt-0.5 text-[11px] text-[#666d74]">
              Nguồn: <span className="font-mono text-[#14171a]">{source === "file" ? "models.config.json" : ".env defaults"}</span> (đổi nóng, không cần rebuild)
            </p>
          </div>
          <button
            id="close-models-btn"
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#5c636a] hover:bg-[#f0f0ec] hover:text-[#14171a]"
            aria-label="Đóng Models"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {error && (
            <div className="rounded-lg border border-[#e7c4c4] bg-[#fdf4f4] p-3 text-xs text-[#8a2b2b]">
              {error}
            </div>
          )}
          {savedNotice && (
            <div className="flex items-center gap-1.5 rounded-lg border border-[#cde7e1] bg-[#edf6f4] p-3 text-xs text-[#0f5c53]">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Đã lưu vào models.config.json — áp dụng ngay cho lần chạy kế tiếp.
            </div>
          )}

          {loading || !routing ? (
            <div className="flex items-center justify-center py-12 text-xs text-[#666d74]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#0f5c53]" />
              Đang tải…
            </div>
          ) : (
            <>
              <div>
                <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#666d74]">
                  Trạng thái Providers (chỉ kiểm tra env, không lộ key)
                </h3>
                <div className="grid grid-cols-2 gap-2">
                  {providers.map((p) => (
                    <div
                      key={p.id}
                      className={`rounded-lg border p-2.5 ${
                        p.configured
                          ? "border-[#0f5c53]/35 bg-[#f4faf8]"
                          : "border-[#ecece8] bg-[#fafaf8]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate text-xs font-medium text-[#14171a]">
                          {p.label}
                        </span>
                        <span
                          className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase ${
                            p.configured
                              ? "bg-[#e6f2ef] text-[#0f5c53]"
                              : "bg-[#eaeae6] text-[#666d74]"
                          }`}
                        >
                          {p.configured ? "READY" : "MISSING"}
                        </span>
                      </div>
                      <p className="mt-1 truncate font-mono text-[10px] text-[#6f767e]">
                        {p.envVar}
                      </p>
                    </div>
                  ))}
                </div>
              </div>

              <datalist id="nura-model-suggestions">
                {suggestions.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>

              <div className="space-y-3">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#666d74]">
                  Định tuyến Model theo vai trò
                </h3>
                {ROLE_LABELS.map((item) => (
                  <div
                    key={item.key}
                    className="rounded-xl border border-[#ecece8] bg-[#fafaf8] p-3.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#14171a]">
                        {item.title}
                      </span>
                      <span className="text-[11px] text-[#6f767e]">
                        {item.hint}
                      </span>
                    </div>
                    <div className="mt-2 space-y-2">
                      <div>
                        <label className="mb-1 block font-mono text-[10px] text-[#5c636a]">
                          primary
                        </label>
                        <input
                          list="nura-model-suggestions"
                          value={routing[item.key].primary}
                          onChange={(e) =>
                            updateRole(item.key, "primary", e.target.value)
                          }
                          className="w-full rounded-md border border-[#dededa] bg-white px-2.5 py-1.5 font-mono text-xs text-[#14171a] focus:border-[#0f5c53]/50 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block font-mono text-[10px] text-[#5c636a]">
                          fallback (tùy chọn)
                        </label>
                        <input
                          list="nura-model-suggestions"
                          value={routing[item.key].fallback ?? ""}
                          onChange={(e) =>
                            updateRole(item.key, "fallback", e.target.value)
                          }
                          placeholder="provider/model"
                          className="w-full rounded-md border border-[#dededa] bg-white px-2.5 py-1.5 font-mono text-xs text-[#14171a] focus:border-[#0f5c53]/50 focus:outline-none"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-end border-t border-[#ecece8] bg-[#fafaf8] px-5 py-3">
          <button
            id="save-models-btn"
            type="button"
            disabled={saving || loading || !routing}
            onClick={handleSave}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f5c53] px-4 py-2 text-xs font-medium text-white hover:bg-[#0c4a43] disabled:opacity-50"
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            Lưu cấu hình
          </button>
        </div>
      </div>
    </div>
  );
}
