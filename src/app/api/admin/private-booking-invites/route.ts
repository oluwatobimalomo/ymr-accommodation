import { NextResponse } from "next/server";
import { getCurrentActor } from "@/lib/auth/session";
import { isSameOrigin } from "@/lib/auth/origin";
import { createPrivateBookingInvite, listPrivateBookingInvites } from "@/lib/booking/private-invites";
import { safeErrorMessage } from "@/lib/safe-error";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const actor = await getCurrentActor();
  if (!actor) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  try {
    const categoryId = new URL(request.url).searchParams.get("categoryId") ?? "";
    return NextResponse.json({ invites: await listPrivateBookingInvites(actor, categoryId) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return NextResponse.json({ error: safeErrorMessage(error) }, { status: 403 }); }
}

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Bad origin." }, { status: 403 });
  const actor = await getCurrentActor();
  if (!actor) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  try {
    const body = await request.json() as Record<string, unknown>;
    const rawAddInventory = typeof body.addInventory === "object" && body.addInventory !== null ? body.addInventory as Record<string, unknown> : null;
    const result = await createPrivateBookingInvite(actor, {
      categoryId: String(body.categoryId ?? ""), unitId: String(body.unitId ?? ""), recipientName: String(body.recipientName ?? ""),
      recipientEmail: String(body.recipientEmail ?? ""), recipientGender: body.recipientGender === "MALE" || body.recipientGender === "FEMALE" ? body.recipientGender : undefined,
      quantity: Number(body.quantity), expiresInHours: Number(body.expiresInHours),
      addInventory: rawAddInventory ? { count: Number(rawAddInventory.count), bedspacesPerRoom: Number(rawAddInventory.bedspacesPerRoom) } : undefined,
    });
    return NextResponse.json(result, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return NextResponse.json({ error: safeErrorMessage(error) }, { status: 400 }); }
}
