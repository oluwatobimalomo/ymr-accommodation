import { NextResponse } from "next/server";
import { isSameOrigin } from "@/lib/auth/origin";
import { createBookingOrder, InventoryUnavailableError, type OccupantInput } from "@/lib/booking/create-booking";
import { initializeTransaction } from "@/lib/payments/paystack";
import { safeErrorMessage } from "@/lib/safe-error";
import { isPublicBookingEnabled, PUBLIC_BOOKING_PAUSED_MESSAGE } from "@/lib/public-booking";

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Bad origin" }, { status: 403 });
  if (!isPublicBookingEnabled()) return NextResponse.json({ error: PUBLIC_BOOKING_PAUSED_MESSAGE }, { status: 503, headers: { "Cache-Control": "no-store" } });
  let stage = "validating checkout";
  try {
    // Do not create a pending hold when there is no payment path for the user
    // to complete. This used to leave reservations stuck in the bag flow.
    if (!process.env.PAYSTACK_SECRET_KEY) {
      return NextResponse.json({ error: "We couldn't start your payment. Please try again shortly or contact support." }, { status: 503 });
    }
    const body = await request.json() as Record<string, unknown>;
    const rawItems = Array.isArray(body.items) ? body.items : [];
    const items = rawItems.map((raw) => {
      if (typeof raw !== "object" || raw === null) throw new Error("Your bag contains an invalid item.");
      const item = raw as Record<string, unknown>;
      const rawOccupants = Array.isArray(item.occupants) ? item.occupants : [];
      const occupants: OccupantInput[] = rawOccupants.map((rawOccupant) => {
        if (typeof rawOccupant !== "object" || rawOccupant === null) throw new Error("Enter each guest's name and gender.");
        const occupant = rawOccupant as Record<string, unknown>;
        if (occupant.gender !== "MALE" && occupant.gender !== "FEMALE" && occupant.gender !== "UNSPECIFIED") throw new Error("Select a gender for a shared bedspace.");
        return {
          name: String(occupant.name ?? "").trim(),
          gender: occupant.gender as OccupantInput["gender"],
          phone: String(occupant.phone ?? "").trim(),
          email: String(occupant.email ?? "").trim(),
          bedspaceId: typeof occupant.bedspaceId === "string" ? occupant.bedspaceId : undefined,
        };
      });
      return {
        categoryId: String(item.categoryId ?? ""),
        occupants,
        unitId: typeof item.unitId === "string" ? item.unitId : undefined,
        entireRoomId: typeof item.entireRoomId === "string" ? item.entireRoomId : undefined,
      };
    });

    const giftName = String(body.giftRecipientName ?? "").trim();
    const giftPhone = String(body.giftRecipientPhone ?? "").trim();
    const giftEmail = String(body.giftRecipientEmail ?? "").trim();
    const giftRecipient = giftName || giftPhone || giftEmail ? { name: giftName, phone: giftPhone, email: giftEmail } : undefined;
    if (giftRecipient && (!giftName || !giftPhone || !giftEmail)) throw new Error("Enter the recipient’s name, phone number, and email address.");
    stage = "creating booking and holding inventory";
    const order = await createBookingOrder({
      bookerName: String(body.bookerName ?? "").trim(),
      bookerPhone: String(body.bookerPhone ?? "").trim(),
      bookerEmail: String(body.bookerEmail ?? "").trim(),
      giftRecipient,
      items,
      couponCode: String(body.couponCode ?? "").trim() || undefined,
      privateLodgeInviteToken: String(body.privateLodgeInviteToken ?? "").trim() || undefined,
      invitedBookerEmail: String(body.invitedBookerEmail ?? "").trim().toLowerCase() || undefined,
    });
    stage = "initializing Paystack payment";
    const callbackUrl = new URL(`/api/booking/payment-return/${encodeURIComponent(order.reference)}`, request.url).toString();
    const transaction = await initializeTransaction({
      email: String(body.bookerEmail ?? "").trim(),
      amountMinor: order.amountMinor,
      reference: order.reference,
      callbackUrl,
      currency: order.currency,
    });
    return NextResponse.json({ reference: order.reference, redirectUrl: transaction.authorizationUrl });
  } catch (error) {
    const errorChain: unknown[] = [];
    let current: unknown = error;
    while (current && typeof current === "object" && errorChain.length < 4) {
      errorChain.push(current);
      current = "cause" in current ? current.cause : null;
    }
    const diagnostics = errorChain.map((entry) => {
      const details = entry as { name?: unknown; message?: unknown; code?: unknown; constraint?: unknown; table?: unknown; column?: unknown; schema?: unknown; severity?: unknown };
      const message = typeof details.message === "string" ? details.message : undefined;
      return {
        name: typeof details.name === "string" ? details.name : "UnknownError",
        code: typeof details.code === "string" ? details.code : undefined,
        constraint: typeof details.constraint === "string" ? details.constraint : undefined,
        table: typeof details.table === "string" ? details.table : undefined,
        column: typeof details.column === "string" ? details.column : undefined,
        schema: typeof details.schema === "string" ? details.schema : undefined,
        severity: typeof details.severity === "string" ? details.severity : undefined,
        message: message && !message.startsWith("Failed query:") ? message.slice(0, 300) : undefined,
      };
    });
    console.error("Booking checkout failed", {
      stage,
      errors: diagnostics,
    });
    const message = error instanceof InventoryUnavailableError ? error.message : safeErrorMessage(error);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
