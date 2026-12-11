import { NextResponse } from "next/server";
import { getCurrentActor } from "@/lib/auth/session";
import { isSameOrigin } from "@/lib/auth/origin";
import { createPrivateLodgeInvite, listPrivateLodgeInvites } from "@/lib/booking/private-lodge-invites";
import { safeErrorMessage } from "@/lib/safe-error";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const actor = await getCurrentActor();
  if (!actor) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  try {
    const lodgeId = new URL(request.url).searchParams.get("lodgeId") ?? "";
    return NextResponse.json({ invites: await listPrivateLodgeInvites(actor, lodgeId) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return NextResponse.json({ error: safeErrorMessage(error) }, { status: 403 }); }
}

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Bad origin." }, { status: 403 });
  const actor = await getCurrentActor();
  if (!actor) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  try {
    const body = await request.json() as Record<string, unknown>;
    return NextResponse.json(await createPrivateLodgeInvite(actor, {
      lodgeId: String(body.lodgeId ?? ""), recipientName: String(body.recipientName ?? ""),
      categoryId: String(body.categoryId ?? ""),
      recipientEmail: String(body.recipientEmail ?? ""), expiresInHours: Number(body.expiresInHours),
    }), { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return NextResponse.json({ error: safeErrorMessage(error) }, { status: 400 }); }
}
