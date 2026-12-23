import { NextRequest, NextResponse, connection } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";
import { DEFAULT_LOCALE } from "@/i18n/messages";
import {
  buildMessageCatalog,
  computeLocaleStats,
  getAllLocaleMetas,
  getCatalogNamespaces,
  localeCodeSchema,
  localeOverrideMapSchema,
  overrideValueSchema,
} from "@/i18n/overrides";
import {
  addCustomLocale,
  bulkImportI18nLocale,
  I18nValidationError,
  I18nVersionConflictError,
  loadI18nOverrides,
  removeCustomLocale,
  resetI18nOverrides,
  updateCustomLocale,
  updateI18nKey,
} from "@/i18n/store";

const putBodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("add_locale"),
    code: localeCodeSchema,
    label: z.string().trim().min(1).max(6),
    nativeName: z.string().trim().min(1).max(40),
    intlLocale: z.string().trim().min(2).max(20),
    fallbackLocale: z.enum(["vi", "en"]).default("en"),
    expectedVersion: z.number().int().min(1).optional(),
  }),
  z.object({
    action: z.literal("update_locale"),
    code: localeCodeSchema,
    label: z.string().trim().min(1).max(6).optional(),
    nativeName: z.string().trim().min(1).max(40).optional(),
    intlLocale: z.string().trim().min(2).max(20).optional(),
    fallbackLocale: z.enum(["vi", "en"]).optional(),
    enabled: z.boolean().optional(),
    expectedVersion: z.number().int().min(1).optional(),
  }),
  z.object({
    action: z.literal("delete_locale"),
    code: localeCodeSchema,
    expectedVersion: z.number().int().min(1).optional(),
  }),
  z.object({
    action: z.literal("update_key"),
    locale: localeCodeSchema,
    key: z.string().min(1).max(120),
    value: overrideValueSchema.nullable(),
    expectedVersion: z.number().int().min(1).optional(),
  }),
  z.object({
    action: z.literal("bulk_import"),
    locale: localeCodeSchema,
    entries: localeOverrideMapSchema,
    replaceExisting: z.boolean().optional(),
    expectedVersion: z.number().int().min(1).optional(),
  }),
  z.object({
    action: z.literal("reset_locale"),
    locale: localeCodeSchema,
    expectedVersion: z.number().int().min(1).optional(),
  }),
  z.object({
    action: z.literal("reset_all"),
    expectedVersion: z.number().int().min(1).optional(),
  }),
]);

function buildPayload() {
  const file = loadI18nOverrides();
  const entries = buildMessageCatalog();
  const locales = getAllLocaleMetas(file.customLocales);
  return {
    version: file.version,
    updatedAt: file.updatedAt,
    defaultLocale: DEFAULT_LOCALE,
    locales,
    customLocales: file.customLocales,
    namespaces: getCatalogNamespaces(entries),
    entries,
    overrides: file.overrides,
    stats: computeLocaleStats(entries, file.overrides, file.customLocales),
  };
}

export async function GET() {
  await connection();
  return NextResponse.json(buildPayload());
}

export async function PUT(request: NextRequest) {
  const auth = await requireAuthorization(request, {
    allowedRoles: ["infra", "admin"],
    deniedAction: "i18n.update_denied",
    targetType: "i18n_overrides",
    targetId: "global",
    message:
      "Forbidden: only infra or admin roles can update system translations.",
  });
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = putBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid i18n payload" },
      { status: 400 },
    );
  }

  try {
    const payload = parsed.data;

    if (payload.action === "add_locale") {
      addCustomLocale({
        code: payload.code,
        label: payload.label,
        nativeName: payload.nativeName,
        intlLocale: payload.intlLocale,
        fallbackLocale: payload.fallbackLocale,
        expectedVersion: payload.expectedVersion,
      });
      await appendAuditLog({
        actorRole: auth.role,
        action: "i18n.locale_added",
        targetType: "i18n_overrides",
        targetId: payload.code,
        detail: {
          code: payload.code,
          nativeName: payload.nativeName,
          fallbackLocale: payload.fallbackLocale,
        },
      });
      return NextResponse.json(buildPayload(), { status: 201 });
    }

    if (payload.action === "update_locale") {
      updateCustomLocale({
        code: payload.code,
        label: payload.label,
        nativeName: payload.nativeName,
        intlLocale: payload.intlLocale,
        fallbackLocale: payload.fallbackLocale,
        enabled: payload.enabled,
        expectedVersion: payload.expectedVersion,
      });
      await appendAuditLog({
        actorRole: auth.role,
        action: "i18n.locale_updated",
        targetType: "i18n_overrides",
        targetId: payload.code,
        detail: { code: payload.code, enabled: payload.enabled },
      });
      return NextResponse.json(buildPayload());
    }

    if (payload.action === "delete_locale") {
      removeCustomLocale({
        code: payload.code,
        expectedVersion: payload.expectedVersion,
      });
      await appendAuditLog({
        actorRole: auth.role,
        action: "i18n.locale_deleted",
        targetType: "i18n_overrides",
        targetId: payload.code,
        detail: { code: payload.code },
      });
      return NextResponse.json(buildPayload());
    }

    if (payload.action === "update_key") {
      updateI18nKey({
        locale: payload.locale,
        key: payload.key,
        value: payload.value,
        expectedVersion: payload.expectedVersion,
      });
      await appendAuditLog({
        actorRole: auth.role,
        action: payload.value === null ? "i18n.key_reset" : "i18n.key_updated",
        targetType: "i18n_overrides",
        targetId: `${payload.locale}:${payload.key}`,
        detail: { locale: payload.locale, key: payload.key },
      });
      return NextResponse.json(buildPayload());
    }

    if (payload.action === "bulk_import") {
      const result = bulkImportI18nLocale({
        locale: payload.locale,
        entries: payload.entries,
        replaceExisting: payload.replaceExisting,
        expectedVersion: payload.expectedVersion,
      });
      await appendAuditLog({
        actorRole: auth.role,
        action: "i18n.bulk_imported",
        targetType: "i18n_overrides",
        targetId: payload.locale,
        detail: {
          locale: payload.locale,
          importedCount: result.importedCount,
          skippedCount: result.skippedKeys.length,
          replaceExisting: Boolean(payload.replaceExisting),
        },
      });
      return NextResponse.json({
        ...buildPayload(),
        importedCount: result.importedCount,
        skippedKeys: result.skippedKeys,
      });
    }

    if (payload.action === "reset_locale") {
      resetI18nOverrides({
        scope: "locale",
        locale: payload.locale,
        expectedVersion: payload.expectedVersion,
      });
      await appendAuditLog({
        actorRole: auth.role,
        action: "i18n.locale_reset",
        targetType: "i18n_overrides",
        targetId: payload.locale,
        detail: { locale: payload.locale },
      });
      return NextResponse.json(buildPayload());
    }

    resetI18nOverrides({
      scope: "all",
      expectedVersion: payload.expectedVersion,
    });
    await appendAuditLog({
      actorRole: auth.role,
      action: "i18n.all_reset",
      targetType: "i18n_overrides",
      targetId: "global",
      detail: {},
    });
    return NextResponse.json(buildPayload());
  } catch (err) {
    if (err instanceof I18nVersionConflictError) {
      return NextResponse.json(
        { error: err.message, currentVersion: err.currentVersion },
        { status: 409 },
      );
    }
    if (err instanceof I18nValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json(
      { error: "Failed to save translation changes." },
      { status: 500 },
    );
  }
}
