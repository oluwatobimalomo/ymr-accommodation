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
    const orderIdsByReference = new Map(orders.map((order) => [order.reference, order.id]));
    const references = [...new Set(expiredPending.map((row) => row.orderId ? orderReferences.get(row.orderId) : row.reference).filter((reference): reference is string => Boolean(reference)))];
    let verifiedPayments = 0;
    for (const reference of references) {
      try {
        const verified = await verifyTransaction(reference);
        if (verified.status === "success") {
          const outcome = await confirmPaymentFromVerifiedResult(verified);
          if (outcome.status === "confirmed" || outcome.status === "already_confirmed") verifiedPayments++;
        } else if (["failed", "abandoned", "reversed"].includes(verified.status.toLowerCase())) {
          // Inventory sweeps deliberately leave PENDING bookings alone. Only
          // this provider-verified terminal result permits their holds to go.
          const orderId = orderIdsByReference.get(reference);
          await db.transaction(async (tx) => {
            if (orderId) {
              await tx.update(bookingOrders).set({ paymentStatus: "FAILED", updatedAt: new Date() }).where(eq(bookingOrders.id, orderId));
              await tx.update(bookings).set({ paymentStatus: "FAILED", updatedAt: new Date() }).where(eq(bookings.checkoutOrderId, orderId));
            } else {
              await tx.update(bookings).set({ paymentStatus: "FAILED", updatedAt: new Date() }).where(and(eq(bookings.reference, reference), eq(bookings.paymentStatus, "PENDING")));
            }
          });
        } else {
          // Pending/processing is not a terminal payment result: keep this
          // checkout's inventory unavailable and verify again next run.
          await extendPendingCheckoutHolds(db, reference, orderIdsByReference.get(reference));
        }
      } catch (error) {
        // A transient verification outage must not cause a possibly paid space
        // to be released. Extend this checkout only; other maintenance proceeds.
        console.error(`Could not verify expired Paystack attempt ${reference}; deferring inventory release.`, error);
        await extendPendingCheckoutHolds(db, reference, orderIdsByReference.get(reference));
      }
    }
    const inventory = await getDb().transaction((tx) => sweepExpiredHolds(tx, { repairStaleClaims: true }));
    const emailOutbox = await processPendingEmails(4);
    return NextResponse.json({ inventory, verifiedPayments, emailOutbox }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Scheduled maintenance job failed:", error);
    return NextResponse.json({ error: "Scheduled maintenance failed." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}

async function extendPendingCheckoutHolds(db: ReturnType<typeof getDb>, reference: string, orderId?: string) {
  const bookingIds = orderId
    ? (await db.select({ id: bookings.id }).from(bookings).where(eq(bookings.checkoutOrderId, orderId))).map((row) => row.id)
    : (await db.select({ id: bookings.id }).from(bookings).where(and(eq(bookings.reference, reference), eq(bookings.paymentStatus, "PENDING")))).map((row) => row.id);
  if (!bookingIds.length) return;
  await db.update(inventoryHolds).set({ expiresAt: new Date(Date.now() + PAYMENT_SETTLEMENT_GRACE_MS) }).where(inArray(inventoryHolds.bookingId, bookingIds));
}
