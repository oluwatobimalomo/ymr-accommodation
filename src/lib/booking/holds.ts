import { and, eq, gt, inArray, isNull, isNotNull, lt, ne, or } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { getDb } from "@/db/client";
import { accommodationUnits, bedspaces, bookingOccupants, bookings, inventoryHolds, privateBookingInvites, privateUnitAllocations, rooms } from "@/db/schema";
import { recordAudit } from "@/lib/audit";

export class InventoryUnavailableError extends Error {
  constructor(message = "This bedspace was just booked by another participant. Please choose another available space.") {
    super(message);
    this.name = "InventoryUnavailableError";
  }
}

export interface HoldSweepResult {
  expiredHoldsRemoved: number;
  bookingsExpired: number;
  staleAllocationsReleased: number;
}

// Give Paystack a short settlement/callback grace period after checkout. The
// maintenance job verifies expired attempts during this window before this
// sweep releases their inventory.
export const PAYMENT_SETTLEMENT_GRACE_MS = 5 * 60_000;

async function releaseUnpaidBookingInventory(
  tx: DbOrTx,
  booking: typeof bookings.$inferSelect,
  reason: string,
  cancelPending: boolean,
) {
  // A paid booking keeps its unit until staff cancel/release it. Completed
  // guest operations are also never changed by automatic hold cleanup.
  if (booking.accommodationStatus === "CHECKED_IN" || booking.accommodationStatus === "CHECKED_OUT") return false;
  if (booking.paymentStatus === "PAID" && booking.accommodationStatus !== "CANCELLED") return false;

  const now = new Date();
  const nextPaymentStatus = cancelPending && booking.paymentStatus === "FAILED"
    ? "CANCELLED"
    : booking.paymentStatus;
  const [updated] = await tx.update(bookings).set({
    paymentStatus: nextPaymentStatus,
    accommodationStatus: "CANCELLED",
    allocationStatus: "NOT_ALLOCATED",
    updatedAt: now,
  }).where(eq(bookings.id, booking.id)).returning({ id: bookings.id });
  if (!updated) return false;

  const released = await tx.update(privateUnitAllocations)
    .set({ releasedAt: now, releaseReason: reason })
    .where(and(eq(privateUnitAllocations.bookingId, booking.id), isNull(privateUnitAllocations.releasedAt)))
    .returning({ unitId: privateUnitAllocations.unitId });
  await tx.update(bookingOccupants)
    .set({ bedspaceId: null, roomId: null, unitId: null })
    .where(eq(bookingOccupants.bookingId, booking.id));
  // If one bedspace in a multi-person checkout expired, release every hold
  // for that booking so its other spaces don't remain stranded until later.
  const inviteHolds = await tx.select().from(inventoryHolds).where(and(eq(inventoryHolds.bookingId, booking.id), isNotNull(inventoryHolds.bookingInviteId)));
  for (const hold of inviteHolds) {
    const [invite] = hold.bookingInviteId ? await tx.select().from(privateBookingInvites).where(eq(privateBookingInvites.id, hold.bookingInviteId)).limit(1) : [];
    if (invite?.status === "ACTIVE" && invite.expiresAt > now) {
      await tx.update(inventoryHolds).set({ bookingId: null, expiresAt: invite.expiresAt }).where(eq(inventoryHolds.id, hold.id));
    } else {
      await tx.delete(inventoryHolds).where(eq(inventoryHolds.id, hold.id));
    }
  }
  await tx.delete(inventoryHolds).where(and(eq(inventoryHolds.bookingId, booking.id), isNull(inventoryHolds.bookingInviteId)));

  if (released.length) {
    await recordAudit(tx, {
      actor: null,
      action: "inventory.private_unit_released",
      entityType: "booking",
      entityId: booking.id,
      before: { unitIds: released.map((row) => row.unitId) },
      after: { released: true },
      reason,
    });
  }
  await recordAudit(tx, {
    actor: null,
    action: "booking.hold_expired",
    entityType: "booking",
    entityId: booking.id,
    before: { paymentStatus: booking.paymentStatus, accommodationStatus: booking.accommodationStatus },
    after: { paymentStatus: nextPaymentStatus, accommodationStatus: "CANCELLED" },
    reason,
  });
  return true;
}

/**
 * Expire checkout reservations and repair orphaned claims. Call from booking
 * transactions, availability reads, and the authenticated periodic cleanup.
 * Paid bookings retain allocations. A pending Paystack attempt is never
 * released here: only the payment reconciler may mark a verified failed or
 * abandoned attempt FAILED before inventory can be returned to sale.
 */
export async function sweepExpiredHolds(tx: DbOrTx, options: { repairStaleClaims?: boolean } = {}): Promise<HoldSweepResult> {
  const now = new Date();
  const releaseBefore = new Date(now.getTime() - PAYMENT_SETTLEMENT_GRACE_MS);
  const expired = await tx.select().from(inventoryHolds).where(or(
    and(lt(inventoryHolds.expiresAt, now), or(isNull(inventoryHolds.bookingInviteId), isNotNull(inventoryHolds.bookingId))),
    and(lt(inventoryHolds.expiresAt, now), isNotNull(inventoryHolds.bookingInviteId), isNull(inventoryHolds.bookingId)),
  )).limit(250);
  const expiredBookingIds = [...new Set(expired.map((hold) => hold.bookingId).filter((id): id is string => id !== null))];
  let bookingsExpired = 0;
  let staleAllocationsReleased = 0;

  if (expiredBookingIds.length) {
    const expiredBookings = await tx.select().from(bookings).where(inArray(bookings.id, expiredBookingIds)).for("update");
    const pendingIds = expiredBookings.filter((booking) => booking.paymentStatus === "PENDING").map((booking) => booking.id);
    if (pendingIds.length) {
      // Keep these claims visible to every availability query while Paystack
      // may still settle the attempt. The reconciler will extend or release
      // them only after checking the provider's status.
      await tx.update(inventoryHolds).set({ expiresAt: new Date(now.getTime() + PAYMENT_SETTLEMENT_GRACE_MS) })
        .where(inArray(inventoryHolds.bookingId, pendingIds));
    }
    for (const booking of expiredBookings) {
      if (booking.paymentStatus !== "PENDING" && await releaseUnpaidBookingInventory(tx, booking, "verified checkout payment failed or was abandoned", true)) bookingsExpired++;
    }
  }

  if (options.repairStaleClaims) {
    // This wider orphan scan runs in the scheduled maintenance job only. Doing
    // it on every public lodge render or booking hold made normal requests pay
    // for a database-wide repair, with a sequential lookup for each stale row.
    const staleUnitClaims = await tx.select({ bookingId: privateUnitAllocations.bookingId })
      .from(privateUnitAllocations)
      .innerJoin(bookings, eq(bookings.id, privateUnitAllocations.bookingId))
      .where(and(
        isNull(privateUnitAllocations.releasedAt),
        or(ne(bookings.paymentStatus, "PAID"), eq(bookings.accommodationStatus, "CANCELLED")),
      ))
      .limit(250);
    const staleBedspaceClaims = await tx.select({ bookingId: bookingOccupants.bookingId })
      .from(bookingOccupants)
      .innerJoin(bookings, eq(bookings.id, bookingOccupants.bookingId))
      .where(and(
        isNotNull(bookingOccupants.bedspaceId),
        or(ne(bookings.paymentStatus, "PAID"), eq(bookings.accommodationStatus, "CANCELLED")),
      ))
      .limit(250);
    const staleBookingIds = [...new Set([...staleUnitClaims, ...staleBedspaceClaims].map((row) => row.bookingId))];
    for (const bookingId of staleBookingIds) {
      const [booking] = await tx.select().from(bookings).where(eq(bookings.id, bookingId)).for("update").limit(1);
      if (!booking || booking.accommodationStatus === "CHECKED_IN" || booking.accommodationStatus === "CHECKED_OUT") continue;
      // A PENDING booking can only be cleared after the Paystack reconciler
      // verifies a terminal failure/abandonment and changes its state.
      if (booking.paymentStatus === "PENDING") continue;
      if (booking.paymentStatus === "PAID" && booking.accommodationStatus !== "CANCELLED") continue;
      const [activeHold] = await tx.select({ id: inventoryHolds.id }).from(inventoryHolds)
        // Preserve the callback grace window for attempts that expired moments
        // ago; the cron verifies those with Paystack before releasing inventory.
        .where(and(eq(inventoryHolds.bookingId, bookingId), gt(inventoryHolds.expiresAt, releaseBefore))).limit(1);
      if (activeHold) continue;
      if (await releaseUnpaidBookingInventory(tx, booking, "stale allocation without an active checkout hold", true)) staleAllocationsReleased++;
    }
  }

  if (expired.length) {
    const expiredInviteHolds = expired.filter((hold) => hold.bookingInviteId && !hold.bookingId);
    if (expiredInviteHolds.length) {
      await tx.update(privateBookingInvites).set({ status: "EXPIRED" }).where(and(inArray(privateBookingInvites.id, [...new Set(expiredInviteHolds.map((hold) => hold.bookingInviteId!))]), eq(privateBookingInvites.status, "ACTIVE")));
    }
    const unlinked = expired.filter((hold) => !hold.bookingId);
    if (unlinked.length) await tx.delete(inventoryHolds).where(inArray(inventoryHolds.id, unlinked.map((hold) => hold.id)));
  }
  return { expiredHoldsRemoved: expired.length, bookingsExpired, staleAllocationsReleased };
}

/**
 * Locks the target bedspace row, sweeps expired holds, and confirms the
 * bedspace is genuinely free (AVAILABLE status, no active hold, no existing
 * occupant) before inserting a new hold. The unique index on
 * inventory_holds(bedspace_id) is the hard backstop if two requests somehow
 * race past this check anyway — one insert will simply fail.
 */
export async function holdBedspace(tx: DbOrTx, bedspaceId: string, holdMinutes: number): Promise<string> {
  const [locked] = await tx
    .select()
    .from(bedspaces)
    .where(eq(bedspaces.id, bedspaceId))
    .for("update");
  if (!locked) throw new Error("That bedspace could not be found.");
  if (locked.status !== "AVAILABLE") {
    throw new InventoryUnavailableError(`This bedspace is currently ${locked.status.toLowerCase()}, not available.`);
  }

  await sweepExpiredHolds(tx);
  const [existingAssignment] = await tx
    .select({ id: bookingOccupants.id })
    .from(bookingOccupants)
    .where(eq(bookingOccupants.bedspaceId, bedspaceId))
    .limit(1);
  if (existingAssignment) throw new InventoryUnavailableError();

  const [existingHold] = await tx.select().from(inventoryHolds).where(eq(inventoryHolds.bedspaceId, bedspaceId));
  if (existingHold) throw new InventoryUnavailableError();

  try {
    const [hold] = await tx
      .insert(inventoryHolds)
      .values({ bedspaceId, expiresAt: new Date(Date.now() + holdMinutes * 60_000) })
      .returning();
    return hold!.id;
  } catch {
    // The unique index rejected a genuine race the check above missed.
    throw new InventoryUnavailableError();
  }
}

/** Same pattern as holdBedspace, for a whole private room with no bedspace breakdown. */
export async function holdRoom(tx: DbOrTx, roomId: string, holdMinutes: number): Promise<string> {
  const [locked] = await tx.select().from(rooms).where(eq(rooms.id, roomId)).for("update");
  if (!locked) throw new Error("That room could not be found.");
  if (locked.status !== "ACTIVE") throw new InventoryUnavailableError("This room is not currently available.");

  await sweepExpiredHolds(tx);
  const [existingHold] = await tx.select().from(inventoryHolds).where(eq(inventoryHolds.roomId, roomId));
  if (existingHold) throw new InventoryUnavailableError();

  try {
    const [hold] = await tx
      .insert(inventoryHolds)
      .values({ roomId, expiresAt: new Date(Date.now() + holdMinutes * 60_000) })
      .returning();
    return hold!.id;
  } catch {
    throw new InventoryUnavailableError();
  }
}

/**
 * Finds up to `count` currently free bedspaces among the given room ids,
 * for categories where the customer does not pick a specific bedspace.
 * Locks each candidate with SKIP LOCKED so two concurrent auto-allocations
 * never grab the same one. This is a simple first pass: it does not yet try
 * to keep a group together in a single room when several rooms have room
 * to spare — it fills rooms in order instead. Good enough to guarantee
 * correctness (no overselling); grouping quality can improve later without
 * changing the safety guarantee.
 */
export async function autoHoldBedspaces(
  tx: DbOrTx,
  roomIds: string[],
  count: number,
  holdMinutes: number,
  genders?: Array<"MALE" | "FEMALE" | "UNSPECIFIED">,
): Promise<string[]> {
  if (roomIds.length === 0) return [];
  await sweepExpiredHolds(tx);

  const heldIds = new Set(
    (await tx.select({ id: inventoryHolds.bedspaceId }).from(inventoryHolds).where(isNull(inventoryHolds.bookingId)))
      .map((r) => r.id)
      .filter((id): id is string => id !== null),
  );

  const candidates = await tx
    .select()
    .from(bedspaces)
    .where(and(eq(bedspaces.status, "AVAILABLE"), or(...roomIds.map((id) => eq(bedspaces.roomId, id)))))
    .orderBy(bedspaces.roomId, bedspaces.letter)
    .for("update", { skipLocked: true });

  const free = candidates.filter((b) => !heldIds.has(b.id));
  const roomRows = await tx.select({ id: rooms.id, genderRestriction: rooms.genderRestriction }).from(rooms).where(inArray(rooms.id, roomIds));
  const roomGender = new Map(roomRows.map((room) => [room.id, room.genderRestriction]));
  const chosen: typeof free = [];
  for (let i = 0; i < count; i++) {
    const gender = genders?.[i];
    const index = free.findIndex((bedspace) => {
      const restriction = roomGender.get(bedspace.roomId) ?? "ANY";
      return !gender || restriction === "ANY" || restriction === gender;
    });
    if (index < 0) {
      throw new InventoryUnavailableError(genders?.length ? "There are no available bedspaces that match the selected guest gender." : "Not enough space left in this category for the number of people requested.");
    }
    chosen.push(free.splice(index, 1)[0]!);
  }
  const holdIds: string[] = [];
  for (const bedspace of chosen) {
    try {
      const [hold] = await tx
        .insert(inventoryHolds)
        .values({ bedspaceId: bedspace.id, expiresAt: new Date(Date.now() + holdMinutes * 60_000) })
        .returning();
      holdIds.push(hold!.id);
    } catch {
      throw new InventoryUnavailableError();
    }
  }
  return holdIds;
}

/** Same pattern again, for a whole private unit (e.g. a chalet with no room breakdown). */
export async function holdUnit(tx: DbOrTx, unitId: string, holdMinutes: number): Promise<string> {
  const [locked] = await tx.select().from(accommodationUnits).where(eq(accommodationUnits.id, unitId)).for("update");
  if (!locked) throw new Error("That unit could not be found.");
  if (locked.status !== "ACTIVE") throw new InventoryUnavailableError("This unit is not currently available.");

  await sweepExpiredHolds(tx);
  const [allocation] = await tx
    .select({ id: privateUnitAllocations.id })
    .from(privateUnitAllocations)
    .where(and(eq(privateUnitAllocations.unitId, unitId), isNull(privateUnitAllocations.releasedAt)))
    .limit(1);
  if (allocation) throw new InventoryUnavailableError("This unit is already allocated to another booking.");
  const [existingHold] = await tx.select().from(inventoryHolds).where(eq(inventoryHolds.unitId, unitId));
  if (existingHold) throw new InventoryUnavailableError();

  try {
    const [hold] = await tx
      .insert(inventoryHolds)
      .values({ unitId, expiresAt: new Date(Date.now() + holdMinutes * 60_000) })
      .returning();
    return hold!.id;
  } catch {
    throw new InventoryUnavailableError();
  }
}

/** Auto-picks one available unit under the given category (private, system-allocates). */
export async function autoHoldUnit(tx: DbOrTx, unitIds: string[], holdMinutes: number): Promise<{ unitId: string; holdId: string }> {
  if (unitIds.length === 0) throw new InventoryUnavailableError("No units are configured for this category yet.");
  await sweepExpiredHolds(tx);

  const heldUnitIds = new Set(
    (await tx.select({ id: inventoryHolds.unitId }).from(inventoryHolds))
      .map((r) => r.id)
      .filter((id): id is string => id !== null),
  );
  const allocatedUnitIds = new Set(
    (await tx
      .select({ id: privateUnitAllocations.unitId })
      .from(privateUnitAllocations)
      .where(isNull(privateUnitAllocations.releasedAt)))
      .map((row) => row.id),
  );

  const candidates = await tx
    .select()
    .from(accommodationUnits)
    .where(and(eq(accommodationUnits.status, "ACTIVE"), or(...unitIds.map((id) => eq(accommodationUnits.id, id)))))
    .orderBy(accommodationUnits.name)
    .for("update", { skipLocked: true });

  const free = candidates.find((u) => !heldUnitIds.has(u.id) && !allocatedUnitIds.has(u.id));
  if (!free) throw new InventoryUnavailableError("No units are currently available in this category.");

  const holdId = await holdUnit(tx, free.id, holdMinutes);
  return { unitId: free.id, holdId };
}

/**
 * "Book Entire Room" (brief section 11): only available when every bedspace
 * in the room is simultaneously AVAILABLE with no active hold. Holds every
 * bedspace in the room as one atomic operation.
 */
export async function holdEntireRoom(tx: DbOrTx, roomId: string, holdMinutes: number): Promise<string[]> {
  const all = await tx.select().from(bedspaces).where(eq(bedspaces.roomId, roomId)).for("update");
  if (all.length === 0) throw new InventoryUnavailableError("This room has no bedspaces configured.");
  if (all.some((b) => b.status !== "AVAILABLE")) {
    throw new InventoryUnavailableError("This room is not fully available for an entire-room booking.");
  }

  await sweepExpiredHolds(tx);
  const activeHolds = await tx
    .select()
    .from(inventoryHolds)
    .where(or(...all.map((b) => eq(inventoryHolds.bedspaceId, b.id))));
  if (activeHolds.length > 0) {
    throw new InventoryUnavailableError("Part of this room was just reserved by someone else. Please try again.");
  }

  const holdIds: string[] = [];
  try {
    for (const bedspace of all) {
      const [hold] = await tx
        .insert(inventoryHolds)
        .values({ bedspaceId: bedspace.id, expiresAt: new Date(Date.now() + holdMinutes * 60_000) })
        .returning();
      holdIds.push(hold!.id);
    }
  } catch {
    throw new InventoryUnavailableError();
  }
  return holdIds;
}

export async function releaseHold(holdId: string): Promise<void> {
  await getDb().delete(inventoryHolds).where(eq(inventoryHolds.id, holdId));
}
