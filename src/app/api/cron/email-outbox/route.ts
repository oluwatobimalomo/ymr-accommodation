import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { processPendingEmails } from "@/lib/email/outbox";
import { getDb } from "@/db/client";
import { bookingOrders, bookings, inventoryHolds } from "@/db/schema";
import { and, eq, inArray, lt } from "drizzle-orm";
import { PAYMENT_SETTLEMENT_GRACE_MS, sweepExpiredHolds } from "@/lib/booking/holds";
import { confirmPaymentFromVerifiedResult } from "@/lib/payments/confirm-payment";
import { verifyTransaction } from "@/lib/payments/paystack";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const provided = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!secret || provided.length !== secret.length || !timingSafeEqual(Buffer.from(provided), Buffer.from(secret))) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  try {
    // Verify every expired-but-still-pending checkout before releasing it.
    // If Paystack is temporarily unreachable or still processing, fail closed:
    // leave inventory held and let the next cron run retry.
    const db = getDb();
    const expiredPending = await db.select({ bookingId: bookings.id, orderId: bookings.checkoutOrderId, reference: bookings.reference, expiresAt: inventoryHolds.expiresAt })
      .from(inventoryHolds)
      .innerJoin(bookings, eq(bookings.id, inventoryHolds.bookingId))
      .where(and(lt(inventoryHolds.expiresAt, new Date()), eq(bookings.paymentStatus, "PENDING")))
      .limit(250);
    const orderIds = [...new Set(expiredPending.map((row) => row.orderId).filter((id): id is string => id !== null))];
    const orders = orderIds.length ? await db.select({ id: bookingOrders.id, reference: bookingOrders.reference })
      .from(bookingOrders).where(inArray(bookingOrders.id, orderIds)) : [];
    const orderReferences = new Map(orders.map((order) => [order.id, order.reference]));
    const references = [...new Set(expiredPending.map((row) => row.orderId ? orderReferences.get(row.orderId) : row.reference).filter((reference): reference is string => Boolean(reference)))];
    let verifiedPayments = 0;
    let deferInventoryRelease = false;
    const graceCutoff = Date.now() - PAYMENT_SETTLEMENT_GRACE_MS;
    for (const reference of references) {
      try {
        const verified = await verifyTransaction(reference);
        if (verified.status === "success") {
          const outcome = await confirmPaymentFromVerifiedResult(verified);
          if (outcome.status === "confirmed" || outcome.status === "already_confirmed") verifiedPayments++;
        } else if (!["failed", "abandoned", "reversed"].includes(verified.status.toLowerCase())) {
          if (expiredPending.some((row) => (row.orderId ? orderReferences.get(row.orderId) : row.reference) === reference && row.expiresAt.getTime() < graceCutoff)) deferInventoryRelease = true;
        }
      } catch (error) {
        // A transient verification outage must not cause a possibly paid space
        // to be released. Retry next run; other maintenance can still proceed.
        console.error(`Could not verify expired Paystack attempt ${reference}; deferring inventory release.`, error);
        deferInventoryRelease = true;
      }
    }
    const inventory = deferInventoryRelease
      ? { expiredHoldsRemoved: 0, bookingsExpired: 0, staleAllocationsReleased: 0, deferred: true }
      : await getDb().transaction((tx) => sweepExpiredHolds(tx, { repairStaleClaims: true }));
    const emailOutbox = await processPendingEmails(4);
    return NextResponse.json({ inventory, verifiedPayments, emailOutbox }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Scheduled maintenance job failed:", error);
    return NextResponse.json({ error: "Scheduled maintenance failed." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
