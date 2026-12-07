import { and, eq, gt, inArray, ne } from "drizzle-orm";
import { getDb } from "@/db/client";
import { accommodationCategories, accommodationUnits, bedspaces, bookingOccupants, bookings, inventoryHolds, rooms } from "@/db/schema";
import { recordAudit } from "@/lib/audit";
import { authorize, type Actor } from "@/lib/authz/authorize";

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
    const apartmentRooms = await tx.select().from(rooms).where(eq(rooms.unitId, unitId)).for("update");
    if (apartmentRooms.length === 0) throw new Error("This apartment has no rooms to update.");

    for (const before of apartmentRooms) {
      const allBedspaces = await tx.select().from(bedspaces).where(eq(bedspaces.roomId, before.id)).for("update");
      const active = allBedspaces.filter((space) => space.status !== "RETIRED");
      const delta = capacity - active.length;
      if (delta === 0) continue;

      if (delta > 0) {
        const usedLetters = new Set(allBedspaces.map((space) => space.letter.toUpperCase()));
        const nextLetter = (index: number) => {
          let value = index + 1;
          let label = "";
          while (value > 0) {
            value -= 1;
            label = String.fromCharCode(65 + (value % 26)) + label;
            value = Math.floor(value / 26);
          }
          return label;
        };
        const additions: Array<{ roomId: string; letter: string }> = [];
        let index = 0;
        while (additions.length < delta) {
          const letter = nextLetter(index++);
          if (!usedLetters.has(letter)) {
            usedLetters.add(letter);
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
