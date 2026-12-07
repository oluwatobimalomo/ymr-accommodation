import { asc, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { bedspaces, rooms } from "@/db/schema";

export interface RenumberSummary {
  roomsChanged: number;
  bedspacesChanged: number;
}

export async function renumberBedspacesInRoom(db: DbOrTx, roomId: string) {
  const roomBedspaces = await db
    .select()
    .from(bedspaces)
    .where(eq(bedspaces.roomId, roomId))
    .orderBy(asc(bedspaces.createdAt), asc(bedspaces.id));
  if (roomBedspaces.length === 0) return 0;

  // Keep active spaces first so the spaces guests can book are always 1, 2,
  // 3... even when this room also retains retired spaces for booking history.
  const ordered = [
    ...roomBedspaces.filter((space) => space.status !== "RETIRED"),
    ...roomBedspaces.filter((space) => space.status === "RETIRED"),
  ];
  if (ordered.every((space, index) => space.letter === String(index + 1))) return 0;

  // Move all current labels out of the way first, so the unique room/label
  // index cannot collide while rows are being renumbered.
  await db.execute(sql`UPDATE bedspaces SET letter = 'tmp_' || id::text WHERE room_id = ${roomId}::uuid`);
  await db.execute(sql`
    WITH numbered AS (
      SELECT id, row_number() OVER (
        ORDER BY (status = 'RETIRED'), created_at, id
      )::text AS label
      FROM bedspaces
      WHERE room_id = ${roomId}::uuid
    )
    UPDATE bedspaces AS target
    SET letter = numbered.label
    FROM numbered
    WHERE target.id = numbered.id
  `);

  return ordered.length;
}

/**
 * Renumbers every room's bedspaces to plain sequential numbers (1, 2, 3...),
 * with active spaces before retired spaces and creation order within each
 * group. See src/scripts/renumber-bedspaces.ts for why
 * this uses a two-phase rename (bedspaces has a UNIQUE(room_id, letter)
 * constraint, so an in-place rename can collide mid-way with another row's
 * current label depending on the room's history).
 */
export async function renumberAllBedspaces(db: DbOrTx): Promise<RenumberSummary> {
  const allRooms = await db.select().from(rooms);
  let roomsChanged = 0;
  let bedspacesChanged = 0;

  for (const room of allRooms) {
    const changed = await renumberBedspacesInRoom(db, room.id);
    if (changed === 0) continue;
    bedspacesChanged += changed;
    roomsChanged += 1;
  }

  return { roomsChanged, bedspacesChanged };
}
