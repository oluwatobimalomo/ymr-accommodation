import { NextResponse } from "next/server";
import { getCurrentActor } from "@/lib/auth/session";
import { isSameOrigin } from "@/lib/auth/origin";
import { addInventoryToApartmentCategory } from "@/lib/inventory/apartments";
import { safeErrorMessage } from "@/lib/safe-error";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Bad origin." }, { status: 403 });
  const actor = await getCurrentActor();
  if (!actor) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  try {
    const body = await request.json() as Record<string, unknown>;
    const result = await addInventoryToApartmentCategory(actor, String(body.categoryId ?? ""), Number(body.count), String(body.unitId ?? ""));
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: safeErrorMessage(error) }, { status: 400 });
  }
}
