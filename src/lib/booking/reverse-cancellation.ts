import { and, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import { accommodationCategories, accommodationUnits, bedspaces, bookingOccupants, bookings, inventoryHolds, keyCustody, lodges, privateUnitAllocations, rooms } from "@/db/schema";
import { authorize, type Actor } from "@/lib/authz/authorize";
import { recordAudit } from "@/lib/audit";

export async function reverseBookingCancellation(actor: Actor, bookingId: string, reason: string) {
  const cleanReason = reason.trim();
  if (cleanReason.length < 5 || cleanReason.length > 500) throw new Error("Enter a reason between 5 and 500 characters.");
  return getDb().transaction(async (tx) => {
    const [row] = await tx.select({ booking: bookings, category: accommodationCategories, lodge: lodges }).from(bookings)
      .innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
      .innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId))
      .where(eq(bookings.id, bookingId)).for("update", { of: bookings }).limit(1);
    if (!row) throw new Error("Booking not found.");
    authorize(actor, "booking.cancel", { lodgeId: row.lodge.id });
    if (row.booking.accommodationStatus !== "CANCELLED" || row.booking.paymentStatus !== "PAID") throw new Error("Only cancelled bookings with Paid status can be restored. Resolve any refund first.");
    if (row.category.status !== "ACTIVE" || row.lodge.status !== "ACTIVE") throw new Error("The apartment and lodge must be active.");
    const keys = await tx.select({ id: keyCustody.id }).from(keyCustody).where(and(eq(keyCustody.bookingId, bookingId), eq(keyCustody.status, "ISSUED"))).limit(1);
    if (keys.length) throw new Error("Resolve issued keys before restoring this booking.");
    const occupants = await tx.select().from(bookingOccupants).where(eq(bookingOccupants.bookingId, bookingId)).orderBy(bookingOccupants.createdAt);
    if (!occupants.length || occupants.some((o) => o.bedspaceId || o.roomId || o.unitId)) throw new Error("Review existing guest allocations before restoring.");
    let unitId: string | null = null;
    const bedIds: string[] = [];
    if (row.category.mode === "PRIVATE") {
      const [previous] = await tx.select({ unitId: privateUnitAllocations.unitId }).from(privateUnitAllocations)
        .where(and(eq(privateUnitAllocations.bookingId, bookingId), eq(privateUnitAllocations.releaseReason, "booking cancelled")))
        .orderBy(desc(privateUnitAllocations.releasedAt)).limit(1);
      if (!previous) throw new Error("The original unit could not be identified.");
      const [unit] = await tx.select().from(accommodationUnits).where(and(eq(accommodationUnits.id, previous.unitId), eq(accommodationUnits.categoryId, row.category.id), eq(accommodationUnits.status, "ACTIVE"))).for("update").limit(1);
      if (!unit) throw new Error("The original unit is no longer active.");
      const assigned = await tx.select({ id: privateUnitAllocations.id }).from(privateUnitAllocations).where(and(eq(privateUnitAllocations.unitId, unit.id), isNull(privateUnitAllocations.releasedAt))).limit(1);
      const held = await tx.select({ id: inventoryHolds.id }).from(inventoryHolds).where(and(eq(inventoryHolds.unitId, unit.id), gt(inventoryHolds.expiresAt, new Date()))).limit(1);
      if (assigned.length || held.length) throw new Error("The original unit is no longer available.");
      unitId = unit.id;
      await tx.update(privateUnitAllocations).set({ releasedAt: null, releaseReason: null })
        .where(and(eq(privateUnitAllocations.bookingId, bookingId), eq(privateUnitAllocations.unitId, unitId)));
    } else {
      const candidates = await tx.select({ id: bedspaces.id, gender: rooms.genderRestriction }).from(bedspaces)
        .innerJoin(rooms, eq(rooms.id, bedspaces.roomId)).innerJoin(accommodationUnits, eq(accommodationUnits.id, rooms.unitId))
        .where(and(eq(accommodationUnits.categoryId, row.category.id), eq(accommodationUnits.status, "ACTIVE"), eq(rooms.status, "ACTIVE"), eq(bedspaces.status, "AVAILABLE")))
        .orderBy(bedspaces.id).for("update", { of: bedspaces });
      const ids = candidates.map((b) => b.id);
      const assigned = ids.length ? await tx.select({ id: bookingOccupants.bedspaceId }).from(bookingOccupants).where(inArray(bookingOccupants.bedspaceId, ids)) : [];
      const held = ids.length ? await tx.select({ id: inventoryHolds.bedspaceId }).from(inventoryHolds).where(and(inArray(inventoryHolds.bedspaceId, ids), gt(inventoryHolds.expiresAt, new Date()))) : [];
      const unavailable = new Set([...assigned, ...held].map((b) => b.id));
      for (const occupant of occupants) {
        const bed = candidates.find((b) => !unavailable.has(b.id) && (b.gender === "ANY" || b.gender === occupant.gender) && (row.category.genderRestriction === "ANY" || row.category.genderRestriction === occupant.gender));
        if (!bed) throw new Error("There are insufficient compatible bedspaces available.");
        bedIds.push(bed.id);
        unavailable.add(bed.id);
      }
    }
    for (const [index, occupant] of occupants.entries()) {
      await tx.update(bookingOccupants).set({ unitId, roomId: null, bedspaceId: bedIds[index] ?? null }).where(eq(bookingOccupants.id, occupant.id));
    }
    await tx.update(bookings).set({ accommodationStatus: "ALLOCATED", allocationStatus: "FULLY_ALLOCATED", updatedAt: new Date() }).where(eq(bookings.id, bookingId));
    await recordAudit(tx, { actor, action: "booking.cancellation_reversed", entityType: "booking", entityId: bookingId,
      before: { accommodationStatus: "CANCELLED", allocationStatus: row.booking.allocationStatus },
      after: { accommodationStatus: "ALLOCATED", allocationStatus: "FULLY_ALLOCATED", unitId, bedspaceIds: bedIds }, reason: cleanReason });
  });
}
