import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { accommodationCategories, accommodationUnits, bedspaces, events, lodges, rooms } from "@/db/schema";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const categoryIds = body && typeof body === "object" && "categoryIds" in body && Array.isArray(body.categoryIds)
    ? [...new Set(body.categoryIds.filter((id): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id)))]
    : [];
  if (categoryIds.length > 100) return NextResponse.json({ error: "Too many categories" }, { status: 400 });
  if (categoryIds.length === 0) return NextResponse.json({ availability: {} }, { headers: { "Cache-Control": "no-store" } });

  const rows = await getDb()
    .select({
      categoryId: accommodationCategories.id,
      bedspaceId: bedspaces.id,
      status: sql<"AVAILABLE" | "HELD" | "OCCUPIED" | "BLOCKED" | "MAINTENANCE" | "RETIRED">`
        CASE
          WHEN ${bedspaces.status} <> 'AVAILABLE' THEN ${bedspaces.status}::text
          WHEN EXISTS (
            SELECT 1 FROM booking_occupants bo
            INNER JOIN bookings b ON b.id = bo.booking_id
            WHERE bo.bedspace_id = ${bedspaces.id}
              AND b.payment_status = 'PAID'
              AND b.accommodation_status <> 'CANCELLED'
          ) THEN 'OCCUPIED'
          WHEN EXISTS (
            SELECT 1 FROM inventory_holds h
            WHERE h.bedspace_id = ${bedspaces.id} AND h.expires_at > now()
          ) THEN 'HELD'
          ELSE 'AVAILABLE'
        END
      `,
    })
    .from(accommodationCategories)
    .innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId))
    .innerJoin(events, eq(events.id, lodges.eventId))
    .leftJoin(accommodationUnits, and(eq(accommodationUnits.categoryId, accommodationCategories.id), eq(accommodationUnits.status, "ACTIVE")))
    .leftJoin(rooms, and(eq(rooms.unitId, accommodationUnits.id), eq(rooms.status, "ACTIVE")))
    .leftJoin(bedspaces, eq(bedspaces.roomId, rooms.id))
    .where(and(
      inArray(accommodationCategories.id, categoryIds),
      eq(accommodationCategories.status, "ACTIVE"),
      eq(accommodationCategories.mode, "SHARED"),
      eq(accommodationCategories.customerSelectsBedspace, true),
      eq(lodges.status, "ACTIVE"),
      eq(lodges.privateBookingOnly, false),
      eq(events.status, "OPEN"),
      ne(bedspaces.status, "RETIRED"),
    ));

  const availability: Record<string, Array<{ id: string; status: string }>> = {};
  for (const row of rows) {
    const categoryBedspaces = availability[row.categoryId] ??= [];
    if (!row.bedspaceId) continue;
    categoryBedspaces.push({ id: row.bedspaceId, status: row.status });
  }
  return NextResponse.json({ availability }, { headers: { "Cache-Control": "no-store, max-age=0" } });
}
