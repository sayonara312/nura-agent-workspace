import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";
import { resolveExecutionChain } from "@/mastra/models/config";
import { RoutingExhaustedError } from "@/mastra/models/runner";
import {
  buildMessageCatalog,
  findLocaleMeta,
  localeCodeSchema,
} from "@/i18n/overrides";
import { loadI18nOverrides } from "@/i18n/store";
import {
  TRANSLATE_MAX_KEYS,
  selectEntriesToTranslate,
  translateEntries,
} from "@/i18n/translate";

const translateRequestSchema = z.object({
  targetLocale: localeCodeSchema,
  sourceLocale: z.enum(["vi", "en", "both"]).default("both"),
  mode: z.enum(["missing", "keys"]).default("missing"),
  keys: z.array(z.string().min(1).max(120)).min(1).max(TRANSLATE_MAX_KEYS).optional(),
  namespace: z.string().min(1).max(60).optional(),
  overwriteCustomized: z.boolean().default(false),
});

export async function POST(request: NextRequest) {
  const auth = await requireAuthorization(request, {
    allowedRoles: ["infra", "admin"],
    deniedAction: "i18n.translate_denied",
    targetType: "i18n_overrides",
    targetId: "global",
    message:
      "Forbidden: only infra or admin roles can request AI translations.",
  });
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = translateRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid translate request" },
      { status: 400 },
    );
  }

  const { targetLocale, sourceLocale, mode, keys, namespace, overwriteCustomized } =
    parsed.data;

  if (mode === "keys" && (!keys || keys.length === 0)) {
    return NextResponse.json(
      { error: "At least one key is required when mode is 'keys'." },
      { status: 400 },
    );
  }

  const file = loadI18nOverrides();
  const localeMeta = findLocaleMeta(targetLocale, file.customLocales);
  if (!localeMeta) {
    return NextResponse.json(
      { error: `Unknown locale code: "${targetLocale}". Add it first.` },
      { status: 404 },
    );
  }

  const chain = resolveExecutionChain("synthesizer", undefined, {
    startTier: "fast",
    escalate: true,
  });
  if (chain.candidates.length === 0) {
    await appendAuditLog({
      actorRole: auth.role,
      action: "i18n.translate_unavailable",
      targetType: "i18n_overrides",
      targetId: targetLocale,
      detail: {
        reason: "no_provider_configured",
        skippedCount: chain.skipped.length,
      },
    });
    return NextResponse.json(
      {
        error:
          "No AI provider is configured for translation. Configure an API key in Models first.",
        code: "no_provider_configured",
      },
      { status: 503 },
    );
  }

  const catalog = buildMessageCatalog();
  const { selected, skippedCustomizedCount } = selectEntriesToTranslate({
    entries: catalog,
    targetLocale: localeMeta,
    overrides: file.overrides,
    mode,
    keys,
    namespace,
    overwriteCustomized,
  });

  if (selected.length === 0) {
    return NextResponse.json({
      targetLocale: localeMeta.code,
      model: null,
      durationMs: 0,
      requestedCount: 0,
      skippedCustomizedCount,
      suggestions: {},
      failedKeys: [],
      batchErrors: [],
      version: file.version,
    });
  }

  try {
    const result = await translateEntries({
      targetLocale: localeMeta,
      sourceLocale,
      entries: selected,
      skippedCustomizedCount,
    });

    await appendAuditLog({
      actorRole: auth.role,
      action: "i18n.ai_translate_suggested",
      targetType: "i18n_overrides",
      targetId: targetLocale,
      detail: {
        mode,
        sourceLocale,
        requestedCount: result.requestedCount,
        suggestedCount: Object.keys(result.suggestions).length,
        retriedCount: result.retriedCount,
        failedCount: result.failedKeys.length,
        skippedCustomizedCount: result.skippedCustomizedCount,
        durationMs: result.durationMs,
        model: result.model,
      },
    });

    return NextResponse.json({
      ...result,
      version: file.version,
    });
  } catch (err) {
    if (err instanceof RoutingExhaustedError) {
      await appendAuditLog({
        actorRole: auth.role,
        action: "i18n.translate_exhausted",
        targetType: "i18n_overrides",
        targetId: targetLocale,
        detail: {
          mode,
          sourceLocale,
          requestedCount: selected.length,
        },
      });
      return NextResponse.json(
        {
          error:
            "All configured AI providers failed or are currently unavailable.",
          code: "provider_exhausted",
        },
        { status: 503 },
      );
    }
    console.error(
      "[i18n/translate] Unexpected error:",
      err instanceof Error ? err.message : String(err),
    );
    return NextResponse.json(
      { error: "Failed to generate AI translations. Please try again." },
      { status: 500 },
    );
  }
}
