import { NextRequest, NextResponse, connection } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";
import { layoutConfigSchema } from "@/layout/config";
import { countThemeTokenOverrides } from "@/theme/tokens";
import {
  LayoutVersionConflictError,
  loadLayoutConfig,
  resetLayoutConfig,
  saveLayoutConfig,
} from "@/layout/store";

const putBodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save"),
    config: layoutConfigSchema,
    expectedVersion: z.number().int().min(1).optional(),
  }),
  z.object({
    action: z.literal("reset"),
    expectedVersion: z.number().int().min(1).optional(),
  }),
]);

export async function GET() {
  await connection();
  return NextResponse.json(loadLayoutConfig());
}

export async function PUT(request: NextRequest) {
  const auth = await requireAuthorization(request, {
    allowedRoles: ["infra", "admin"],
    deniedAction: "layout.update_denied",
    targetType: "layout_config",
    targetId: "global",
    message: "Forbidden: only infra or admin roles can update system layout.",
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
      { error: parsed.error.issues[0]?.message ?? "Invalid layout payload" },
      { status: 400 },
    );
  }

  try {
    if (parsed.data.action === "reset") {
      const saved = resetLayoutConfig(parsed.data.expectedVersion);
      await appendAuditLog({
        actorRole: auth.role,
        action: "layout.reset",
        targetType: "layout_config",
        targetId: "global",
        detail: { version: saved.version },
      });
      return NextResponse.json(saved);
    }

    const saved = saveLayoutConfig(
      parsed.data.config,
      parsed.data.expectedVersion,
    );
    await appendAuditLog({
      actorRole: auth.role,
      action: "layout.updated",
      targetType: "layout_config",
      targetId: "global",
      detail: {
        version: saved.version,
        shellMode: saved.config.shellMode,
        sidebarWidth: saved.config.sidebarWidth,
        navDensity: saved.config.navDensity,
        visibleCount: saved.config.navItems.filter((item) => item.visible).length,
        styleId: saved.config.styleId,
        themeTokenOverrideCount: countThemeTokenOverrides(saved.config.themeTokens),
      },
    });
    return NextResponse.json(saved);
  } catch (err) {
    if (err instanceof LayoutVersionConflictError) {
      return NextResponse.json(
        { error: err.message, currentVersion: err.currentVersion },
        { status: 409 },
      );
    }
    return NextResponse.json(
      { error: "Failed to save layout configuration." },
      { status: 500 },
    );
  }
}
