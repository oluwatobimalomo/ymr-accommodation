import { and, count, desc, eq, gt, gte, ilike, inArray, isNull, lte, ne, or, sql, sum } from "drizzle-orm";
import { getDb } from "@/db/client";
import { accommodationCategories, bookingBalancePayments, bookingOccupants, bookingOrders, bookings, emailOutbox, inventoryHolds, keyCustody, lodges, paymentTransactions, privateUnitAllocations } from "@/db/schema";
import { recordAudit } from "@/lib/audit";
import { authorize, authorizeAnyAssignedLodge, type Actor } from "@/lib/authz/authorize";
import { bookingCancellationEmailMessage } from "@/lib/email/booking-cancellation-message";
import { processPendingEmails } from "@/lib/email/outbox";
import { formatNaira } from "@/lib/format-currency";

export interface BookingListFilters { status?: string; allocation?: string; lodgeId?: string; categoryId?: string; from?: string; to?: string; q?: string; page?: string; all?: boolean }

export async function getBookingsDashboard(actor: Actor, filters: BookingListFilters = {}) {
  authorizeAnyAssignedLodge(actor, "booking.read");
  const db = getDb();
  const where = [];
  const permittedLodges = [...actor.lodgeIds];
  const globallyScoped = actor.globalPermissions.has("booking.read");
  const canSeeFinancials = actor.globalPermissions.has("payment.read") || actor.scopedPermissions.has("payment.read");
  const isSuperAdmin = actor.roleKeys.includes("super_admin");
  if (actor.roleKeys.includes("accommodation_officer")) {
    where.push(ne(bookings.accommodationStatus, "CANCELLED"), ne(bookings.paymentStatus, "CANCELLED"), ne(bookings.paymentStatus, "REFUNDED"));
  }
  if (filters.categoryId) where.push(eq(bookings.categoryId, filters.categoryId));
  if (!globallyScoped) {
    if (!permittedLodges.length || (filters.lodgeId && !permittedLodges.includes(filters.lodgeId))) {
      return { rows: [], totals: { count: 0, amountMinor: 0, paid: 0, pending: 0 }, transactionCount: 0, page: 1, limit: 100 };
    }
    where.push(inArray(lodges.id, permittedLodges));
  }
  if (isSuperAdmin && filters.status === "COMPLIMENTARY") where.push(eq(bookings.isComplimentary, true));
  else if (canSeeFinancials && ["PENDING", "PAID", "FAILED", "REFUNDED", "CANCELLED"].includes(filters.status ?? "")) {
    where.push(eq(bookings.paymentStatus, filters.status as never));
  }
  if (filters.allocation === "UNALLOCATED") where.push(eq(bookings.allocationStatus, "NOT_ALLOCATED"));
  else if (filters.allocation === "ALLOCATED") where.push(eq(bookings.allocationStatus, "FULLY_ALLOCATED"));
  if (filters.lodgeId) where.push(eq(lodges.id, filters.lodgeId));
  if (filters.from && !Number.isNaN(Date.parse(filters.from))) where.push(gte(bookings.createdAt, new Date(`${filters.from}T00:00:00`)));
  if (filters.to && !Number.isNaN(Date.parse(filters.to))) where.push(lte(bookings.createdAt, new Date(`${filters.to}T23:59:59.999`)));
  const search = filters.q?.trim().slice(0, 100);
  if (search) {
    const pattern = `%${search.replace(/[\\%_]/g, "\\$&")}%`;
    where.push(or(
      ilike(bookings.reference, pattern),
      ilike(bookings.bookerName, pattern),
      sql`exists (select 1 from booking_occupants as searched_occupant where searched_occupant.booking_id = ${bookings.id} and searched_occupant.name ilike ${pattern})`,
    )!);
  }
  const condition = where.length ? and(...where) : undefined;
  const page = Math.max(1, Number.parseInt(filters.page ?? "1", 10) || 1);
  const limit = 100;
  const base = db
    .select({
      id: bookings.id,
      reference: bookings.reference,
      bookerName: bookings.bookerName,
      bookerPhone: bookings.bookerPhone,
      bookerEmail: bookings.bookerEmail,
      paymentStatus: bookings.paymentStatus,
      isComplimentary: bookings.isComplimentary,
      accommodationStatus: bookings.accommodationStatus,
      allocationStatus: bookings.allocationStatus,
      amountMinor: bookings.amountMinor,
      defaultPriceMinor: accommodationCategories.defaultPriceMinor,
      pricingModel: accommodationCategories.pricingModel,
      occupantCount: bookings.occupantCount,
      currency: bookings.currency,
      createdAt: bookings.createdAt,
      categoryName: accommodationCategories.name,
      lodgeName: lodges.name,
      lodgeId: lodges.id,
    })
    .from(bookings)
    .innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
    .innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId));
  const [rows, totals, transactions] = await Promise.all([
    base.where(condition).orderBy(desc(bookings.createdAt)).limit(filters.all ? 10000 : limit).offset(filters.all ? 0 : (page - 1) * limit),
    db.select({ count: count(), amountMinor: sum(sql`case when ${bookings.paymentStatus} = 'PAID' and ${bookings.isComplimentary} = false then ${bookings.amountMinor} else 0 end`).mapWith(Number), paid: sql<number>`count(*) filter (where ${bookings.paymentStatus} = 'PAID' and ${bookings.isComplimentary} = false)`.mapWith(Number), pending: sql<number>`count(*) filter (where ${bookings.paymentStatus} = 'PENDING')`.mapWith(Number) }).from(bookings).innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId)).innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId)).where(condition),
    db.select({ count: count() }).from(paymentTransactions).innerJoin(bookings, eq(bookings.id, paymentTransactions.bookingId)).innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId)).innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId)).where(condition),
  ]);
  const safeTotals = totals[0] ?? { count: 0, amountMinor: 0, paid: 0, pending: 0 };
  const visibleRows = rows.map((row) => ({ ...row, amountMinor: row.isComplimentary && row.amountMinor === 0 ? row.defaultPriceMinor * (row.pricingModel === "PER_PERSON" ? row.occupantCount : 1) : row.amountMinor }));
  return { rows: visibleRows, totals: canSeeFinancials ? safeTotals : { ...safeTotals, amountMinor: 0, paid: 0, pending: 0 }, transactionCount: canSeeFinancials ? transactions[0]?.count ?? 0 : 0, page, limit };
}

export async function getBookingDetail(actor: Actor, bookingId: string) {
  authorizeAnyAssignedLodge(actor, "booking.read");
  const db = getDb();
  const [bookingScope] = await db.select({ booking: bookings, lodgeId: accommodationCategories.lodgeId }).from(bookings)
    .innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId)).where(eq(bookings.id, bookingId)).limit(1);
  if (!bookingScope) return null;
  authorize(actor, "booking.read", { lodgeId: bookingScope.lodgeId });
  const booking = bookingScope.booking;
  if (actor.roleKeys.includes("accommodation_officer") && (booking.accommodationStatus === "CANCELLED" || booking.paymentStatus === "CANCELLED" || booking.paymentStatus === "REFUNDED")) return null;
  const occupants = await db.select().from(bookingOccupants).where(eq(bookingOccupants.bookingId, bookingId));
  const [category] = await db
    .select()
    .from(accommodationCategories)
    .where(eq(accommodationCategories.id, booking.categoryId))
    .limit(1);
  const [checkoutResult, keyRecords] = await Promise.all([booking.checkoutOrderId ? Promise.all([
    db.select().from(bookingOrders).where(eq(bookingOrders.id, booking.checkoutOrderId)).limit(1).then((rows) => rows[0] ?? null),
    db.select({ id: bookings.id, reference: bookings.reference, amountMinor: bookings.amountMinor, paymentStatus: bookings.paymentStatus, accommodationStatus: bookings.accommodationStatus, categoryName: accommodationCategories.name, lodgeId: lodges.id, lodgeName: lodges.name })
      .from(bookings).innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId)).innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId))
      .where(eq(bookings.checkoutOrderId, booking.checkoutOrderId)),
  ] as const) : Promise.resolve([null, [] as Array<{ id: string; reference: string; amountMinor: number; paymentStatus: typeof booking.paymentStatus; accommodationStatus: typeof booking.accommodationStatus; categoryName: string; lodgeId: string; lodgeName: string }>] as const),
    db.select().from(keyCustody).where(eq(keyCustody.bookingId, bookingId)).orderBy(desc(keyCustody.issuedAt)),
  ]);
  const [checkoutOrder, checkoutItems] = checkoutResult;
  const visibleCheckoutItems = actor.globalPermissions.has("booking.read")
    ? checkoutItems
    : checkoutItems.filter((item) => actor.lodgeIds.has(item.lodgeId));
  return { booking, occupants, category, checkoutOrder, checkoutItems: actor.roleKeys.includes("accommodation_officer") ? visibleCheckoutItems.filter((item) => item.accommodationStatus !== "CANCELLED" && item.paymentStatus !== "CANCELLED" && item.paymentStatus !== "REFUNDED") : visibleCheckoutItems, keyRecords };
}

export async function checkInBooking(actor: Actor, bookingId: string, overrideReason = "") {
  const db = getDb();
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ booking: bookings, category: accommodationCategories, lodgeId: accommodationCategories.lodgeId }).from(bookings)
      .innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
      .where(eq(bookings.id, bookingId)).for("update").limit(1);
    if (!row) throw new Error("That booking could not be found.");
    const { booking, lodgeId } = row;
    const eligible = booking.paymentStatus === "PAID" && booking.allocationStatus === "FULLY_ALLOCATED";
    authorize(actor, eligible ? "checkin.perform" : "checkin.override", { lodgeId });
    if (booking.accommodationStatus === "CHECKED_IN") return;
    if (booking.accommodationStatus === "CHECKED_OUT" || booking.accommodationStatus === "CANCELLED") throw new Error("This booking can no longer be checked in.");
    const dueMinor = row.category.defaultPriceMinor * (row.category.pricingModel === "PER_PERSON" ? booking.occupantCount : 1);
    if (!booking.isComplimentary && dueMinor > booking.amountMinor) {
      const [paidBalance] = await tx.select({ amount: sql<number>`coalesce(sum(${bookingBalancePayments.amountMinor}), 0)::int` }).from(bookingBalancePayments).where(eq(bookingBalancePayments.bookingId, bookingId));
      const outstanding = Math.max(0, dueMinor - booking.amountMinor - Number(paidBalance?.amount ?? 0));
      if (outstanding > 0) throw new Error(`Record the Paystack terminal payment of ${formatNaira(outstanding)} before checking this guest in.`);
    }
    if (!eligible && overrideReason.trim().length < 5) throw new Error("Enter a reason of at least 5 characters to override payment or allocation checks.");
    const [after] = await tx.update(bookings).set({ accommodationStatus: "CHECKED_IN", updatedAt: new Date() }).where(eq(bookings.id, bookingId)).returning();
    await recordAudit(tx, { actor, action: eligible ? "booking.checked_in" : "booking.checkin_overridden", entityType: "booking", entityId: bookingId, before: booking, after, reason: eligible ? undefined : overrideReason.trim() });
  });
}

export async function recordBookingBalancePayment(actor: Actor, bookingId: string, amountMinor: number, reference: string, note = "") {
  const cleanReference = reference.trim();
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) throw new Error("Enter a valid terminal payment amount.");
  if (cleanReference.length < 4 || cleanReference.length > 120) throw new Error("Enter the Paystack terminal transaction reference.");
  if (note.trim().length > 500) throw new Error("Payment note must be 500 characters or fewer.");
  const db = getDb();
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ booking: bookings, category: accommodationCategories }).from(bookings)
      .innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId)).where(eq(bookings.id, bookingId)).for("update").limit(1);
    if (!row) throw new Error("That booking could not be found.");
    authorize(actor, "checkin.perform", { lodgeId: row.category.lodgeId });
    if (row.booking.paymentStatus !== "PAID" || row.booking.allocationStatus !== "FULLY_ALLOCATED" || ["CHECKED_IN", "CHECKED_OUT", "CANCELLED"].includes(row.booking.accommodationStatus)) throw new Error("A balance can only be recorded for a paid booking awaiting check-in.");
    const dueMinor = row.category.defaultPriceMinor * (row.category.pricingModel === "PER_PERSON" ? row.booking.occupantCount : 1);
    const [paidBalance] = await tx.select({ amount: sql<number>`coalesce(sum(${bookingBalancePayments.amountMinor}), 0)::int` }).from(bookingBalancePayments).where(eq(bookingBalancePayments.bookingId, bookingId));
    const outstanding = Math.max(0, dueMinor - row.booking.amountMinor - Number(paidBalance?.amount ?? 0));
    if (outstanding === 0) throw new Error("This booking has no outstanding apartment balance.");
    if (amountMinor > outstanding) throw new Error(`The recorded amount cannot exceed the outstanding balance of ${formatNaira(outstanding)}.`);
    const [payment] = await tx.insert(bookingBalancePayments).values({ bookingId, amountMinor, reference: cleanReference, note: note.trim(), recordedBy: actor.userId }).returning();
    await recordAudit(tx, { actor, action: "booking.balance_payment_recorded", entityType: "booking", entityId: bookingId,
      after: { amountMinor, reference: cleanReference, outstandingBeforeMinor: outstanding, outstandingAfterMinor: outstanding - amountMinor }, reason: note.trim() || undefined });
    return payment;
  });
}

export async function confirmBookingBalanceTransfer(actor: Actor, bookingId: string) {
  const db = getDb();
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ booking: bookings, category: accommodationCategories }).from(bookings)
      .innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId)).where(eq(bookings.id, bookingId)).for("update").limit(1);
    if (!row) throw new Error("That booking could not be found.");
    authorize(actor, "checkin.perform", { lodgeId: row.category.lodgeId });
    if (row.booking.paymentStatus !== "PAID" || row.booking.allocationStatus !== "FULLY_ALLOCATED" || row.booking.accommodationStatus !== "ALLOCATED") {
      throw new Error("A bank transfer can only be confirmed for a paid, allocated booking awaiting check-in.");
    }
    const dueMinor = row.category.defaultPriceMinor * (row.category.pricingModel === "PER_PERSON" ? row.booking.occupantCount : 1);
    const [paidBalance] = await tx.select({ amount: sql<number>`coalesce(sum(${bookingBalancePayments.amountMinor}), 0)::int` }).from(bookingBalancePayments).where(eq(bookingBalancePayments.bookingId, bookingId));
    const outstanding = Math.max(0, dueMinor - row.booking.amountMinor - Number(paidBalance?.amount ?? 0));
    if (outstanding === 0) throw new Error("This booking has no outstanding apartment balance.");
    const reference = `BANK-TRANSFER-${row.booking.reference}-${Date.now()}`;
    const note = "Bank transfer confirmed by lodge coordinator.";
    const [payment] = await tx.insert(bookingBalancePayments).values({
      bookingId, amountMinor: outstanding, provider: "BANK_TRANSFER", reference, note, recordedBy: actor.userId,
    }).returning();
    await recordAudit(tx, { actor, action: "booking.balance_payment_recorded", entityType: "booking", entityId: bookingId,
      after: { amountMinor: outstanding, provider: "BANK_TRANSFER", reference, outstandingBeforeMinor: outstanding, outstandingAfterMinor: 0 }, reason: note });
    return payment;
  });
}

export async function checkOutBooking(actor: Actor, bookingId: string) {
  const db = getDb();
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ booking: bookings, lodgeId: accommodationCategories.lodgeId }).from(bookings)
      .innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
      .where(eq(bookings.id, bookingId)).for("update").limit(1);
    if (!row) throw new Error("That booking could not be found.");
    authorize(actor, "checkout.perform", { lodgeId: row.lodgeId });
    if (row.booking.accommodationStatus === "CHECKED_OUT") return;
    if (row.booking.accommodationStatus !== "CHECKED_IN") throw new Error("Check this booking in before checking it out.");
    const activeKeys = await tx.select({ id: keyCustody.id }).from(keyCustody).where(and(eq(keyCustody.bookingId, bookingId), eq(keyCustody.status, "ISSUED"))).limit(1);
    if (activeKeys.length) throw new Error("Return or report all issued keys before checking this booking out.");
    const [after] = await tx.update(bookings).set({ accommodationStatus: "CHECKED_OUT", updatedAt: new Date() }).where(eq(bookings.id, bookingId)).returning();
    await recordAudit(tx, { actor, action: "booking.checked_out", entityType: "booking", entityId: bookingId, before: row.booking, after });
  });
}

export async function reverseGuestOperations(actor: Actor, bookingId: string, reason: string) {
  const cleanReason = reason.trim();
  if (cleanReason.length < 5 || cleanReason.length > 500) throw new Error("Enter a reason of 5 to 500 characters.");
  const db = getDb();
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ booking: bookings, lodgeId: accommodationCategories.lodgeId }).from(bookings)
      .innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
      .where(eq(bookings.id, bookingId)).for("update").limit(1);
    if (!row) throw new Error("That booking could not be found.");
    authorize(actor, "checkin.override", { lodgeId: row.lodgeId });
    if (row.booking.accommodationStatus !== "CHECKED_IN" && row.booking.accommodationStatus !== "CHECKED_OUT") {
      throw new Error("This booking has no active check-in or check-out to reverse.");
    }
    const activeKeys = await tx.select({ id: keyCustody.id }).from(keyCustody)
      .where(and(eq(keyCustody.bookingId, bookingId), eq(keyCustody.status, "ISSUED"))).limit(1);
    if (activeKeys.length) throw new Error("Return or report issued keys before reversing guest operations.");
    const previous = row.booking;
    const nextStatus = previous.allocationStatus === "FULLY_ALLOCATED" ? "ALLOCATED" : "UNALLOCATED";
    const [after] = await tx.update(bookings).set({ accommodationStatus: nextStatus, updatedAt: new Date() })
      .where(eq(bookings.id, bookingId)).returning();
    await recordAudit(tx, {
      actor,
      action: "booking.guest_operations_reversed",
      entityType: "booking",
      entityId: bookingId,
      before: previous,
      after,
      reason: cleanReason,
    });
  });
}

export async function issueOccupantKey(actor: Actor, bookingId: string, occupantId: string, keyLabel: string) {
  const label = keyLabel.trim();
  if (!label || label.length > 64) throw new Error("Enter a key label no longer than 64 characters.");
  const db = getDb();
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ booking: bookings, lodgeId: accommodationCategories.lodgeId }).from(bookings)
      .innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
      .where(eq(bookings.id, bookingId)).for("update").limit(1);
    if (!row) throw new Error("That booking could not be found.");
    authorize(actor, "keys.issue", { lodgeId: row.lodgeId });
    if (row.booking.accommodationStatus !== "CHECKED_IN") throw new Error("Check the occupant in before issuing a key.");
    const [occupant] = await tx.select().from(bookingOccupants).where(and(eq(bookingOccupants.id, occupantId), eq(bookingOccupants.bookingId, bookingId))).limit(1);
    if (!occupant) throw new Error("That occupant is not part of this booking.");
    if (!occupant.bedspaceId && !occupant.roomId && !occupant.unitId) throw new Error("Allocate this occupant to accommodation before issuing a key.");
    const activeForOccupant = await tx.select({ id: keyCustody.id }).from(keyCustody).where(and(eq(keyCustody.occupantId, occupantId), eq(keyCustody.status, "ISSUED"))).limit(1);
    if (activeForOccupant.length) throw new Error("This occupant already has a key issued.");
    const activeForLabel = await tx.select({ id: keyCustody.id }).from(keyCustody).where(and(eq(keyCustody.lodgeId, row.lodgeId), sql`lower(${keyCustody.keyLabel}) = lower(${label})`, eq(keyCustody.status, "ISSUED"))).limit(1);
    if (activeForLabel.length) throw new Error("That key label is already issued. Check the key register and try a different label.");
    const [record] = await tx.insert(keyCustody).values({ bookingId, lodgeId: row.lodgeId, occupantId, keyLabel: label, issuedBy: actor.userId }).returning();
    await recordAudit(tx, { actor, action: "key.issued", entityType: "key_custody", entityId: record!.id, after: record });
  });
}

export async function updateKeyCustody(actor: Actor, recordId: string, action: "return" | "missing", note = "") {
  const db = getDb();
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ record: keyCustody, lodgeId: accommodationCategories.lodgeId }).from(keyCustody)
      .innerJoin(bookings, eq(bookings.id, keyCustody.bookingId))
      .innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
      .where(eq(keyCustody.id, recordId)).for("update").limit(1);
    if (!row) throw new Error("That key record could not be found.");
    authorize(actor, action === "return" ? "keys.return" : "keys.manage", { lodgeId: row.lodgeId });
    if (row.record.status !== "ISSUED") throw new Error("This key is no longer marked as issued.");
    if (action === "missing" && note.trim().length < 5) throw new Error("Enter a reason of at least 5 characters for a missing key.");
    const now = new Date();
    const [after] = await tx.update(keyCustody).set(action === "return"
      ? { status: "RETURNED", returnedAt: now, returnedBy: actor.userId, note: note.trim() }
      : { status: "MISSING", missingAt: now, missingBy: actor.userId, note: note.trim() })
      .where(eq(keyCustody.id, recordId)).returning();
    await recordAudit(tx, { actor, action: action === "return" ? "key.returned" : "key.reported_missing", entityType: "key_custody", entityId: recordId, before: row.record, after, reason: note.trim() || undefined });
  });
}

export async function cancelBooking(actor: Actor, bookingId: string, reason?: string) {
  authorize(actor, "booking.cancel");
  const db = getDb();
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(bookings).where(eq(bookings.id, bookingId)).for("update").limit(1);
    if (!before) throw new Error("That booking could not be found.");
    if (before.accommodationStatus === "CHECKED_IN" || before.accommodationStatus === "CHECKED_OUT") throw new Error("A booking with completed guest operations cannot be cancelled from here.");

    const nextPaymentStatus = before.paymentStatus === "PAID" || before.paymentStatus === "REFUNDED"
      ? before.paymentStatus
      : "CANCELLED";
    const [after] = await tx
      .update(bookings)
      .set({ paymentStatus: nextPaymentStatus, accommodationStatus: "CANCELLED", allocationStatus: "NOT_ALLOCATED", updatedAt: new Date() })
      .where(and(eq(bookings.id, bookingId), ne(bookings.accommodationStatus, "CANCELLED")))
      .returning();
    if (!after) return; // already cancelled; preserve idempotency
    const released = await tx
      .update(privateUnitAllocations)
      .set({ releasedAt: new Date(), releaseReason: "booking cancelled" })
      .where(and(eq(privateUnitAllocations.bookingId, bookingId), isNull(privateUnitAllocations.releasedAt)))
      .returning({ unitId: privateUnitAllocations.unitId });
    if (released.length) {
      await recordAudit(tx, {
        actor,
        action: "inventory.private_unit_released",
        entityType: "booking",
        entityId: bookingId,
        before: { unitIds: released.map((row) => row.unitId) },
        after: { released: true },
        reason: reason ?? "booking cancelled",
      });
    }
    await tx
      .update(bookingOccupants)
      .set({ bedspaceId: null, roomId: null, unitId: null })
      .where(eq(bookingOccupants.bookingId, bookingId));
    await tx.delete(inventoryHolds).where(eq(inventoryHolds.bookingId, bookingId));

    await recordAudit(tx, {
      actor,
      action: "booking.cancelled",
      entityType: "booking",
      entityId: bookingId,
      before,
      after,
      reason: reason ?? (before.paymentStatus === "PAID" ? "paid booking accommodation cancelled; refund remains separate" : undefined),
    });
  });
}

/** Release a pending checkout hold only after an administrator has verified the provider status. */
export async function releaseVerifiedPendingCheckout(actor: Actor, bookingId: string, providerNote: string) {
  const note = providerNote.trim();
  if (note.length < 5) throw new Error("Enter the Paystack result you verified before releasing this hold.");
  const db = getDb();
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ booking: bookings, lodgeId: accommodationCategories.lodgeId })
      .from(bookings).innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
      .where(eq(bookings.id, bookingId)).for("update").limit(1);
    if (!row) throw new Error("That pending checkout could not be found.");
    authorize(actor, "booking.cancel", { lodgeId: row.lodgeId });
    const { booking } = row;
    if (booking.paymentStatus !== "PENDING") throw new Error("Only a pending checkout can be released here. Review its current payment status first.");
    if (booking.accommodationStatus === "CHECKED_IN" || booking.accommodationStatus === "CHECKED_OUT") throw new Error("A booking with completed guest operations cannot be released here.");
    const [successfulTransaction] = await tx.select({ id: paymentTransactions.id }).from(paymentTransactions)
      .where(and(eq(paymentTransactions.bookingId, bookingId), eq(paymentTransactions.status, "SUCCESS"))).limit(1);
    if (successfulTransaction) throw new Error("A successful payment record exists. Resolve the payment before releasing this hold.");
    const activeHolds = await tx.select({ id: inventoryHolds.id }).from(inventoryHolds)
      .where(and(eq(inventoryHolds.bookingId, bookingId), gt(inventoryHolds.expiresAt, new Date())));
    if (!activeHolds.length) throw new Error("This checkout no longer has an active hold.");

    const now = new Date();
    const [after] = await tx.update(bookings).set({
      paymentStatus: "CANCELLED",
      accommodationStatus: "CANCELLED",
      allocationStatus: "NOT_ALLOCATED",
      updatedAt: now,
    }).where(and(eq(bookings.id, bookingId), eq(bookings.paymentStatus, "PENDING"))).returning();
    if (!after) throw new Error("The checkout changed while you were reviewing it. Refresh and check its latest status.");
    const releasedUnits = await tx.update(privateUnitAllocations)
      .set({ releasedAt: now, releaseReason: `Paystack verified: ${note}` })
      .where(and(eq(privateUnitAllocations.bookingId, bookingId), isNull(privateUnitAllocations.releasedAt)))
      .returning({ unitId: privateUnitAllocations.unitId });
    await tx.update(bookingOccupants).set({ bedspaceId: null, roomId: null, unitId: null }).where(eq(bookingOccupants.bookingId, bookingId));
    await tx.delete(inventoryHolds).where(eq(inventoryHolds.bookingId, bookingId));
    if (booking.checkoutOrderId) {
      const [activeSibling] = await tx.select({ id: bookings.id }).from(bookings)
        .where(and(eq(bookings.checkoutOrderId, booking.checkoutOrderId), inArray(bookings.paymentStatus, ["PENDING", "PAID"]))).limit(1);
      if (!activeSibling) await tx.update(bookingOrders).set({ paymentStatus: "CANCELLED", updatedAt: now })
        .where(and(eq(bookingOrders.id, booking.checkoutOrderId), eq(bookingOrders.paymentStatus, "PENDING")));
    }
    if (releasedUnits.length) await recordAudit(tx, {
      actor, action: "inventory.private_unit_released", entityType: "booking", entityId: bookingId,
      before: { unitIds: releasedUnits.map((item) => item.unitId) }, after: { released: true }, reason: `Paystack verified: ${note}`,
    });
    await recordAudit(tx, {
      actor, action: "booking.pending_checkout_hold_released", entityType: "booking", entityId: bookingId,
      before: { paymentStatus: booking.paymentStatus, accommodationStatus: booking.accommodationStatus, activeHoldCount: activeHolds.length },
      after: { paymentStatus: after.paymentStatus, accommodationStatus: after.accommodationStatus, releasedHoldCount: activeHolds.length },
      reason: `Administrator verified Paystack outcome: ${note}`,
    });
  });
}

/** Release every active pending checkout hold for one lodge after an administrator has verified Paystack. */
export async function releaseVerifiedPendingCheckoutHoldsForLodge(actor: Actor, lodgeId: string, providerNote: string) {
  const note = providerNote.trim();
  if (note.length < 5) throw new Error("Enter the Paystack result you verified before releasing these holds.");
  authorize(actor, "booking.cancel", { lodgeId });
  const db = getDb();
  const candidates = await db.selectDistinct({ bookingId: bookings.id })
    .from(inventoryHolds)
    .innerJoin(bookings, eq(bookings.id, inventoryHolds.bookingId))
    .innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
    .where(and(
      eq(accommodationCategories.lodgeId, lodgeId),
      eq(bookings.paymentStatus, "PENDING"),
      gt(inventoryHolds.expiresAt, new Date()),
    ));

  let released = 0;
  const skipped: Array<{ bookingId: string; reason: string }> = [];
  for (const { bookingId } of candidates) {
    try {
      await releaseVerifiedPendingCheckout(actor, bookingId, note);
      released++;
    } catch (error) {
      skipped.push({ bookingId, reason: error instanceof Error ? error.message : "Could not release this checkout." });
    }
  }
  return { released, skipped };
}

/** Record a manually completed Paystack refund and queue the customer email. */
export async function markBookingRefunded(actor: Actor, bookingId: string) {
  const db = getDb();
  const changed = await db.transaction(async (tx) => {
    const [row] = await tx.select({ booking: bookings, lodgeId: accommodationCategories.lodgeId }).from(bookings)
      .innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
      .where(eq(bookings.id, bookingId)).for("update").limit(1);
    if (!row) throw new Error("That booking could not be found.");
    authorize(actor, "payment.refund_record", { lodgeId: row.lodgeId });
    const { booking } = row;
    if (booking.paymentStatus === "REFUNDED" && booking.accommodationStatus === "CANCELLED") return false;
    if (booking.isComplimentary || booking.paymentStatus !== "PAID") throw new Error("Only a paid booking can be marked as refunded.");
    if (booking.accommodationStatus !== "CANCELLED") throw new Error("Cancel and release this booking before recording its refund.");

    const content = await bookingCancellationEmailMessage(booking.bookerName);
    const [after] = await tx.update(bookings).set({ paymentStatus: "REFUNDED", updatedAt: new Date() })
      .where(eq(bookings.id, bookingId)).returning();
    if (!after) throw new Error("The booking could not be updated.");
    await tx.insert(emailOutbox).values({
      dedupeKey: `booking-refund-confirmation:${booking.id}`,
      recipientEmail: booking.bookerEmail,
      subject: content.subject,
      textBody: content.text,
      htmlBody: content.html,
      attachments: content.attachments,
    }).onConflictDoNothing({ target: emailOutbox.dedupeKey });
    await recordAudit(tx, {
      actor,
      action: "payment.refund_recorded",
      entityType: "booking",
      entityId: bookingId,
      before: { paymentStatus: booking.paymentStatus, accommodationStatus: booking.accommodationStatus },
      after: { paymentStatus: after.paymentStatus, accommodationStatus: after.accommodationStatus },
      reason: "Manual Paystack refund recorded after release; customer notification queued.",
    });
    return true;
  });

  if (changed) {
    try { await processPendingEmails(5); }
    catch (error) { console.error("Could not process the refund notification email:", error); }
  }
}
