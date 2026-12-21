import { NextRequest, NextResponse, connection } from "next/server";
import {
  listProviderStatuses,
  loadModelRoutingConfig,
  modelRoutingSchema,
  saveModelRoutingConfig,
} from "@/mastra/models/config";

export async function GET() {
  await connection();
  const { source, routing } = loadModelRoutingConfig();
  return NextResponse.json({
    source,
    providers: listProviderStatuses(),
    routing,
  });
}

export async function PATCH(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = modelRoutingSchema.partial().safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid model routing config" },
      { status: 400 },
    );
  }

  const routing = saveModelRoutingConfig(parsed.data);
  return NextResponse.json({
    source: "file",
    providers: listProviderStatuses(),
    routing,
  });
}
