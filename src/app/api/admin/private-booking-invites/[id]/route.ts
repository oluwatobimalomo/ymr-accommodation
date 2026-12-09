import { NextResponse } from "next/server";
import { getCurrentActor } from "@/lib/auth/session";
import { isSameOrigin } from "@/lib/auth/origin";
import { cancelPrivateBookingInvite } from "@/lib/booking/private-invites";
import { safeErrorMessage } from "@/lib/safe-error";

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Bad origin." }, { status: 403 });
  const actor = await getCurrentActor();
  if (!actor) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  try {
    const { id } = await params;
    await cancelPrivateBookingInvite(actor, id);
    return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return NextResponse.json({ error: safeErrorMessage(error) }, { status: 400 }); }
}
