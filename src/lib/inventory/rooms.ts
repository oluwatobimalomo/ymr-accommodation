import { and, eq, gt, inArray, ne, or } from "drizzle-orm";
import { getDb } from "@/db/client";
import { accommodationCategories, accommodationUnits, bedspaces, bookingOccupants, bookings, inventoryHolds, rooms } from "@/db/schema";
import { recordAudit } from "@/lib/audit";
import { authorize, type Actor } from "@/lib/authz/authorize";
import { renumberBedspacesInRoom } from "@/lib/inventory/renumber";

export interface CreateRoomInput {
  unitId: string;
  name: string;
  code: string;
  /** Required only when the room won't have bedspace rows (a private, whole-room booking). */
  capacity?: number;
  genderRestriction?: "ANY" | "MALE" | "FEMALE";
}

/**
 * The database trigger `rooms_check_gender_matches_category` is the actual
 * enforcement point; this pre-check exists only to turn that into a clear
 * message instead of a raw constraint-violation error.
 */
async function assertGenderAllowed(
  tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0],
  unitId: string,
  requested: "ANY" | "MALE" | "FEMALE",
) {
  const [row] = await tx
    .select({ categoryGender: accommodationCategories.genderRestriction })
    .from(accommodationUnits)
    .innerJoin(accommodationCategories, eq(accommodationCategories.id, accommodationUnits.categoryId))
    .where(eq(accommodationUnits.id, unitId))
    .limit(1);
  if (!row) throw new Error("That unit could not be found.");
  if ((row.categoryGender === "MALE" || row.categoryGender === "FEMALE") && requested !== row.categoryGender) {
    throw new Error(
      `This room's category is restricted to ${row.categoryGender.toLowerCase()} occupants, so the room must be too.`,
    );
  }
}

export async function createRoom(actor: Actor, input: CreateRoomInput) {
  authorize(actor, "inventory.write");
  const db = getDb();
  return db.transaction(async (tx) => {
    const genderRestriction = input.genderRestriction ?? "ANY";
    await assertGenderAllowed(tx, input.unitId, genderRestriction);

    const [room] = await tx
      .insert(rooms)
      .values({
        unitId: input.unitId,
        name: input.name,
        code: input.code,
        capacity: input.capacity ?? 0,
        genderRestriction,
      })
      .returning();
    if (!room) throw new Error("Could not create the room.");

    await recordAudit(tx, {
      actor,
      action: "inventory.room_created",
      entityType: "room",
      entityId: room.id,
      after: room,
    });
    return room;
  });
}

export interface UpdateRoomInput {
  name?: string;
  code?: string;
  genderRestriction?: "ANY" | "MALE" | "FEMALE";
}

export async function updateRoom(actor: Actor, roomId: string, input: UpdateRoomInput) {
  authorize(actor, "inventory.write");
  const db = getDb();
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(rooms).where(eq(rooms.id, roomId)).limit(1);
    if (!before) throw new Error("That room could not be found.");

    if (input.genderRestriction) await assertGenderAllowed(tx, before.unitId, input.genderRestriction);

    const [after] = await tx
      .update(rooms)
      .set({ ...input, updatedAt: new Date() })
      .where(eq(rooms.id, roomId))
      .returning();

    await recordAudit(tx, {
      actor,
      action: "inventory.room_updated",
      entityType: "room",
      entityId: roomId,
      before,
      after,
    });
    return after;
  });
}

/** Capacity here only takes effect for a room with no bedspace rows; otherwise the trigger keeps it derived. */
export async function updateRoomCapacity(actor: Actor, roomId: string, capacity: number, reason?: string) {
  authorize(actor, "capacity.write");
  if (capacity < 0 || !Number.isInteger(capacity)) throw new Error("Capacity must be a whole number, 0 or more.");

  const db = getDb();
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(rooms).where(eq(rooms.id, roomId)).limit(1);
    if (!before) throw new Error("That room could not be found.");

    const bedspaceCount = await tx.select().from(bedspaces).where(eq(bedspaces.roomId, roomId));
    if (bedspaceCount.length > 0) {
      throw new Error("This room's capacity is set by its bedspaces. Add or retire bedspaces instead.");
    }

    const [after] = await tx
      .update(rooms)
      .set({ capacity, updatedAt: new Date() })
      .where(eq(rooms.id, roomId))
      .returning();

    await recordAudit(tx, {
      actor,
      action: "inventory.room_capacity_changed",
      entityType: "room",
      entityId: roomId,
      before,
      after,
      reason,
    });
    return after;
  });
}

/**
 * Change a shared room's sellable bedspace count without deleting inventory
 * rows that bookings or audit history may reference. Reductions retire unused
 * bedspaces; increases create new, uniquely labelled bedspaces.
 */
export async function updateApartmentBedspaceCount(actor: Actor, unitId: string, capacity: number, reason?: string) {
  authorize(actor, "inventory.write");
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 200) {
    throw new Error("Bedspaces must be a whole number from 1 to 200.");
  }

  const db = getDb();
  return db.transaction(async (tx) => {
    const apartmentRooms = await tx.select().from(rooms).where(and(eq(rooms.unitId, unitId), ne(rooms.status, "INACTIVE"))).for("update");
    if (apartmentRooms.length === 0) throw new Error("This apartment has no rooms to update.");

    for (const before of apartmentRooms) {
      const allBedspaces = await tx.select().from(bedspaces).where(eq(bedspaces.roomId, before.id)).for("update");
      const active = allBedspaces.filter((space) => space.status !== "RETIRED");
      const delta = capacity - active.length;
      if (delta === 0) {
        await renumberBedspacesInRoom(tx, before.id);
        continue;
      }

      if (delta > 0) {
        const usedLabels = new Set(allBedspaces.map((space) => space.letter.trim()));
        const additions: Array<{ roomId: string; letter: string }> = [];
        let number = 1;
        while (additions.length < delta) {
          const letter = String(number++);
          if (!usedLabels.has(letter)) {
            usedLabels.add(letter);
            additions.push({ roomId: before.id, letter });
          }
        }
        await tx.insert(bedspaces).values(additions);
      } else {
        const candidates = active.filter((space) => space.status === "AVAILABLE" || space.status === "BLOCKED" || space.status === "MAINTENANCE");
        const candidateIds = candidates.map((space) => space.id);
        const now = new Date();
        const [held, assigned] = candidateIds.length
          ? await Promise.all([
              tx.select({ id: inventoryHolds.bedspaceId }).from(inventoryHolds)
                .where(and(inArray(inventoryHolds.bedspaceId, candidateIds), gt(inventoryHolds.expiresAt, now))),
              tx.select({ id: bookingOccupants.bedspaceId }).from(bookingOccupants)
                .innerJoin(bookings, eq(bookings.id, bookingOccupants.bookingId))
                .where(and(inArray(bookingOccupants.bedspaceId, candidateIds), eq(bookings.paymentStatus, "PAID"), ne(bookings.accommodationStatus, "CANCELLED"))),
            ])
          : [[], []];
        const unavailable = new Set([...held, ...assigned].map((row) => row.id).filter((id): id is string => id !== null));
        const retireable = candidates.filter((space) => !unavailable.has(space.id));
        if (retireable.length < -delta) {
          throw new Error(`${before.name} has active bookings or holds on too many bedspaces to reduce every room to ${capacity}.`);
        }
        const retiredIds = retireable.slice(-delta).map((space) => space.id);
        await tx.update(bedspaces).set({ status: "RETIRED", updatedAt: new Date() }).where(inArray(bedspaces.id, retiredIds));
      }

      await renumberBedspacesInRoom(tx, before.id);

      const [after] = await tx.select().from(rooms).where(eq(rooms.id, before.id)).limit(1);
      await recordAudit(tx, {
        actor,
        action: "inventory.room_capacity_changed",
        entityType: "room",
        entityId: before.id,
        before,
        after,
        reason,
      });
    }
    return { unitId, bedspacesPerRoom: capacity, roomsUpdated: apartmentRooms.length };
  });
}

function roomSequence(room: typeof rooms.$inferSelect) {
  const match = room.code.match(/(\d+)$/);
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

/** Set the guest-facing room count while retaining inactive room history. */
export async function updateApartmentRoomCount(actor: Actor, unitId: string, roomCount: number) {
  authorize(actor, "inventory.write");
  if (!Number.isInteger(roomCount) || roomCount < 1 || roomCount > 200) throw new Error("Rooms must be a whole number from 1 to 200.");

  const db = getDb();
  return db.transaction(async (tx) => {
    const [unit] = await tx.select().from(accommodationUnits).where(eq(accommodationUnits.id, unitId)).for("update").limit(1);
    if (!unit) throw new Error("That apartment could not be found.");
    const [category] = await tx.select().from(accommodationCategories).where(eq(accommodationCategories.id, unit.categoryId)).limit(1);
    if (!category || category.mode !== "SHARED") throw new Error("Room counts can only be changed for shared apartments.");

    const allRooms = await tx.select().from(rooms).where(eq(rooms.unitId, unitId)).for("update");
    const bySequence = (a: typeof rooms.$inferSelect, b: typeof rooms.$inferSelect) => roomSequence(a) - roomSequence(b) || a.createdAt.getTime() - b.createdAt.getTime();
    const listedRooms = allRooms.filter((room) => room.status !== "INACTIVE").sort(bySequence);
    const inactiveRooms = allRooms.filter((room) => room.status === "INACTIVE").sort(bySequence);
    const beforeCount = listedRooms.length;
    if (roomCount === beforeCount) return { unitId, roomCount, roomsChanged: 0 };
    const now = new Date();

    if (roomCount < beforeCount) {
      const remove = listedRooms.slice(roomCount);
      const roomIds = remove.map((room) => room.id);
      const spaces = await tx.select({ id: bedspaces.id, roomId: bedspaces.roomId }).from(bedspaces).where(inArray(bedspaces.roomId, roomIds)).for("update");
      const spaceIds = spaces.map((space) => space.id);
      const [holds, assigned] = await Promise.all([
        tx.select({ bedspaceId: inventoryHolds.bedspaceId, roomId: inventoryHolds.roomId }).from(inventoryHolds)
          .where(and(or(inArray(inventoryHolds.roomId, roomIds), ...(spaceIds.length ? [inArray(inventoryHolds.bedspaceId, spaceIds)] : [])), gt(inventoryHolds.expiresAt, now))),
        tx.select({ roomId: bookingOccupants.roomId, bedspaceId: bookingOccupants.bedspaceId }).from(bookingOccupants)
          .innerJoin(bookings, eq(bookings.id, bookingOccupants.bookingId))
          .where(and(or(inArray(bookingOccupants.roomId, roomIds), ...(spaceIds.length ? [inArray(bookingOccupants.bedspaceId, spaceIds)] : [])), eq(bookings.paymentStatus, "PAID"), ne(bookings.accommodationStatus, "CANCELLED"))),
      ]);
      const heldRoomIds = new Set(holds.map((hold) => hold.roomId ?? spaces.find((space) => space.id === hold.bedspaceId)?.roomId).filter((id): id is string => Boolean(id)));
      const assignedRoomIds = new Set(assigned.map((row) => row.roomId ?? spaces.find((space) => space.id === row.bedspaceId)?.roomId).filter((id): id is string => Boolean(id)));
      const protectedRooms = remove.filter((room) => heldRoomIds.has(room.id) || assignedRoomIds.has(room.id));
      if (protectedRooms.length) throw new Error(`${protectedRooms.map((room) => room.name).join(", ")} ${protectedRooms.length === 1 ? "has" : "have"} an active booking or checkout hold. Release those first, then reduce the room count.`);
      await tx.update(rooms).set({ status: "INACTIVE", updatedAt: now }).where(inArray(rooms.id, roomIds));
    } else {
      let toAdd = roomCount - beforeCount;
      const restore = inactiveRooms.slice(0, toAdd);
      if (restore.length) {
        await tx.update(rooms).set({ status: "ACTIVE", updatedAt: now }).where(inArray(rooms.id, restore.map((room) => room.id)));
        toAdd -= restore.length;
      }
      if (toAdd > 0) {
        const template = listedRooms[0] ?? inactiveRooms[0];
        if (!template) throw new Error("Add an initial room before increasing the room count.");
        const templateSpaces = await tx.select({ status: bedspaces.status }).from(bedspaces).where(eq(bedspaces.roomId, template.id));
        const activeCapacity = templateSpaces.filter((space) => space.status !== "RETIRED").length;
        const lastIndex = allRooms.reduce((max, room) => Math.max(max, roomSequence(room) === Number.MAX_SAFE_INTEGER ? 0 : roomSequence(room)), 0);
        for (let offset = 1; offset <= toAdd; offset++) {
          const index = lastIndex + offset;
          const [created] = await tx.insert(rooms).values({ unitId, name: `Room ${index}`, code: `R${index}`, capacity: 0, genderRestriction: template.genderRestriction }).returning();
          if (!created) throw new Error("Could not create a room.");
          if (activeCapacity > 0) await tx.insert(bedspaces).values(Array.from({ length: activeCapacity }, (_, i) => ({ roomId: created.id, letter: String(i + 1) })));
        }
      }
    }

    await recordAudit(tx, { actor, action: "inventory.apartment_room_count_changed", entityType: "accommodation_unit", entityId: unitId, before: { roomCount: beforeCount }, after: { roomCount } });
    return { unitId, roomCount, roomsChanged: Math.abs(roomCount - beforeCount) };
  });
}

export async function setRoomStatus(
  actor: Actor,
  roomId: string,
  status: "ACTIVE" | "INACTIVE" | "MAINTENANCE",
  reason?: string,
) {
  authorize(actor, "inventory.block");

  const db = getDb();
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(rooms).where(eq(rooms.id, roomId)).limit(1);
    if (!before) throw new Error("That room could not be found.");

    const [after] = await tx
      .update(rooms)
      .set({ status, updatedAt: new Date() })
      .where(eq(rooms.id, roomId))
      .returning();

    await recordAudit(tx, {
      actor,
      action: "inventory.room_status_changed",
      entityType: "room",
      entityId: roomId,
      before,
      after,
      reason,
    });
    return after;
  });
}

export async function listRoomsForUnit(unitId: string) {
  return getDb().select().from(rooms).where(eq(rooms.unitId, unitId)).orderBy(rooms.name);
}

export async function getRoom(roomId: string) {
  const [row] = await getDb().select().from(rooms).where(eq(rooms.id, roomId)).limit(1);
  return row ?? null;
}
