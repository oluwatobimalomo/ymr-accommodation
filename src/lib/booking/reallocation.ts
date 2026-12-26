import { and, desc, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getDb } from "@/db/client";
import { accommodationCategories, accommodationUnits, bedspaces, bookingBalancePayments, bookingOrders, bookingOccupants, bookings, inventoryHolds, keyCustody, lodges, privateUnitAllocations, reallocationHistory, rooms } from "@/db/schema";
import { recordAudit } from "@/lib/audit";
import { authorize, can, type Actor } from "@/lib/authz/authorize";
import { enqueueBookingEmails } from "@/lib/payments/confirm-payment";
import { processPendingEmails } from "@/lib/email/outbox";
import { listActiveCategoriesForLodge } from "@/lib/booking/queries";

export interface PaidReallocationCategoryChoice {
  categoryId: string;
  label: string;
  mode: "PRIVATE" | "SHARED";
  priceMinor: number;
  available: number;
  balanceDueMinor: number;
}

export async function getPaidAllocatedReallocationChoices(actor: Actor, bookingId: string): Promise<PaidReallocationCategoryChoice[]> {
  const db = getDb();
  const [row] = await db.select({ booking: bookings, category: accommodationCategories, lodge: lodges })
    .from(bookings).innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
    .innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId)).where(eq(bookings.id, bookingId)).limit(1);
  if (!row || row.booking.paymentStatus !== "PAID" || row.booking.isComplimentary || row.booking.allocationStatus !== "FULLY_ALLOCATED" || row.booking.accommodationStatus !== "ALLOCATED") return [];
  authorize(actor, "booking.reallocate", { lodgeId: row.lodge.id });
  const [previousPayments] = await db.select({ amount: sql<number>`coalesce(sum(${bookingBalancePayments.amountMinor}), 0)::int` }).from(bookingBalancePayments).where(eq(bookingBalancePayments.bookingId, bookingId));
  const alreadyPaidMinor = row.booking.amountMinor + Number(previousPayments?.amount ?? 0);
  const destinationLodges = await db.select({ id: lodges.id, name: lodges.name }).from(lodges)
    .where(and(eq(lodges.eventId, row.lodge.eventId), eq(lodges.status, "ACTIVE"))).orderBy(lodges.name);
  const permitted = destinationLodges.filter((lodge) => can(actor, "booking.reallocate", { lodgeId: lodge.id }));
  const listings = await Promise.all(permitted.map(async (lodge) => ({
    lodge, categories: await listActiveCategoriesForLodge(lodge.id, { sweepHolds: false }),
  })));
  return listings.flatMap(({ lodge, categories }) => categories.filter((category) => category.id !== row.booking.categoryId)
    .filter((category) => category.availableStock >= (category.mode === "PRIVATE" ? 1 : row.booking.occupantCount))
    .map((category) => {
      const replacementPrice = category.defaultPriceMinor * (category.pricingModel === "PER_PERSON" ? row.booking.occupantCount : 1);
      return { categoryId: category.id, label: `${lodge.name} · ${category.name} · ${category.mode === "PRIVATE" ? `${category.availableStock} units` : `${category.availableStock} bedspaces`} available`, mode: category.mode, priceMinor: replacementPrice, available: category.availableStock, balanceDueMinor: Math.max(0, replacementPrice - alreadyPaidMinor) };
    }));
}

/** Move a paid booking to an authorized apartment in the same event. */
export async function reallocatePaidBooking(actor: Actor, bookingId: string, targetCategoryId: string, reason: string) {
  const cleanReason = reason.trim();
  if (cleanReason.length < 5 || cleanReason.length > 500) throw new Error("Enter a reallocation reason between 5 and 500 characters.");
  if (!targetCategoryId) throw new Error("Choose a destination apartment.");
  const db = getDb();
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ booking: bookings, category: accommodationCategories, lodge: lodges })
      .from(bookings).innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
      .innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId)).where(eq(bookings.id, bookingId)).for("update").limit(1);
    if (!row) throw new Error("That booking could not be found.");
    authorize(actor, "booking.reallocate", { lodgeId: row.lodge.id });
    if (row.booking.paymentStatus !== "PAID" || row.booking.isComplimentary || row.booking.allocationStatus !== "FULLY_ALLOCATED") throw new Error("Only paid, fully allocated bookings can be moved with this action.");
    if (["CHECKED_IN", "CHECKED_OUT", "CANCELLED"].includes(row.booking.accommodationStatus)) throw new Error("This booking can no longer be reallocated.");
    if (targetCategoryId === row.booking.categoryId) throw new Error("Choose a different apartment.");
    const [destination] = await tx.select({ category: accommodationCategories, lodge: lodges }).from(accommodationCategories)
      .innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId))
      .where(and(eq(accommodationCategories.id, targetCategoryId), eq(lodges.eventId, row.lodge.eventId), eq(lodges.status, "ACTIVE"), eq(accommodationCategories.status, "ACTIVE"))).for("update").limit(1);
    if (!destination) throw new Error("Choose an active apartment for the same event.");
    authorize(actor, "booking.reallocate", { lodgeId: destination.lodge.id });
    const targetCategory = destination.category;
    const occupants = await tx.select().from(bookingOccupants).where(eq(bookingOccupants.bookingId, bookingId)).orderBy(bookingOccupants.createdAt);
    if (!occupants.length || occupants.some((occupant) => !occupant.bedspaceId && !occupant.roomId && !occupant.unitId)) throw new Error("All guests must already have an allocation before the booking can be moved.");
    const key = await tx.select({ id: keyCustody.id }).from(keyCustody).where(and(eq(keyCustody.bookingId, bookingId), eq(keyCustody.status, "ISSUED"))).limit(1);
    if (key.length) throw new Error("Return or report all issued keys before changing the apartment.");

    const replacementPrice = targetCategory.defaultPriceMinor * (targetCategory.pricingModel === "PER_PERSON" ? row.booking.occupantCount : 1);
    const [previousPayments] = await tx.select({ amount: sql<number>`coalesce(sum(${bookingBalancePayments.amountMinor}), 0)::int` }).from(bookingBalancePayments).where(eq(bookingBalancePayments.bookingId, bookingId));
    const balanceDueMinor = Math.max(0, replacementPrice - row.booking.amountMinor - Number(previousPayments?.amount ?? 0));
    let destinationIds: string[] = [];
    let privateUnitId: string | null = null;
    if (targetCategory.mode === "PRIVATE") {
      const units = await tx.select({ id: accommodationUnits.id }).from(accommodationUnits).where(and(eq(accommodationUnits.categoryId, targetCategory.id), eq(accommodationUnits.status, "ACTIVE"))).orderBy(accommodationUnits.id).for("update");
      const ids = units.map((unit) => unit.id);
      const [assigned, held] = ids.length ? await Promise.all([
        tx.select({ id: privateUnitAllocations.unitId }).from(privateUnitAllocations).where(and(inArray(privateUnitAllocations.unitId, ids), isNull(privateUnitAllocations.releasedAt))),
        tx.select({ id: inventoryHolds.unitId }).from(inventoryHolds).where(and(inArray(inventoryHolds.unitId, ids), gt(inventoryHolds.expiresAt, new Date()))),
      ]) : [[], []];
      const unavailable = new Set([...assigned.map((item) => item.id), ...held.map((item) => item.id)]);
      privateUnitId = ids.find((id) => !unavailable.has(id)) ?? null;
      if (!privateUnitId) throw new Error("No private unit is still available. Refresh and choose another apartment.");
    } else {
      const candidates = await tx.select({ id: bedspaces.id, genderRestriction: accommodationCategories.genderRestriction, roomGender: rooms.genderRestriction })
        .from(bedspaces).innerJoin(rooms, eq(rooms.id, bedspaces.roomId)).innerJoin(accommodationUnits, eq(accommodationUnits.id, rooms.unitId))
        .innerJoin(accommodationCategories, eq(accommodationCategories.id, accommodationUnits.categoryId))
        .where(and(eq(accommodationCategories.id, targetCategory.id), eq(accommodationUnits.status, "ACTIVE"), eq(rooms.status, "ACTIVE"), eq(bedspaces.status, "AVAILABLE")))
        .orderBy(rooms.name, bedspaces.letter).for("update");
      const ids = candidates.map((item) => item.id);
      const [assigned, held] = ids.length ? await Promise.all([
        tx.select({ id: bookingOccupants.bedspaceId }).from(bookingOccupants).where(inArray(bookingOccupants.bedspaceId, ids)),
        tx.select({ id: inventoryHolds.bedspaceId }).from(inventoryHolds).where(and(inArray(inventoryHolds.bedspaceId, ids), gt(inventoryHolds.expiresAt, new Date()))),
      ]) : [[], []];
      const unavailable = new Set([...assigned.map((item) => item.id), ...held.map((item) => item.id)]);
      const free = candidates.filter((item) => !unavailable.has(item.id));
      const picked = new Set<string>();
      for (const occupant of occupants) {
        const bed = free.find((item) => !picked.has(item.id) && [item.genderRestriction, item.roomGender].every((restriction) => restriction === "ANY" || restriction === occupant.gender));
        if (!bed) throw new Error("There are not enough compatible available bedspaces for every guest in this booking.");
        picked.add(bed.id);
      }
      destinationIds = [...picked];
    }

    const oldPrivate = await tx.update(privateUnitAllocations).set({ releasedAt: new Date(), releaseReason: cleanReason })
      .where(and(eq(privateUnitAllocations.bookingId, bookingId), isNull(privateUnitAllocations.releasedAt))).returning({ unitId: privateUnitAllocations.unitId });
    // The allocation trigger validates the booking's current category.
    await tx.update(bookings).set({ categoryId: targetCategory.id, updatedAt: new Date() }).where(eq(bookings.id, bookingId));
    if (privateUnitId) await tx.insert(privateUnitAllocations).values({ bookingId, unitId: privateUnitId })
      .onConflictDoUpdate({ target: [privateUnitAllocations.bookingId, privateUnitAllocations.unitId], set: { releasedAt: null, releaseReason: null } });
    for (let index = 0; index < occupants.length; index += 1) {
      const occupant = occupants[index]!;
      await tx.update(bookingOccupants).set(targetCategory.mode === "PRIVATE"
        ? { bedspaceId: null, roomId: null, unitId: privateUnitId }
        : { bedspaceId: destinationIds[index]!, roomId: null, unitId: null }).where(eq(bookingOccupants.id, occupant.id));
    }
    await recordAudit(tx, { actor, action: "booking.reallocated_to_apartment", entityType: "booking", entityId: bookingId,
      before: { categoryId: row.booking.categoryId, categoryName: row.category.name, amountPaidMinor: row.booking.amountMinor },
      after: { categoryId: targetCategory.id, categoryName: targetCategory.name, replacementPriceMinor: replacementPrice, balanceDueMinor, targetUnitId: privateUnitId, targetBedspaceIds: destinationIds, releasedPrivateUnits: oldPrivate.map((item) => item.unitId) },
      reason: cleanReason });
    return { balanceDueMinor, replacementPriceMinor: replacementPrice };
  });
}

export interface ReallocationChoice {
  bedspaceId: string;
  label: string;
}

export interface PaidAllocationChoice {
  targetId: string;
  targetType: "BEDSPACE" | "UNIT";
  label: string;
}

/** Destinations for a paid guest whose original checkout hold has expired. */
export async function getPaidUnallocatedChoices(actor: Actor, bookingId: string, occupantId: string): Promise<PaidAllocationChoice[]> {
  const db = getDb();
  const [row] = await db.select({ booking: bookings, occupant: bookingOccupants, category: accommodationCategories, lodge: lodges })
    .from(bookings)
    .innerJoin(bookingOccupants, and(eq(bookingOccupants.bookingId, bookings.id), eq(bookingOccupants.id, occupantId)))
    .innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
    .innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId))
    .where(eq(bookings.id, bookingId)).limit(1);
  if (!row || row.booking.paymentStatus !== "PAID" || row.booking.accommodationStatus === "CHECKED_OUT" || row.booking.accommodationStatus === "CANCELLED") return [];
  authorize(actor, "booking.reallocate", { lodgeId: row.lodge.id });
  if (row.occupant.bedspaceId || row.occupant.roomId || row.occupant.unitId) return [];

  if (row.category.mode === "SHARED") {
    const candidates = await db.select({ id: bedspaces.id, letter: bedspaces.letter, roomName: rooms.name, categoryName: accommodationCategories.name, lodgeId: lodges.id, lodgeName: lodges.name, roomGender: rooms.genderRestriction, categoryGender: accommodationCategories.genderRestriction })
      .from(bedspaces).innerJoin(rooms, eq(rooms.id, bedspaces.roomId)).innerJoin(accommodationUnits, eq(accommodationUnits.id, rooms.unitId))
      .innerJoin(accommodationCategories, eq(accommodationCategories.id, accommodationUnits.categoryId)).innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId))
      .where(and(eq(lodges.eventId, row.lodge.eventId), eq(accommodationCategories.mode, "SHARED"), eq(accommodationCategories.status, "ACTIVE"), eq(accommodationUnits.status, "ACTIVE"), eq(rooms.status, "ACTIVE"), eq(bedspaces.status, "AVAILABLE")))
      .orderBy(accommodationCategories.name, accommodationUnits.name, rooms.name, bedspaces.letter);
    const ids = candidates.map((item) => item.id);
    if (!ids.length) return [];
    const [assigned, held] = await Promise.all([
      db.select({ id: bookingOccupants.bedspaceId }).from(bookingOccupants).where(inArray(bookingOccupants.bedspaceId, ids)),
      db.select({ id: inventoryHolds.bedspaceId }).from(inventoryHolds).where(and(inArray(inventoryHolds.bedspaceId, ids), gt(inventoryHolds.expiresAt, new Date()))),
    ]);
    const unavailable = new Set([...assigned.map((item) => item.id), ...held.map((item) => item.id)]);
    return candidates.filter((item) => !unavailable.has(item.id))
      .filter((item) => [item.roomGender, item.categoryGender].every((restriction) => restriction === "ANY" || restriction === row.occupant.gender))
      .filter((item) => actor.globalPermissions.has("booking.reallocate") || actor.lodgeIds.has(item.lodgeId))
      .map((item) => ({ targetId: item.id, targetType: "BEDSPACE", label: `${item.lodgeName} · ${item.categoryName} · ${item.roomName} · Bedspace ${item.letter}` }));
  }

  const candidates = await db.select({ id: accommodationUnits.id, unitName: accommodationUnits.name, categoryName: accommodationCategories.name, lodgeId: lodges.id, lodgeName: lodges.name })
    .from(accommodationUnits).innerJoin(accommodationCategories, eq(accommodationCategories.id, accommodationUnits.categoryId)).innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId))
    .where(and(eq(lodges.eventId, row.lodge.eventId), eq(accommodationCategories.mode, "PRIVATE"), eq(accommodationCategories.status, "ACTIVE"), eq(accommodationUnits.status, "ACTIVE")))
    .orderBy(accommodationCategories.name, accommodationUnits.name);
  const ids = candidates.map((item) => item.id);
  if (!ids.length) return [];
  const [allocated, held] = await Promise.all([
    db.select({ id: privateUnitAllocations.unitId }).from(privateUnitAllocations).where(and(inArray(privateUnitAllocations.unitId, ids), isNull(privateUnitAllocations.releasedAt))),
    db.select({ id: inventoryHolds.unitId }).from(inventoryHolds).where(and(inArray(inventoryHolds.unitId, ids), gt(inventoryHolds.expiresAt, new Date()))),
  ]);
  const unavailable = new Set([...allocated.map((item) => item.id), ...held.map((item) => item.id)]);
  return candidates.filter((item) => !unavailable.has(item.id)).filter((item) => actor.globalPermissions.has("booking.reallocate") || actor.lodgeIds.has(item.lodgeId))
    .map((item) => ({ targetId: item.id, targetType: "UNIT", label: `${item.lodgeName} · ${item.categoryName} · ${item.unitName}` }));
}

/** Atomically assign one paid, unallocated occupant to compatible inventory anywhere in the same lodge. */
export async function allocatePaidUnallocatedOccupant(actor: Actor, bookingId: string, occupantId: string, targetId: string, targetType: "BEDSPACE" | "UNIT", reason: string) {
  const cleanReason = reason.trim();
  if (cleanReason.length < 5 || cleanReason.length > 500) throw new Error("Enter an allocation reason between 5 and 500 characters.");
  const db = getDb();
  const shouldDeliverConfirmation = await db.transaction(async (tx) => {
    const [row] = await tx.select({ booking: bookings, occupant: bookingOccupants, category: accommodationCategories, lodge: lodges })
      .from(bookings).innerJoin(bookingOccupants, and(eq(bookingOccupants.bookingId, bookings.id), eq(bookingOccupants.id, occupantId)))
      .innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId)).innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId))
      .where(eq(bookings.id, bookingId)).for("update").limit(1);
    if (!row) throw new Error("That booking occupant could not be found.");
    authorize(actor, "booking.reallocate", { lodgeId: row.lodge.id });
    if (row.booking.paymentStatus !== "PAID") throw new Error("Only a paid booking can be allocated here.");
    if (["CHECKED_OUT", "CANCELLED"].includes(row.booking.accommodationStatus)) throw new Error("This booking can no longer be allocated.");
    if (row.occupant.bedspaceId || row.occupant.roomId || row.occupant.unitId) throw new Error("This guest is already allocated.");

    let assignment: { bedspaceId?: string; unitId?: string };
    let destinationLabel: string;
    if (targetType === "BEDSPACE" && row.category.mode === "SHARED") {
      const [target] = await tx.select({ bedspace: bedspaces, room: rooms, unit: accommodationUnits, category: accommodationCategories, lodge: lodges })
        .from(bedspaces).innerJoin(rooms, eq(rooms.id, bedspaces.roomId)).innerJoin(accommodationUnits, eq(accommodationUnits.id, rooms.unitId))
        .innerJoin(accommodationCategories, eq(accommodationCategories.id, accommodationUnits.categoryId)).innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId))
        .where(eq(bedspaces.id, targetId)).for("update").limit(1);
      if (!target || target.lodge.eventId !== row.lodge.eventId || target.category.mode !== "SHARED" || target.category.status !== "ACTIVE" || target.unit.status !== "ACTIVE" || target.room.status !== "ACTIVE" || target.bedspace.status !== "AVAILABLE") throw new Error("Choose an active available bedspace for this event.");
      authorize(actor, "booking.reallocate", { lodgeId: target.lodge.id });
      if ([target.room.genderRestriction, target.category.genderRestriction].some((restriction) => restriction !== "ANY" && restriction !== row.occupant.gender)) throw new Error("That bedspace does not match the guest’s gender restriction.");
      const [assigned] = await tx.select({ id: bookingOccupants.id }).from(bookingOccupants).where(eq(bookingOccupants.bedspaceId, targetId)).limit(1);
      const [held] = await tx.select({ id: inventoryHolds.id }).from(inventoryHolds).where(and(eq(inventoryHolds.bedspaceId, targetId), gt(inventoryHolds.expiresAt, new Date()))).limit(1);
      if (assigned || held) throw new Error("That bedspace has just become unavailable. Refresh and choose another.");
      assignment = { bedspaceId: targetId };
      destinationLabel = `${target.category.name} · ${target.unit.name} · ${target.room.name} · Bedspace ${target.bedspace.letter}`;
    } else if (targetType === "UNIT" && row.category.mode === "PRIVATE") {
      const [target] = await tx.select({ unit: accommodationUnits, category: accommodationCategories, lodge: lodges }).from(accommodationUnits)
        .innerJoin(accommodationCategories, eq(accommodationCategories.id, accommodationUnits.categoryId)).innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId))
        .where(eq(accommodationUnits.id, targetId)).for("update").limit(1);
      if (!target || target.lodge.eventId !== row.lodge.eventId || target.category.mode !== "PRIVATE" || target.category.status !== "ACTIVE" || target.unit.status !== "ACTIVE") throw new Error("Choose an active private apartment for this event.");
      authorize(actor, "booking.reallocate", { lodgeId: target.lodge.id });
      const [assigned] = await tx.select({ id: privateUnitAllocations.id }).from(privateUnitAllocations).where(and(eq(privateUnitAllocations.unitId, targetId), isNull(privateUnitAllocations.releasedAt))).limit(1);
      const [held] = await tx.select({ id: inventoryHolds.id }).from(inventoryHolds).where(and(eq(inventoryHolds.unitId, targetId), gt(inventoryHolds.expiresAt, new Date()))).limit(1);
      if (assigned || held) throw new Error("That apartment has just become unavailable. Refresh and choose another.");
      assignment = { unitId: targetId };
      destinationLabel = `${target.category.name} · ${target.unit.name}`;
    } else {
      throw new Error("Choose a destination that matches this booking’s accommodation type.");
    }

    await tx.update(bookingOccupants).set(assignment).where(and(eq(bookingOccupants.id, occupantId), isNull(bookingOccupants.bedspaceId), isNull(bookingOccupants.roomId), isNull(bookingOccupants.unitId)));
    const allOccupants = await tx.select({ bedspaceId: bookingOccupants.bedspaceId, roomId: bookingOccupants.roomId, unitId: bookingOccupants.unitId }).from(bookingOccupants).where(eq(bookingOccupants.bookingId, bookingId));
    const fullyAllocated = allOccupants.length > 0 && allOccupants.every((item) => item.bedspaceId || item.roomId || item.unitId);
    await tx.update(bookings).set({ accommodationStatus: "ALLOCATED", allocationStatus: fullyAllocated ? "FULLY_ALLOCATED" : "PARTIALLY_ALLOCATED", updatedAt: new Date() }).where(eq(bookings.id, bookingId));
    await recordAudit(tx, { actor, action: "booking.allocated_after_payment", entityType: "booking_occupant", entityId: occupantId,
      before: { bedspaceId: null, roomId: null, unitId: null }, after: { ...assignment, destinationLabel }, reason: cleanReason });
    if (!fullyAllocated) return false;

    if (row.booking.checkoutOrderId) {
      const [order] = await tx.select().from(bookingOrders).where(eq(bookingOrders.id, row.booking.checkoutOrderId)).for("update").limit(1);
      if (!order || order.paymentStatus !== "PAID") return false;
      const orderBookings = await tx.select().from(bookings).where(eq(bookings.checkoutOrderId, order.id));
      if (!orderBookings.length || !orderBookings.every((item) => item.paymentStatus === "PAID" && item.allocationStatus === "FULLY_ALLOCATED")) return false;
      await enqueueBookingEmails(tx, {
        dedupeBase: order.id, reference: order.reference, recipientName: order.bookerName, recipientEmail: order.bookerEmail,
        bookerName: order.bookerName, amountMinor: order.amountMinor, subtotalMinor: order.subtotalMinor,
        discountMinor: order.discountMinor, couponCode: order.couponCode ?? undefined,
        bookingIds: orderBookings.map((item) => item.id),
        gift: order.giftRecipientName ? { name: order.giftRecipientName, email: order.giftRecipientEmail ?? "" } : undefined,
        isComplimentary: order.isComplimentary,
      });
      return true;
    }

    await enqueueBookingEmails(tx, {
      dedupeBase: row.booking.id, reference: row.booking.reference, recipientName: row.booking.bookerName,
      recipientEmail: row.booking.bookerEmail, bookerName: row.booking.bookerName, amountMinor: row.booking.amountMinor,
      couponCode: row.booking.couponCode ?? undefined, subtotalMinor: row.booking.amountMinor + row.booking.discountMinor,
      discountMinor: row.booking.discountMinor, bookingIds: [row.booking.id], isComplimentary: row.booking.isComplimentary,
    });
    return true;
  });
  if (shouldDeliverConfirmation) {
    try { await processPendingEmails(2); } catch (error) { console.error("Could not send the booking confirmation after allocation:", error); }
  }
}

export async function listReallocationHistory(actor: Actor, bookingId: string) {
  const db = getDb();
  const [scope] = await db.select({ lodgeId: accommodationCategories.lodgeId }).from(bookings)
    .innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
    .where(eq(bookings.id, bookingId)).limit(1);
  if (!scope) return [];
  authorize(actor, "booking.read", { lodgeId: scope.lodgeId });
  const fromBedspace = alias(bedspaces, "from_bedspace");
  const toBedspace = alias(bedspaces, "to_bedspace");
  const fromRoom = alias(rooms, "from_room");
  const toRoom = alias(rooms, "to_room");
  return db.select({ id: reallocationHistory.id, occupantName: bookingOccupants.name, reason: reallocationHistory.reason, movedAt: reallocationHistory.movedAt,
    fromLabel: fromRoom.name, fromLetter: fromBedspace.letter, toLabel: toRoom.name, toLetter: toBedspace.letter })
    .from(reallocationHistory)
    .innerJoin(bookingOccupants, eq(bookingOccupants.id, reallocationHistory.occupantId))
    .innerJoin(fromBedspace, eq(fromBedspace.id, reallocationHistory.fromBedspaceId))
    .innerJoin(fromRoom, eq(fromRoom.id, fromBedspace.roomId))
    .innerJoin(toBedspace, eq(toBedspace.id, reallocationHistory.toBedspaceId))
    .innerJoin(toRoom, eq(toRoom.id, toBedspace.roomId))
    .where(eq(reallocationHistory.bookingId, bookingId))
    .orderBy(desc(reallocationHistory.movedAt));
}

/** Only offer empty, active beds in the same shared category to preserve the paid booking terms. */
export async function getOccupantReallocationChoices(actor: Actor, bookingId: string, occupantId: string): Promise<ReallocationChoice[]> {
  const db = getDb();
  const [row] = await db.select({ booking: bookings, occupant: bookingOccupants, lodgeId: accommodationCategories.lodgeId, mode: accommodationCategories.mode })
    .from(bookings)
    .innerJoin(bookingOccupants, and(eq(bookingOccupants.bookingId, bookings.id), eq(bookingOccupants.id, occupantId)))
    .innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
    .where(eq(bookings.id, bookingId)).limit(1);
  if (!row) return [];
  authorize(actor, "booking.reallocate", { lodgeId: row.lodgeId });
  if (row.mode !== "SHARED" || row.booking.paymentStatus !== "PAID" || row.booking.accommodationStatus === "CHECKED_OUT") return [];

  const candidates = await db.select({ bedspaceId: bedspaces.id, letter: bedspaces.letter, roomName: rooms.name, roomGender: rooms.genderRestriction, categoryGender: accommodationCategories.genderRestriction })
    .from(bedspaces)
    .innerJoin(rooms, eq(rooms.id, bedspaces.roomId))
    .innerJoin(accommodationUnits, eq(accommodationUnits.id, rooms.unitId))
    .innerJoin(accommodationCategories, eq(accommodationCategories.id, accommodationUnits.categoryId))
    .innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId))
    .where(and(
      eq(accommodationCategories.id, row.booking.categoryId),
      eq(accommodationCategories.status, "ACTIVE"),
      eq(accommodationUnits.status, "ACTIVE"),
      eq(rooms.status, "ACTIVE"),
      eq(lodges.status, "ACTIVE"),
      eq(bedspaces.status, "AVAILABLE"),
    ))
    .orderBy(rooms.name, bedspaces.letter);
  const ids = candidates.map((candidate) => candidate.bedspaceId).filter((id) => id !== row.occupant.bedspaceId);
  if (!ids.length) return [];
  const [assignments, holds] = await Promise.all([
    db.select({ id: bookingOccupants.bedspaceId }).from(bookingOccupants).where(and(inArray(bookingOccupants.bedspaceId, ids), ne(bookingOccupants.id, occupantId))),
    db.select({ id: inventoryHolds.bedspaceId }).from(inventoryHolds).where(and(inArray(inventoryHolds.bedspaceId, ids), gt(inventoryHolds.expiresAt, new Date()))),
  ]);
  const unavailable = new Set([...assignments.map((item) => item.id), ...holds.map((item) => item.id)]);
  return candidates
    .filter((candidate) => candidate.bedspaceId !== row.occupant.bedspaceId && !unavailable.has(candidate.bedspaceId))
    .filter((candidate) => [candidate.roomGender, candidate.categoryGender].every((restriction) => restriction === "ANY" || restriction === row.occupant.gender))
    .map(({ bedspaceId, letter, roomName }) => ({ bedspaceId, label: `${roomName} · Bedspace ${letter}` }));
}

/** Atomically move one paid guest; inventory locking and the unique assignment index are both retained as safeguards. */
export async function reallocateOccupant(actor: Actor, bookingId: string, occupantId: string, targetBedspaceId: string, reason: string) {
  const cleanReason = reason.trim();
  if (cleanReason.length < 5 || cleanReason.length > 500) throw new Error("Enter a reallocation reason between 5 and 500 characters.");
  if (!targetBedspaceId) throw new Error("Choose a destination bedspace.");
  const db = getDb();
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ booking: bookings, occupant: bookingOccupants, lodgeId: accommodationCategories.lodgeId, mode: accommodationCategories.mode })
      .from(bookings)
      .innerJoin(bookingOccupants, and(eq(bookingOccupants.bookingId, bookings.id), eq(bookingOccupants.id, occupantId)))
      .innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
      .where(eq(bookings.id, bookingId)).for("update").limit(1);
    if (!row) throw new Error("That booking occupant could not be found.");
    authorize(actor, "booking.reallocate", { lodgeId: row.lodgeId });
    if (row.mode !== "SHARED") throw new Error("This reallocation flow is for shared bedspaces.");
    if (row.booking.paymentStatus !== "PAID") throw new Error("Only a paid booking can be reallocated.");
    if (row.booking.accommodationStatus === "CHECKED_OUT") throw new Error("This booking can no longer be reallocated.");
    if (row.occupant.bedspaceId && targetBedspaceId === row.occupant.bedspaceId) throw new Error("Choose a different bedspace.");

    const activeKey = await tx.select({ id: keyCustody.id }).from(keyCustody)
      .where(and(eq(keyCustody.occupantId, occupantId), eq(keyCustody.status, "ISSUED"))).limit(1);
    if (activeKey.length) throw new Error("Return or report the occupant’s issued key before changing their bedspace.");

    const lockIds = row.occupant.bedspaceId ? [row.occupant.bedspaceId, targetBedspaceId] : [targetBedspaceId];
    const lockedBeds = await tx.select({ id: bedspaces.id }).from(bedspaces)
      .where(inArray(bedspaces.id, lockIds))
      .orderBy(bedspaces.id).for("update");
    if (lockedBeds.length !== lockIds.length) throw new Error("The current or destination bedspace could not be found.");

    const [target] = await tx.select({ bedspace: bedspaces, room: rooms, unit: accommodationUnits, category: accommodationCategories, lodge: lodges })
      .from(bedspaces)
      .innerJoin(rooms, eq(rooms.id, bedspaces.roomId))
      .innerJoin(accommodationUnits, eq(accommodationUnits.id, rooms.unitId))
      .innerJoin(accommodationCategories, eq(accommodationCategories.id, accommodationUnits.categoryId))
      .innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId))
      .where(eq(bedspaces.id, targetBedspaceId)).limit(1);
    if (!target || target.category.id !== row.booking.categoryId || target.category.status !== "ACTIVE" || target.unit.status !== "ACTIVE" || target.room.status !== "ACTIVE" || target.lodge.status !== "ACTIVE") {
      throw new Error("Choose an active bedspace in this booking’s accommodation category.");
    }
    if (target.bedspace.status !== "AVAILABLE") throw new Error("That bedspace is not available.");
    const gender = row.occupant.gender;
    for (const restriction of [target.category.genderRestriction, target.room.genderRestriction]) {
      if (restriction !== "ANY" && restriction !== gender) throw new Error("The destination bedspace does not match the occupant’s gender restriction.");
    }
    const [assignment] = await tx.select({ id: bookingOccupants.id }).from(bookingOccupants)
      .where(eq(bookingOccupants.bedspaceId, targetBedspaceId)).limit(1);
    if (assignment) throw new Error("That bedspace has already been assigned. Refresh and choose another.");
    const [hold] = await tx.select({ id: inventoryHolds.id }).from(inventoryHolds)
      .where(and(eq(inventoryHolds.bedspaceId, targetBedspaceId), gt(inventoryHolds.expiresAt, new Date()))).limit(1);
    if (hold) throw new Error("That bedspace is temporarily reserved. Choose another.");

    const fromBedspaceId = row.occupant.bedspaceId;
    const [after] = await tx.update(bookingOccupants).set({ bedspaceId: targetBedspaceId, roomId: null, unitId: null })
      .where(fromBedspaceId
        ? and(eq(bookingOccupants.id, occupantId), eq(bookingOccupants.bedspaceId, fromBedspaceId))
        : and(eq(bookingOccupants.id, occupantId), isNull(bookingOccupants.bedspaceId))).returning();
    if (!after) throw new Error("The occupant’s allocation changed. Refresh and try again.");
    const [history] = fromBedspaceId
      ? await tx.insert(reallocationHistory).values({ bookingId, occupantId, fromBedspaceId, toBedspaceId: targetBedspaceId, reason: cleanReason, movedBy: actor.userId }).returning()
      : [null];
    const allOccupants = await tx.select({ bedspaceId: bookingOccupants.bedspaceId }).from(bookingOccupants).where(eq(bookingOccupants.bookingId, bookingId));
    if (allOccupants.length && allOccupants.every((item) => item.bedspaceId)) {
      await tx.update(bookings).set({ accommodationStatus: "ALLOCATED", allocationStatus: "FULLY_ALLOCATED", updatedAt: new Date() }).where(eq(bookings.id, bookingId));
    }
    await recordAudit(tx, {
      actor,
      action: fromBedspaceId ? "booking.reallocated" : "booking.allocated_after_payment",
      entityType: "booking_occupant",
      entityId: occupantId,
      before: { bedspaceId: fromBedspaceId },
      after: { bedspaceId: targetBedspaceId, historyId: history?.id ?? null },
      reason: cleanReason,
    });
    return history;
  });
}
