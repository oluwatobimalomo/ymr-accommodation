import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { isSameOrigin } from "@/lib/auth/origin";
import { createBookingOrder, type OccupantInput } from "@/lib/booking/create-booking";
import { initializeTransaction } from "@/lib/payments/paystack";
import { isPublicBookingEnabled, PUBLIC_BOOKING_PAUSED_MESSAGE } from "@/lib/public-booking";
import { safeErrorMessage } from "@/lib/safe-error";

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const requestId = randomUUID();
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Bad origin." }, { status: 403 });
  if (!isPublicBookingEnabled()) return NextResponse.json({ error: PUBLIC_BOOKING_PAUSED_MESSAGE }, { status: 503 });
  if (!process.env.PAYSTACK_SECRET_KEY) return NextResponse.json({ error: "Secure payment is temporarily unavailable." }, { status: 503 });
  try {
    const { token } = await params;
    const body = await request.json() as Record<string, unknown>;
    const categoryId = String(body.categoryId ?? "");
    const rawOccupants = Array.isArray(body.occupants) ? body.occupants : [];
    if (!rawOccupants.length || rawOccupants.length > 12) throw new Error("Choose at least one space (up to 12 per checkout).");
    const occupants: OccupantInput[] = rawOccupants.map((raw) => {
      if (!raw || typeof raw !== "object") throw new Error("Enter each guest's name and gender.");
      const row = raw as Record<string, unknown>;
      const gender = row.gender;
      if (gender !== "MALE" && gender !== "FEMALE" && gender !== "UNSPECIFIED") throw new Error("Choose a valid guest gender.");
      return { name: String(row.name ?? "").trim(), gender, phone: "", email: "" };
    });
    const bookerEmail = String(body.bookerEmail ?? "").trim().toLowerCase();
    const order = await createBookingOrder({
      privateInviteToken: token,
      bookerName: String(body.bookerName ?? "").trim(), bookerPhone: String(body.bookerPhone ?? "").trim(), bookerEmail,
      items: [{ categoryId, occupants }],
    });
    const callbackUrl = new URL(`/api/booking/payment-return/${encodeURIComponent(order.reference)}`, request.url).toString();
    const transaction = await initializeTransaction({ email: bookerEmail, amountMinor: order.amountMinor, reference: order.reference, callbackUrl, currency: order.currency });
    return NextResponse.json({ reference: order.reference, redirectUrl: transaction.authorizationUrl }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const details = error && typeof error === "object" ? error as Record<string, unknown> : {};
    console.error("Private booking checkout failed", {
      requestId,
      errorName: error instanceof Error ? error.name : "UnknownError",
      databaseCode: typeof details.code === "string" ? details.code : undefined,
      constraint: typeof details.constraint === "string" ? details.constraint : undefined,
      table: typeof details.table === "string" ? details.table : undefined,
      column: typeof details.column === "string" ? details.column : undefined,
    });
    return NextResponse.json({ error: safeErrorMessage(error), requestId }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
}
