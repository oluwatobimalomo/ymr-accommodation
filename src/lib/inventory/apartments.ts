import { and, eq, inArray, ne, or, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  accommodationCategories,
  accommodationUnits,
  bookingOccupants,
  bookingOrders,
  bookings,
  privateUnitAllocations,
  inventoryHolds,
  bedspaces,
  facilities,
  lodges,
  rooms,
  unitFacilities,
  unitOverviewFacilities,
  couponCategories,
  reallocationHistory,
} from "@/db/schema";
import { recordAudit } from "@/lib/audit";
import { authorize, type Actor } from "@/lib/authz/authorize";
import { updateApartmentBedspaceCount } from "@/lib/inventory/rooms";
import { renumberBedspacesInRoom } from "@/lib/inventory/renumber";
import { sweepExpiredHolds } from "@/lib/booking/holds";

/**
 * "Apartment" is the simplified admin-facing concept this module builds on
 * top of the underlying category/unit(/room/bedspace) tables: one form,
 * shaped by Mode, that creates everything needed underneath in a single
 * step. The admin never has to think about categories, units, rooms or
 * bedspaces as separate things to create one by one - they just add an
 * apartment. The lower-level tables and their invariants (gender-matching
 * triggers, capacity sync, the anti-oversell unique indexes) are unchanged
 * and still fully enforced; this is a friendlier way to drive them.
 */

export interface CreateApartmentInput {
  lodgeId: string;
  name: string;
  mode: "PRIVATE" | "SHARED";
  priceNaira: number;
  checkInDate?: string;
  checkOutDate?: string;
  description?: string;
  images?: string[];
  // PRIVATE
  facilityIds?: string[];
  bedSpecifications?: string[];
  bedTypes?: string[];
  bedSizes?: string[];
  overviewFacilityIds?: string[];
  // SHARED
  genderRestriction?: "MALE" | "FEMALE" | "ANY";
  bedspaceCount?: number;
  /**
   * Number of identical rooms to create under this one apartment, each with
   * `bedspaceCount` bedspaces of its own (numbered 1, 2, 3... within each
   * room). Defaults to 1. This is what makes something like
   * "190 rooms of 4 bedspaces" a single submission instead of 190 separate
   * ones - all 190 rooms share one category, one price, one listing.
   */
  roomCount?: number;
  /** Optional multi-floor room plan for shared apartments. */
  roomPlan?: Array<{ floorName: string; groups: Array<{ roomCount: number; bedspaceCount: number }> }>;
  /** Number of independently bookable PRIVATE rooms/units. Defaults to one. */
  unitCount?: number;
}

function validateStayDates(checkInDate?: string, checkOutDate?: string, required = true) {
  if (!checkInDate && !checkOutDate && !required) return;
  if (!checkInDate || !checkOutDate) throw new Error("Choose both the check-in and check-out dates.");
  const validDate = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  };
  if (!validDate(checkInDate) || !validDate(checkOutDate)) throw new Error("Enter valid check-in and check-out dates.");
  if (checkOutDate <= checkInDate) throw new Error("Check-out must be after check-in.");
}

function slugCode(name: string): string {
  const base = name
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 6);
  return (base || "APT") + Math.random().toString(36).slice(2, 4).toUpperCase();
}

/**
 * Plain sequential numbering (1, 2, 3, ...), matching real dormitory bed
 * numbering conventions. The existing sort order elsewhere in this file
 * (length first, then alphabetically) already handles this correctly for
 * pure numeric strings without any further change: "1".."9" (length 1)
 * sort before "10".."40" (length 2), and same-length digit strings sort
 * alphabetically in the same order as numerically.
 */
function bedspaceLabelForIndex(index: number): string {
  return String(index + 1);
}

export async function createApartment(actor: Actor, input: CreateApartmentInput) {
  authorize(actor, "inventory.write");
  if (!input.name.trim()) throw new Error("Apartment name is required.");
  if (!Number.isFinite(input.priceNaira) || input.priceNaira <= 0) throw new Error("Please enter a valid price.");
  const roomPlan = input.mode === "SHARED" && input.roomPlan?.length ? normalizeRoomPlan(input.roomPlan) : null;
  const roomCount = input.mode === "SHARED" ? roomPlan?.reduce((sum, floor) => sum + floor.groups.reduce((floorSum, group) => floorSum + group.roomCount, 0), 0) ?? input.roomCount ?? 1 : 0;
  const unitCount = input.mode === "PRIVATE" ? input.unitCount ?? 1 : 1;
  if (!Number.isInteger(roomCount) || roomCount < (input.mode === "SHARED" ? 1 : 0) || roomCount > 200) {
    throw new Error("Enter a valid number of rooms from 1 to 200 for shared apartments.");
  }
  if (!Number.isInteger(unitCount) || unitCount < 1 || unitCount > 200) {
    throw new Error("Enter a valid number of bookable rooms from 1 to 200 for private apartments.");
  }
  validateStayDates(input.checkInDate, input.checkOutDate, false);

  const db = getDb();
  return db.transaction(async (tx) => {
    const [lodge] = await tx.select().from(lodges).where(eq(lodges.id, input.lodgeId)).limit(1);
    if (!lodge) throw new Error("That lodge could not be found.");
    const [duplicate] = await tx.select({ id: accommodationCategories.id }).from(accommodationCategories).where(and(eq(accommodationCategories.lodgeId, input.lodgeId), sql`lower(btrim(${accommodationCategories.name})) = lower(btrim(${input.name}))`)).limit(1);
    if (duplicate) throw new Error("An apartment with this name already exists at this lodge.");

    const priceMinor = Math.round(input.priceNaira * 100);
    const [category] = await tx
      .insert(accommodationCategories)
      .values({
        lodgeId: input.lodgeId,
        name: input.name,
        mode: input.mode,
        genderRestriction: input.mode === "SHARED" ? (input.genderRestriction ?? "ANY") : "ANY",
        pricingModel: input.mode === "PRIVATE" ? "PER_UNIT" : "PER_PERSON",
        defaultPriceMinor: priceMinor,
        checkInDate: input.checkInDate,
        checkOutDate: input.checkOutDate,
        description: input.description ?? "",
      })
      .returning();
    if (!category) throw new Error("Could not create the apartment.");

    const units = await tx
      .insert(accommodationUnits)
      .values(Array.from({ length: input.mode === "PRIVATE" ? unitCount : 1 }, (_, index) => ({
        categoryId: category.id,
        name: input.name,
        code: `${slugCode(input.name)}-${index + 1}`,
        description: input.description ?? "",
        images: input.images ?? [],
        bedSpecifications: [...new Set(input.bedSpecifications ?? [])],
        bedTypes: [...new Set(input.bedTypes ?? [])],
        bedSizes: [...new Set(input.bedSizes ?? [])],
      })))
      .returning();
    const unit = units[0];
    if (!unit) throw new Error("Could not create the apartment.");

    await tx.insert(facilities).values({ name: "Bed", sortOrder: 0 }).onConflictDoNothing({ target: facilities.name });
    const [bedFacility] = await tx
      .select({ id: facilities.id })
      .from(facilities)
      .where(sql`lower(${facilities.name}) = 'bed'`)
      .limit(1);
    const facilityIds = [...new Set([...(input.facilityIds ?? []), ...(bedFacility ? [bedFacility.id] : [])])];
    if (facilityIds.length) {
      await tx.insert(unitFacilities).values(units.flatMap((createdUnit) => facilityIds.map((facilityId) => ({ unitId: createdUnit.id, facilityId }))));
    }
    const overviewIds = [...new Set((input.overviewFacilityIds ?? []).filter((id) => facilityIds.includes(id)))];
    if (overviewIds.length) {
      await tx.insert(unitOverviewFacilities).values(units.flatMap((createdUnit) => overviewIds.map((facilityId) => ({ unitId: createdUnit.id, facilityId }))));
    }

    if (input.mode === "SHARED") {
      const generatedRooms = roomPlan
        ? roomPlan.flatMap((floor) => floor.groups.flatMap((group) => Array.from({ length: group.roomCount }, () => ({ floorName: floor.floorName, capacity: group.bedspaceCount }))))
        : Array.from({ length: roomCount }, () => ({ floorName: null as string | null, capacity: input.bedspaceCount ?? 0 }));
      if (generatedRooms.some((room) => room.capacity < 1)) throw new Error("Please enter at least 1 bedspace per room.");
      const createdRooms = await tx.insert(rooms).values(generatedRooms.map((room, index) => ({
        unitId: unit.id,
        name: roomCount > 1 ? `Room ${index + 1}` : input.name,
        code: `R${index + 1}`,
        floorName: room.floorName,
        capacity: room.capacity,
        genderRestriction: input.genderRestriction ?? "ANY",
      }))).returning();
      if (createdRooms.length !== roomCount) throw new Error("Could not create all dormitory rooms.");
      const bedspaceRows = createdRooms.flatMap((room) => Array.from({ length: room.capacity }, (_, index) => ({ roomId: room.id, letter: bedspaceLabelForIndex(index) })));
      if (bedspaceRows.length) await tx.insert(bedspaces).values(bedspaceRows);
    }

    await recordAudit(tx, {
      actor,
      action: "inventory.apartment_created",
      entityType: "accommodation_unit",
      entityId: unit.id,
      after: { categoryId: category.id, name: input.name, mode: input.mode, roomCount, unitCount: input.mode === "PRIVATE" ? unitCount : undefined },
    });

    return { categoryId: category.id, unitId: unit.id };
  });
}

function normalizeRoomPlan(plan: CreateApartmentInput["roomPlan"]) {
  if (!Array.isArray(plan) || !plan.length || plan.length > 20) throw new Error("Add at least one floor to the room layout.");
  const seenFloors = new Set<string>();
  let totalRooms = 0;
  let totalBedspaces = 0;
  const normalized = plan.map((floor) => {
    if (!floor || typeof floor.floorName !== "string" || !Array.isArray(floor.groups)) throw new Error("Review the floor plan and try again.");
    const floorName = floor.floorName.trim();
    const floorKey = floorName.toLocaleLowerCase();
    if (!floorName || floorName.length > 60 || seenFloors.has(floorKey)) throw new Error("Each floor needs a unique name (up to 60 characters).");
    seenFloors.add(floorKey);
    if (!floor.groups.length || floor.groups.length > 20) throw new Error(`Add a room-size group for ${floorName}.`);
    const groups = floor.groups.map((group) => {
      if (!group || !Number.isInteger(group.roomCount) || group.roomCount < 0 || group.roomCount > 200) throw new Error(`Enter a valid room count for ${floorName}.`);
      if (!Number.isInteger(group.bedspaceCount) || group.bedspaceCount < 1 || group.bedspaceCount > 200) throw new Error(`Bedspaces per room on ${floorName} must be from 1 to 200.`);
      totalRooms += group.roomCount;
      totalBedspaces += group.roomCount * group.bedspaceCount;
      return group;
    }).filter((group) => group.roomCount > 0);
    if (!groups.length) throw new Error(`${floorName} needs at least one room.`);
    return { floorName, groups };
  });
  if (totalRooms < 1 || totalRooms > 200) throw new Error("The room plan must contain between 1 and 200 rooms.");
  if (totalBedspaces > 10000) throw new Error("The room plan cannot exceed 10,000 bedspaces.");
  return normalized;
}

export interface ApartmentSummary {
  unitId: string;
  categoryId: string;
  name: string;
  mode: "PRIVATE" | "SHARED";
  priceMinor: number;
  pricingModel: "PER_UNIT" | "PER_PERSON";
  genderRestriction: "ANY" | "MALE" | "FEMALE";
  capacity: number;
  status: string;
  listingStatus: string;
  image?: string;
  bedSpecifications: string[];
  bedTypes: string[];
  bedSizes: string[];
  facilities: string[];
  overviewFacilities: string[];
}

/** Flat list of every apartment (unit) in a lodge, across all its categories - the admin no longer manages categories separately. */
export async function listApartmentsForLodge(lodgeId: string): Promise<ApartmentSummary[]> {
  const db = getDb();
  const rows = await db
    .select({
      unitId: accommodationUnits.id,
      categoryId: accommodationCategories.id,
      name: accommodationUnits.name,
      mode: accommodationCategories.mode,
      priceMinor: accommodationCategories.defaultPriceMinor,
      pricingModel: accommodationCategories.pricingModel,
      genderRestriction: accommodationCategories.genderRestriction,
      capacity: accommodationUnits.capacity,
      status: accommodationUnits.status,
      listingStatus: accommodationCategories.status,
      image: sql<string | null>`${accommodationUnits.images}[1]`,
      bedSpecifications: accommodationUnits.bedSpecifications,
      bedTypes: accommodationUnits.bedTypes,
      bedSizes: accommodationUnits.bedSizes,
    })
    .from(accommodationUnits)
    .innerJoin(accommodationCategories, eq(accommodationCategories.id, accommodationUnits.categoryId))
    .where(eq(accommodationCategories.lodgeId, lodgeId))
    .orderBy(accommodationUnits.name, accommodationUnits.status);

  const facilityRows = rows.length
    ? await db.select({ unitId: unitFacilities.unitId, name: facilities.name }).from(unitFacilities).innerJoin(facilities, eq(facilities.id, unitFacilities.facilityId)).where(inArray(unitFacilities.unitId, rows.map((row) => row.unitId)))
    : [];
  const facilitiesByUnit = new Map<string, string[]>();
  for (const facility of facilityRows) facilitiesByUnit.set(facility.unitId, [...(facilitiesByUnit.get(facility.unitId) ?? []), facility.name]);
  const overviewRows = rows.length
    ? await db.select({ unitId: unitOverviewFacilities.unitId, name: facilities.name }).from(unitOverviewFacilities).innerJoin(facilities, eq(facilities.id, unitOverviewFacilities.facilityId)).where(inArray(unitOverviewFacilities.unitId, rows.map((row) => row.unitId)))
    : [];
  const overviewByUnit = new Map<string, string[]>();
  for (const facility of overviewRows) overviewByUnit.set(facility.unitId, [...(overviewByUnit.get(facility.unitId) ?? []), facility.name]);
  const seenCategories = new Set<string>();
  return rows.filter((row) => { if (seenCategories.has(row.categoryId)) return false; seenCategories.add(row.categoryId); return true; })
    .map((r) => ({ ...r, image: r.image ?? undefined, facilities: facilitiesByUnit.get(r.unitId) ?? [], overviewFacilities: overviewByUnit.get(r.unitId) ?? [] }));
}

export interface LodgeApartmentOverviewRow {
  unitId: string;
  categoryId: string;
  name: string;
  mode: "PRIVATE" | "SHARED";
  listingStatus: string;
  roomsOrUnits: number;
  roomsLeft: number;
  totalSpaces: number;
  available: number;
  held: number;
  heldCheckouts: Array<{ bookingId: string; reference: string; paymentStatus: string; amountMinor: number; spaces: number }>;
  occupied: number;
  paidBookings: number;
  receivedMinor: number;
  refundedMinor: number;
}

/** Summarized lodge inventory and booking totals, grouped by apartment category. */
export async function getLodgeApartmentOverview(lodgeId: string): Promise<LodgeApartmentOverviewRow[]> {
  const db = getDb();
  const apartments = await listApartmentsForLodge(lodgeId);
  if (!apartments.length) return [];
  await db.transaction((tx) => sweepExpiredHolds(tx));
  const categoryIds = apartments.map((apartment) => apartment.categoryId);
  const unitRows = await db.select({ id: accommodationUnits.id, categoryId: accommodationUnits.categoryId, mode: accommodationCategories.mode })
    .from(accommodationUnits).innerJoin(accommodationCategories, eq(accommodationCategories.id, accommodationUnits.categoryId))
    .where(and(inArray(accommodationUnits.categoryId, categoryIds), eq(accommodationUnits.status, "ACTIVE")));
  const unitIds = unitRows.map((unit) => unit.id);
  const [roomRows, spaceRows, allocations, unitAllocations, unitHolds, bookingStats] = await Promise.all([
    unitIds.length ? db.select({ unitId: rooms.unitId, roomId: rooms.id }).from(rooms)
      .where(and(inArray(rooms.unitId, unitIds), eq(rooms.status, "ACTIVE"))) : [],
    unitIds.length ? db.select({ bedspaceId: bedspaces.id, roomId: bedspaces.roomId, status: bedspaces.status }).from(bedspaces)
      .innerJoin(rooms, eq(rooms.id, bedspaces.roomId)).where(and(inArray(rooms.unitId, unitIds), eq(rooms.status, "ACTIVE"), ne(bedspaces.status, "RETIRED"))) : [],
    db.select({ categoryId: bookings.categoryId, bedspaceId: bookingOccupants.bedspaceId, unitId: bookingOccupants.unitId })
      .from(bookings).innerJoin(bookingOccupants, eq(bookingOccupants.bookingId, bookings.id))
      .where(and(inArray(bookings.categoryId, categoryIds), eq(bookings.paymentStatus, "PAID"), ne(bookings.accommodationStatus, "CANCELLED"))),
    unitIds.length ? db.select({ unitId: privateUnitAllocations.unitId }).from(privateUnitAllocations)
      .innerJoin(bookings, eq(bookings.id, privateUnitAllocations.bookingId))
      .where(and(
        inArray(privateUnitAllocations.unitId, unitIds),
        sql`${privateUnitAllocations.releasedAt} is null`,
        eq(bookings.paymentStatus, "PAID"),
        ne(bookings.accommodationStatus, "CANCELLED"),
      )) : [],
    unitIds.length ? db.select({ unitId: inventoryHolds.unitId, bookingId: bookings.id, reference: bookings.reference, paymentStatus: bookings.paymentStatus, amountMinor: bookings.amountMinor })
      .from(inventoryHolds).leftJoin(bookings, eq(bookings.id, inventoryHolds.bookingId))
      .where(and(inArray(inventoryHolds.unitId, unitIds), sql`${inventoryHolds.expiresAt} > now()`)) : [],
    db.select({ categoryId: bookings.categoryId,
      paidBookings: sql<number>`count(*) filter (where ${bookings.paymentStatus} = 'PAID' and ${bookings.accommodationStatus} <> 'CANCELLED' and ${bookings.isComplimentary} = false)`.mapWith(Number),
      receivedMinor: sql<number>`coalesce(sum(${bookings.amountMinor}) filter (where ${bookings.paymentStatus} = 'PAID' and ${bookings.accommodationStatus} <> 'CANCELLED' and ${bookings.isComplimentary} = false), 0)`.mapWith(Number),
      refundedMinor: sql<number>`coalesce(sum(${bookings.amountMinor}) filter (where ${bookings.paymentStatus} = 'REFUNDED'), 0)`.mapWith(Number),
    }).from(bookings).where(inArray(bookings.categoryId, categoryIds)).groupBy(bookings.categoryId),
  ]);
  const bedHolds = spaceRows.length ? await db.select({ bedspaceId: inventoryHolds.bedspaceId, bookingId: bookings.id, reference: bookings.reference, paymentStatus: bookings.paymentStatus, amountMinor: bookings.amountMinor })
    .from(inventoryHolds).leftJoin(bookings, eq(bookings.id, inventoryHolds.bookingId))
    .where(and(inArray(inventoryHolds.bedspaceId, spaceRows.map((space) => space.bedspaceId)), sql`${inventoryHolds.expiresAt} > now()`)) : [];
  const spacesByCategory = new Map<string, Array<{ id: string; roomId: string; status: string }>>();
  const roomsWithInventoryByCategory = new Map<string, Set<string>>();
  const categoryByUnit = new Map(unitRows.map((unit) => [unit.id, unit.categoryId]));
  const categoryByRoom = new Map<string, string>();
  for (const room of roomRows) {
    const categoryId = categoryByUnit.get(room.unitId);
    if (!categoryId) continue;
    categoryByRoom.set(room.roomId, categoryId);
  }
  for (const space of spaceRows) {
    const categoryId = categoryByRoom.get(space.roomId);
    if (!categoryId) continue;
    // A room only counts as active shared inventory while it still has at
    // least one non-retired bedspace. Retired bedspace rows are historical
    // records and must not inflate the room count in the lodge summary.
    const roomSet = roomsWithInventoryByCategory.get(categoryId) ?? new Set<string>();
    roomSet.add(space.roomId);
    roomsWithInventoryByCategory.set(categoryId, roomSet);
    const list = spacesByCategory.get(categoryId) ?? []; list.push({ id: space.bedspaceId, roomId: space.roomId, status: space.status }); spacesByCategory.set(categoryId, list);
  }
  const assignedBedspaces = new Set(allocations.map((row) => row.bedspaceId).filter((id): id is string => id !== null));
  const assignedUnits = new Set([...allocations.map((row) => row.unitId).filter((id): id is string => id !== null), ...unitAllocations.map((row) => row.unitId)]);
  const heldBedspaces = new Set(bedHolds.map((row) => row.bedspaceId).filter((id): id is string => id !== null));
  const heldUnits = new Set(unitHolds.map((row) => row.unitId).filter((id): id is string => id !== null));
  const statsByCategory = new Map(bookingStats.map((row) => [row.categoryId, row]));
  const heldCheckoutsByCategory = new Map<string, Map<string, { bookingId: string; reference: string; paymentStatus: string; amountMinor: number; spaces: number }>>();
  const addHeldCheckout = (categoryId: string | undefined, hold: { bookingId: string | null; reference: string | null; paymentStatus: string | null; amountMinor: number | null }) => {
    if (!categoryId || !hold.bookingId || !hold.reference || !hold.paymentStatus) return;
    const byBooking = heldCheckoutsByCategory.get(categoryId) ?? new Map();
    const current = byBooking.get(hold.bookingId) ?? { bookingId: hold.bookingId, reference: hold.reference, paymentStatus: hold.paymentStatus, amountMinor: hold.amountMinor ?? 0, spaces: 0 };
    current.spaces += 1;
    byBooking.set(hold.bookingId, current);
    heldCheckoutsByCategory.set(categoryId, byBooking);
  };
  for (const hold of unitHolds) addHeldCheckout(categoryByUnit.get(hold.unitId ?? ""), hold);
  const categoryByBedspace = new Map<string, string>();
  for (const [categoryId, spaces] of spacesByCategory) for (const space of spaces) categoryByBedspace.set(space.id, categoryId);
  for (const hold of bedHolds) addHeldCheckout(categoryByBedspace.get(hold.bedspaceId ?? ""), hold);
  return apartments.map((apartment) => {
    const categoryUnits = unitRows.filter((unit) => unit.categoryId === apartment.categoryId);
    const stats = statsByCategory.get(apartment.categoryId);
    if (apartment.mode === "SHARED") {
      const spaces = spacesByCategory.get(apartment.categoryId) ?? [];
      const occupied = spaces.filter((space) => assignedBedspaces.has(space.id)).length;
      const held = spaces.filter((space) => !assignedBedspaces.has(space.id) && heldBedspaces.has(space.id)).length;
      const available = spaces.filter((space) => space.status === "AVAILABLE" && !assignedBedspaces.has(space.id) && !heldBedspaces.has(space.id)).length;
      const roomsLeft = new Set(spaces.filter((space) => space.status === "AVAILABLE" && !assignedBedspaces.has(space.id) && !heldBedspaces.has(space.id)).map((space) => space.roomId)).size;
      return { unitId: apartment.unitId, categoryId: apartment.categoryId, name: apartment.name, mode: apartment.mode, listingStatus: apartment.listingStatus,
        roomsOrUnits: [...(roomsWithInventoryByCategory.get(apartment.categoryId) ?? [])].length, roomsLeft, totalSpaces: spaces.length, available, held, occupied,
        heldCheckouts: [...(heldCheckoutsByCategory.get(apartment.categoryId)?.values() ?? [])],
        paidBookings: stats?.paidBookings ?? 0, receivedMinor: stats?.receivedMinor ?? 0, refundedMinor: stats?.refundedMinor ?? 0 };
    }
    const occupied = categoryUnits.filter((unit) => assignedUnits.has(unit.id)).length;
    const held = categoryUnits.filter((unit) => !assignedUnits.has(unit.id) && heldUnits.has(unit.id)).length;
    const available = categoryUnits.filter((unit) => !assignedUnits.has(unit.id) && !heldUnits.has(unit.id)).length;
    return { unitId: apartment.unitId, categoryId: apartment.categoryId, name: apartment.name, mode: apartment.mode, listingStatus: apartment.listingStatus,
      roomsOrUnits: categoryUnits.length, roomsLeft: available, totalSpaces: categoryUnits.length, available, held, occupied,
      heldCheckouts: [...(heldCheckoutsByCategory.get(apartment.categoryId)?.values() ?? [])],
      paidBookings: stats?.paidBookings ?? 0, receivedMinor: stats?.receivedMinor ?? 0, refundedMinor: stats?.refundedMinor ?? 0 };
  });
}

export interface ApartmentRoomDetail {
  room: typeof rooms.$inferSelect;
  bedspaceList: Array<(typeof bedspaces.$inferSelect) & { availability: "AVAILABLE" | "OCCUPIED" | "HELD" | "BLOCKED" | "MAINTENANCE" | "RETIRED" }>;
}

export interface ApartmentDetail {
  unit: typeof accommodationUnits.$inferSelect;
  category: typeof accommodationCategories.$inferSelect;
  rooms: ApartmentRoomDetail[];
  facilityIds: string[];
  overviewFacilityIds: string[];
}

export async function getApartmentDetail(unitId: string): Promise<ApartmentDetail | null> {
  const db = getDb();
  const [unit] = await db.select().from(accommodationUnits).where(eq(accommodationUnits.id, unitId)).limit(1);
  if (!unit) return null;
  const [category] = await db.select().from(accommodationCategories).where(eq(accommodationCategories.id, unit.categoryId)).limit(1);
  if (!category) return null;

  const roomRows = await db.select().from(rooms).where(and(eq(rooms.unitId, unitId), ne(rooms.status, "INACTIVE"))).orderBy(sql`length(${rooms.code})`, rooms.code);
  const bedspaceRows = roomRows.length
    ? await db.select().from(bedspaces).where(inArray(bedspaces.roomId, roomRows.map((room) => room.id))).orderBy(sql`length(${bedspaces.letter})`, bedspaces.letter)
    : [];
  const activeBedspaceIds = bedspaceRows.filter((space) => space.status !== "RETIRED").map((space) => space.id);
  const now = new Date();
  const [paidAssignments, activeHolds] = activeBedspaceIds.length ? await Promise.all([
    db.select({ bedspaceId: bookingOccupants.bedspaceId })
      .from(bookingOccupants)
      .innerJoin(bookings, eq(bookings.id, bookingOccupants.bookingId))
      .where(and(inArray(bookingOccupants.bedspaceId, activeBedspaceIds), eq(bookings.paymentStatus, "PAID"), sql`${bookings.accommodationStatus} <> 'CANCELLED'`)),
    db.select({ bedspaceId: inventoryHolds.bedspaceId })
      .from(inventoryHolds)
      .where(and(inArray(inventoryHolds.bedspaceId, activeBedspaceIds), sql`${inventoryHolds.expiresAt} > ${now}`)),
  ]) : [[], []];
  const paidBedspaceIds = new Set(paidAssignments.map((row) => row.bedspaceId).filter((id): id is string => id !== null));
  const heldBedspaceIds = new Set(activeHolds.map((row) => row.bedspaceId).filter((id): id is string => id !== null));
  const bedspacesByRoom = new Map<string, ApartmentRoomDetail["bedspaceList"]>();
  for (const bedspace of bedspaceRows) {
    const availability = bedspace.status !== "AVAILABLE" ? bedspace.status
      : paidBedspaceIds.has(bedspace.id) ? "OCCUPIED"
        : heldBedspaceIds.has(bedspace.id) ? "HELD" : "AVAILABLE";
    const roomBedspaces = bedspacesByRoom.get(bedspace.roomId) ?? [];
    roomBedspaces.push({ ...bedspace, availability });
    bedspacesByRoom.set(bedspace.roomId, roomBedspaces);
  }
  const roomDetails: ApartmentRoomDetail[] = roomRows.map((room) => ({ room, bedspaceList: bedspacesByRoom.get(room.id) ?? [] }));

  const facilityRows = await db.select({ facilityId: unitFacilities.facilityId }).from(unitFacilities).where(eq(unitFacilities.unitId, unitId));
  const overviewRows = await db.select({ facilityId: unitOverviewFacilities.facilityId }).from(unitOverviewFacilities).where(eq(unitOverviewFacilities.unitId, unitId));

  return { unit, category, rooms: roomDetails, facilityIds: facilityRows.map((f) => f.facilityId), overviewFacilityIds: overviewRows.map((f) => f.facilityId) };
}

export interface ApartmentInventorySummary { stock: number; available: number; protected: number; priceNaira: number }

export async function getApartmentInventory(unitId: string): Promise<ApartmentInventorySummary | null> {
  const db = getDb();
  await db.transaction((tx) => sweepExpiredHolds(tx));
  const [unit] = await db.select().from(accommodationUnits).where(eq(accommodationUnits.id, unitId)).limit(1);
  if (!unit) return null;
  const [category] = await db.select().from(accommodationCategories).where(eq(accommodationCategories.id, unit.categoryId)).limit(1);
  if (!category) return null;
  if (category.mode === "PRIVATE") {
    const units = await db.select({ id: accommodationUnits.id }).from(accommodationUnits).where(and(eq(accommodationUnits.categoryId, category.id), eq(accommodationUnits.status, "ACTIVE")));
    const ids = units.map((row) => row.id);
    if (!ids.length) return { stock: 0, available: 0, protected: 0, priceNaira: category.defaultPriceMinor / 100 };
    const now = new Date();
    const [allocations, holds] = await Promise.all([
      db.select({ id: privateUnitAllocations.unitId }).from(privateUnitAllocations).where(and(inArray(privateUnitAllocations.unitId, ids), sql`${privateUnitAllocations.releasedAt} is null`)),
      db.select({ id: inventoryHolds.unitId }).from(inventoryHolds).where(and(inArray(inventoryHolds.unitId, ids), sql`${inventoryHolds.expiresAt} > ${now}`)),
    ]);
    const busy = new Set([...allocations.map((row) => row.id), ...holds.map((row) => row.id)]);
    return { stock: ids.length, available: ids.filter((id) => !busy.has(id)).length, protected: busy.size, priceNaira: category.defaultPriceMinor / 100 };
  }
  const roomRows = await db.select({ id: rooms.id }).from(rooms).innerJoin(accommodationUnits, eq(accommodationUnits.id, rooms.unitId)).where(and(eq(accommodationUnits.categoryId, category.id), eq(rooms.status, "ACTIVE"), eq(accommodationUnits.status, "ACTIVE")));
  const ids = roomRows.map((row) => row.id);
  if (!ids.length) return { stock: 0, available: 0, protected: 0, priceNaira: category.defaultPriceMinor / 100 };
  const spaces = await db.select({ id: bedspaces.id, status: bedspaces.status }).from(bedspaces).where(and(inArray(bedspaces.roomId, ids), sql`${bedspaces.status} <> 'RETIRED'`));
  const now = new Date();
  const [holds, occupants] = await Promise.all([
    db.select({ id: inventoryHolds.bedspaceId }).from(inventoryHolds).where(and(inArray(inventoryHolds.bedspaceId, spaces.map((space) => space.id)), sql`${inventoryHolds.expiresAt} > ${now}`)),
    db.select({ id: bookingOccupants.bedspaceId }).from(bookingOccupants).innerJoin(bookings, eq(bookings.id, bookingOccupants.bookingId)).where(and(inArray(bookingOccupants.bedspaceId, spaces.map((space) => space.id)), eq(bookings.paymentStatus, "PAID"), sql`${bookings.accommodationStatus} <> 'CANCELLED'`)),
  ]);
  const busy = new Set([...holds.map((row) => row.id), ...occupants.map((row) => row.id)]);
  return { stock: spaces.length, available: spaces.filter((space) => space.status === "AVAILABLE" && !busy.has(space.id)).length, protected: spaces.filter((space) => busy.has(space.id)).length, priceNaira: category.defaultPriceMinor / 100 };
}

export async function updateApartmentInventory(actor: Actor, unitId: string, input: { priceNaira: number; stock: number; minOrder: number; maxOrder: number | null; lowStockAlert: number; listed: boolean }) {
  authorize(actor, "inventory.write");
  if (!Number.isFinite(input.priceNaira) || input.priceNaira <= 0) throw new Error("Enter a valid price.");
  if (!Number.isInteger(input.stock) || input.stock < 0) throw new Error("Stock must be zero or more.");
  if (!Number.isInteger(input.minOrder) || input.minOrder < 1) throw new Error("Minimum order must be at least one.");
  if (input.maxOrder !== null && (!Number.isInteger(input.maxOrder) || input.maxOrder < input.minOrder)) throw new Error("Maximum order must be at least the minimum order.");
  if (!Number.isInteger(input.lowStockAlert) || input.lowStockAlert < 0) throw new Error("Low stock alert must be zero or more.");
  const db = getDb();
  return db.transaction(async (tx) => {
    await sweepExpiredHolds(tx);
    const [unit] = await tx.select().from(accommodationUnits).where(eq(accommodationUnits.id, unitId)).limit(1);
    if (!unit) throw new Error("That apartment could not be found.");
    const [category] = await tx.select().from(accommodationCategories).where(eq(accommodationCategories.id, unit.categoryId)).limit(1);
    if (!category) throw new Error("That apartment could not be found.");
    if (category.mode === "PRIVATE") {
      const units = await tx.select().from(accommodationUnits).where(and(eq(accommodationUnits.categoryId, category.id), eq(accommodationUnits.status, "ACTIVE"))).for("update");
      const ids = units.map((row) => row.id);
      const now = new Date();
      const [allocations, holds] = ids.length ? await Promise.all([
        tx.select({ id: privateUnitAllocations.unitId }).from(privateUnitAllocations).where(and(inArray(privateUnitAllocations.unitId, ids), sql`${privateUnitAllocations.releasedAt} is null`)),
        tx.select({ id: inventoryHolds.unitId }).from(inventoryHolds).where(and(inArray(inventoryHolds.unitId, ids), sql`${inventoryHolds.expiresAt} > ${now}`)),
      ]) : [[], []];
      const protectedIds = new Set([...allocations.map((row) => row.id), ...holds.map((row) => row.id)]);
      if (input.stock < protectedIds.size) throw new Error(`At least ${protectedIds.size} units are booked or held and cannot be removed from stock.`);
      if (input.stock < units.length) {
        const remove = units.filter((row) => !protectedIds.has(row.id)).slice(0, units.length - input.stock);
        if (remove.length !== units.length - input.stock) throw new Error("Could not safely reduce stock while units are being booked.");
        await tx.update(accommodationUnits).set({ status: "INACTIVE", updatedAt: now }).where(inArray(accommodationUnits.id, remove.map((row) => row.id)));
      } else if (input.stock > units.length) {
        const [template] = units.length ? [units[0]] : await tx.select().from(accommodationUnits).where(eq(accommodationUnits.categoryId, category.id)).limit(1);
        if (!template) throw new Error("Add an apartment unit before increasing its stock.");
        const count = input.stock - units.length;
        const clones = Array.from({ length: count }, () => ({ categoryId: category.id, name: template.name, code: `${slugCode(template.name)}${Math.random().toString(36).slice(2, 8).toUpperCase()}`, description: template.description, capacity: template.capacity, images: template.images, bedSpecifications: template.bedSpecifications, bedTypes: template.bedTypes, bedSizes: template.bedSizes, status: "ACTIVE" as const }));
        const created = await tx.insert(accommodationUnits).values(clones).returning({ id: accommodationUnits.id });
        const facilitiesForTemplate = await tx.select({ facilityId: unitFacilities.facilityId }).from(unitFacilities).where(eq(unitFacilities.unitId, template.id));
        const overviewForTemplate = await tx.select({ facilityId: unitOverviewFacilities.facilityId }).from(unitOverviewFacilities).where(eq(unitOverviewFacilities.unitId, template.id));
        if (facilitiesForTemplate.length) await tx.insert(unitFacilities).values(created.flatMap((row) => facilitiesForTemplate.map((facility) => ({ unitId: row.id, facilityId: facility.facilityId }))));
        if (overviewForTemplate.length) await tx.insert(unitOverviewFacilities).values(created.flatMap((row) => overviewForTemplate.map((facility) => ({ unitId: row.id, facilityId: facility.facilityId }))));
      }
    } else {
      const roomsForCategory = await tx.select({ id: rooms.id, name: rooms.name, code: rooms.code, genderRestriction: rooms.genderRestriction }).from(rooms).innerJoin(accommodationUnits, eq(accommodationUnits.id, rooms.unitId)).where(and(eq(accommodationUnits.categoryId, category.id), eq(rooms.status, "ACTIVE"), eq(accommodationUnits.status, "ACTIVE")));
      const roomIds = roomsForCategory.map((row) => row.id);
      const spaces = roomIds.length ? await tx.select().from(bedspaces).where(and(inArray(bedspaces.roomId, roomIds), sql`${bedspaces.status} <> 'RETIRED'`)).for("update") : [];
      if (input.stock < spaces.length) {
        const now = new Date();
        const [holds, occupants] = spaces.length ? await Promise.all([
          tx.select({ id: inventoryHolds.bedspaceId }).from(inventoryHolds).where(and(inArray(inventoryHolds.bedspaceId, spaces.map((space) => space.id)), sql`${inventoryHolds.expiresAt} > ${now}`)),
          tx.select({ id: bookingOccupants.bedspaceId }).from(bookingOccupants).innerJoin(bookings, eq(bookings.id, bookingOccupants.bookingId)).where(and(inArray(bookingOccupants.bedspaceId, spaces.map((space) => space.id)), eq(bookings.paymentStatus, "PAID"), sql`${bookings.accommodationStatus} <> 'CANCELLED'`)),
        ]) : [[], []];
        const protectedIds = new Set([...holds.map((row) => row.id), ...occupants.map((row) => row.id)]);
        if (input.stock < protectedIds.size) throw new Error(`At least ${protectedIds.size} bedspaces are booked or held and cannot be removed from stock.`);
        const retire = spaces.filter((space) => space.status === "AVAILABLE" && !protectedIds.has(space.id)).slice(0, spaces.length - input.stock);
        if (retire.length !== spaces.length - input.stock) throw new Error("Change blocked or occupied bedspace statuses before reducing stock.");
        await tx.update(bedspaces).set({ status: "RETIRED", updatedAt: now }).where(inArray(bedspaces.id, retire.map((space) => space.id)));
      } else if (input.stock > spaces.length) {
        const [targetRoom] = roomsForCategory;
        if (!targetRoom) throw new Error("Add a room before increasing shared bedspace stock.");
        const allLetters = await tx.select({ letter: bedspaces.letter }).from(bedspaces).where(eq(bedspaces.roomId, targetRoom.id));
        const used = new Set(allLetters.map((row) => Number(row.letter)).filter(Number.isFinite));
        let next = 1;
        const values = Array.from({ length: input.stock - spaces.length }, () => { while (used.has(next)) next++; const letter = String(next); used.add(next++); return { roomId: targetRoom.id, letter }; });
        await tx.insert(bedspaces).values(values);
      }
      for (const roomId of new Set(roomsForCategory.map((room) => room.id))) {
        await renumberBedspacesInRoom(tx, roomId);
      }
    }
    await tx.update(accommodationCategories).set({ defaultPriceMinor: Math.round(input.priceNaira * 100), minOrderQuantity: input.minOrder, maxOrderQuantity: input.maxOrder, lowStockAlert: input.lowStockAlert, status: input.listed ? "ACTIVE" : "INACTIVE", updatedAt: new Date() }).where(eq(accommodationCategories.id, category.id));
    await recordAudit(tx, { actor, action: "inventory.apartment_inventory_updated", entityType: "accommodation_category", entityId: category.id, after: input });
  });
}

export async function setApartmentStatus(actor: Actor, unitId: string, status: "ACTIVE" | "INACTIVE") {
  authorize(actor, "inventory.write");
  const db = getDb();
  return db.transaction(async (tx) => {
    const [unit] = await tx.select().from(accommodationUnits).where(eq(accommodationUnits.id, unitId)).limit(1);
    if (!unit) throw new Error("That apartment could not be found.");
    const [category] = await tx.select().from(accommodationCategories).where(eq(accommodationCategories.id, unit.categoryId)).limit(1);
    if (!category) throw new Error("That apartment could not be found.");
    const [updated] = await tx.update(accommodationCategories).set({ status, updatedAt: new Date() }).where(eq(accommodationCategories.id, category.id)).returning();
    await recordAudit(tx, { actor, action: status === "ACTIVE" ? "inventory.apartment_restored" : "inventory.apartment_archived", entityType: "accommodation_category", entityId: category.id, before: category, after: updated });
    return updated;
  });
}

export async function getApartmentOrders(actor: Actor, unitId: string) {
  const db = getDb();
  const [unit] = await db.select({ categoryId: accommodationUnits.categoryId }).from(accommodationUnits).where(eq(accommodationUnits.id, unitId)).limit(1);
  if (!unit) return null;
  const [category] = await db.select({ lodgeId: accommodationCategories.lodgeId, defaultPriceMinor: accommodationCategories.defaultPriceMinor, pricingModel: accommodationCategories.pricingModel }).from(accommodationCategories).where(eq(accommodationCategories.id, unit.categoryId)).limit(1);
  if (!category) return null;
  authorize(actor, "booking.read", { lodgeId: category.lodgeId });
  const rows = await db.select({ reference: bookings.reference, checkoutOrderId: bookings.checkoutOrderId, name: bookings.bookerName, phone: bookings.bookerPhone, email: bookings.bookerEmail, quantity: bookings.occupantCount, amountMinor: bookings.amountMinor, isComplimentary: bookings.isComplimentary, paymentStatus: bookings.paymentStatus, stayStatus: bookings.accommodationStatus, createdAt: bookings.createdAt, orderSubtotalMinor: bookingOrders.subtotalMinor })
    .from(bookings).leftJoin(bookingOrders, eq(bookingOrders.id, bookings.checkoutOrderId)).where(eq(bookings.categoryId, unit.categoryId)).orderBy(sql`${bookings.createdAt} desc`);
  const orderIds = [...new Set(rows.map((row) => row.checkoutOrderId).filter((id): id is string => Boolean(id)))];
  const orderBookings = orderIds.length ? await db.select({ checkoutOrderId: bookings.checkoutOrderId }).from(bookings).where(inArray(bookings.checkoutOrderId, orderIds)) : [];
  const orderCounts = new Map<string, number>();
  for (const row of orderBookings) if (row.checkoutOrderId) orderCounts.set(row.checkoutOrderId, (orderCounts.get(row.checkoutOrderId) ?? 0) + 1);
  return rows.map(({ isComplimentary, ...row }) => ({
    ...row,
    amountMinor: isComplimentary && row.amountMinor === 0
      ? row.checkoutOrderId && orderCounts.get(row.checkoutOrderId) === 1 && row.orderSubtotalMinor
        ? row.orderSubtotalMinor
        : category.defaultPriceMinor * (category.pricingModel === "PER_PERSON" ? row.quantity : 1)
      : row.amountMinor,
  }));
}

export interface UpdateApartmentInput {
  name?: string;
  priceNaira?: number;
  checkInDate?: string;
  checkOutDate?: string;
  images?: string[];
  facilityIds?: string[]; // PRIVATE only
  bedSpecifications?: string[];
  bedTypes?: string[];
  bedSizes?: string[];
  overviewFacilityIds?: string[];
}

export async function updateApartment(actor: Actor, unitId: string, input: UpdateApartmentInput) {
  authorize(actor, "inventory.write");
  if (input.priceNaira !== undefined && (!Number.isFinite(input.priceNaira) || input.priceNaira <= 0)) {
    throw new Error("Enter a valid price.");
  }
  if (input.checkInDate !== undefined || input.checkOutDate !== undefined) validateStayDates(input.checkInDate, input.checkOutDate);
  const db = getDb();
  return db.transaction(async (tx) => {
    const [unit] = await tx.select().from(accommodationUnits).where(eq(accommodationUnits.id, unitId)).limit(1);
    if (!unit) throw new Error("That apartment could not be found.");
    if (input.name !== undefined) {
      const [category] = await tx.select().from(accommodationCategories).where(eq(accommodationCategories.id, unit.categoryId)).limit(1);
      if (category) {
        const [duplicate] = await tx.select({ id: accommodationCategories.id }).from(accommodationCategories).where(and(eq(accommodationCategories.lodgeId, category.lodgeId), ne(accommodationCategories.id, category.id), sql`lower(btrim(${accommodationCategories.name})) = lower(btrim(${input.name}))`)).limit(1);
        if (duplicate) throw new Error("An apartment with this name already exists at this lodge.");
      }
    }
    const categoryUnits = await tx.select({ id: accommodationUnits.id }).from(accommodationUnits).where(eq(accommodationUnits.categoryId, unit.categoryId));
    const categoryUnitIds = categoryUnits.map((row) => row.id);

    if (input.name !== undefined || input.images !== undefined || input.bedSpecifications !== undefined || input.bedTypes !== undefined || input.bedSizes !== undefined) {
      await tx
        .update(accommodationUnits)
        .set({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.images !== undefined ? { images: input.images } : {}),
          ...(input.bedSpecifications !== undefined ? { bedSpecifications: [...new Set(input.bedSpecifications)] } : {}),
          ...(input.bedTypes !== undefined ? { bedTypes: [...new Set(input.bedTypes)] } : {}),
          ...(input.bedSizes !== undefined ? { bedSizes: [...new Set(input.bedSizes)] } : {}),
          updatedAt: new Date(),
        })
        .where(inArray(accommodationUnits.id, categoryUnitIds));
      // Keep the category's own name in step, so it doesn't silently
      // diverge from the apartment name shown everywhere else.
      if (input.name !== undefined) {
        await tx
          .update(accommodationCategories)
          .set({ name: input.name, updatedAt: new Date() })
          .where(eq(accommodationCategories.id, unit.categoryId));
      }
    }

    if (input.priceNaira !== undefined || input.checkInDate !== undefined || input.checkOutDate !== undefined) {
      const priceMinor = input.priceNaira === undefined ? undefined : Math.round(input.priceNaira * 100);
      await tx
        .update(accommodationCategories)
        .set({
          ...(priceMinor !== undefined ? { defaultPriceMinor: priceMinor } : {}),
          ...(input.checkInDate !== undefined ? { checkInDate: input.checkInDate, checkOutDate: input.checkOutDate! } : {}),
          updatedAt: new Date(),
        })
        .where(eq(accommodationCategories.id, unit.categoryId));
    }

    if (input.facilityIds !== undefined) {
      await tx.delete(unitFacilities).where(inArray(unitFacilities.unitId, categoryUnitIds));
      await tx.insert(facilities).values({ name: "Bed", sortOrder: 0 }).onConflictDoNothing({ target: facilities.name });
      const [bedFacility] = await tx
        .select({ id: facilities.id })
        .from(facilities)
        .where(sql`lower(${facilities.name}) = 'bed'`)
        .limit(1);
      const facilityIds = [...new Set([...input.facilityIds, ...(bedFacility ? [bedFacility.id] : [])])];
      if (facilityIds.length) {
        await tx.insert(unitFacilities).values(categoryUnitIds.flatMap((id) => facilityIds.map((facilityId) => ({ unitId: id, facilityId }))));
      }
      const allowedOverview = [...new Set((input.overviewFacilityIds ?? []).filter((id) => facilityIds.includes(id)))];
      await tx.delete(unitOverviewFacilities).where(inArray(unitOverviewFacilities.unitId, categoryUnitIds));
      if (allowedOverview.length) {
        await tx.insert(unitOverviewFacilities).values(categoryUnitIds.flatMap((id) => allowedOverview.map((facilityId) => ({ unitId: id, facilityId }))));
      }
    } else if (input.overviewFacilityIds !== undefined) {
      const selected = await tx.select({ facilityId: unitFacilities.facilityId }).from(unitFacilities).where(eq(unitFacilities.unitId, unitId));
      const selectedIds = selected.map((item) => item.facilityId);
      const allowedOverview = [...new Set(input.overviewFacilityIds.filter((id) => selectedIds.includes(id)))];
      await tx.delete(unitOverviewFacilities).where(inArray(unitOverviewFacilities.unitId, categoryUnitIds));
      if (allowedOverview.length) {
        await tx.insert(unitOverviewFacilities).values(categoryUnitIds.flatMap((id) => allowedOverview.map((facilityId) => ({ unitId: id, facilityId }))));
      }
    }

    await recordAudit(tx, {
      actor,
      action: "inventory.apartment_updated",
      entityType: "accommodation_unit",
      entityId: unitId,
      after: input,
    });
  });
}

/** Hard delete only unused inventory. The FK constraints remain a final safety net. */
export async function deleteApartment(actor: Actor, unitId: string) {
  authorize(actor, "inventory.write");
  const db = getDb();
  return db.transaction(async (tx) => {
    const [unit] = await tx.select().from(accommodationUnits).where(eq(accommodationUnits.id, unitId)).limit(1);
    if (!unit) throw new Error("That apartment could not be found.");
    const [category] = await tx.select().from(accommodationCategories).where(eq(accommodationCategories.id, unit.categoryId)).limit(1);
    if (!category) throw new Error("That apartment could not be found.");
    const [used] = await tx.select({ id: bookings.id }).from(bookings).where(eq(bookings.categoryId, category.id)).limit(1);
    const [coupon] = await tx.select({ categoryId: couponCategories.categoryId }).from(couponCategories).where(eq(couponCategories.categoryId, category.id)).limit(1);
    if (used || coupon) throw new Error("This apartment has booking or promotion history and cannot be deleted. Archive it from its inventory settings instead.");
    const unitRows = await tx.select({ id: accommodationUnits.id }).from(accommodationUnits).where(eq(accommodationUnits.categoryId, category.id));
    const unitIds = unitRows.map((row) => row.id);
    const roomRows = unitIds.length ? await tx.select({ id: rooms.id }).from(rooms).where(inArray(rooms.unitId, unitIds)) : [];
    const roomIds = roomRows.map((row) => row.id);
    const bedRows = roomIds.length ? await tx.select({ id: bedspaces.id }).from(bedspaces).where(inArray(bedspaces.roomId, roomIds)) : [];
    const bedIds = bedRows.map((row) => row.id);
    const occupantFilters = [];
    if (unitIds.length) occupantFilters.push(inArray(bookingOccupants.unitId, unitIds));
    if (roomIds.length) occupantFilters.push(inArray(bookingOccupants.roomId, roomIds));
    if (bedIds.length) occupantFilters.push(inArray(bookingOccupants.bedspaceId, bedIds));
    const [occupant] = occupantFilters.length ? await tx.select({ id: bookingOccupants.id }).from(bookingOccupants).where(or(...occupantFilters)).limit(1) : [];
    const [allocation] = unitIds.length ? await tx.select({ id: privateUnitAllocations.id }).from(privateUnitAllocations).where(inArray(privateUnitAllocations.unitId, unitIds)).limit(1) : [];
    const [history] = bedIds.length ? await tx.select({ id: reallocationHistory.id }).from(reallocationHistory).where(or(inArray(reallocationHistory.fromBedspaceId, bedIds), inArray(reallocationHistory.toBedspaceId, bedIds))).limit(1) : [];
    if (occupant || allocation || history) throw new Error("This apartment has guest allocation history and cannot be deleted. Archive it to preserve its records.");
    if (bedIds.length) await tx.delete(bedspaces).where(inArray(bedspaces.id, bedIds));
    if (roomIds.length) await tx.delete(rooms).where(inArray(rooms.id, roomIds));
    if (unitIds.length) await tx.delete(accommodationUnits).where(inArray(accommodationUnits.id, unitIds));
    await tx.delete(accommodationCategories).where(eq(accommodationCategories.id, category.id));
    await recordAudit(tx, { actor, action: "inventory.apartment_deleted", entityType: "accommodation_category", entityId: category.id, before: { category, units: unitRows } });
    return { categoryId: category.id, lodgeId: category.lodgeId };
  });
}

/** Legacy helper: increase the apartment-wide count so every room stays aligned. */
export async function addBedspacesToRoom(actor: Actor, roomId: string, count: number) {
  authorize(actor, "inventory.write");
  if (!Number.isInteger(count) || count < 1) throw new Error("Enter at least 1 bedspace to add.");
  const db = getDb();
  const [room] = await db.select().from(rooms).where(eq(rooms.id, roomId)).limit(1);
  if (!room) throw new Error("That room could not be found.");
  const spaces = await db.select().from(bedspaces).where(eq(bedspaces.roomId, roomId));
  const activeCount = spaces.filter((space) => space.status !== "RETIRED").length;
  return updateApartmentBedspaceCount(actor, room.unitId, activeCount + count, "Legacy add-bedspaces request");
}

/** Adds a whole new room to an existing shared apartment, e.g. going from 189 to 190 rooms without recreating the apartment. */
export async function addRoomToApartment(actor: Actor, unitId: string, bedspaceCount: number) {
  authorize(actor, "inventory.write");
  if (bedspaceCount < 1) throw new Error("Enter at least 1 bedspace for the new room.");
  const db = getDb();
  return db.transaction(async (tx) => {
    const [unit] = await tx.select().from(accommodationUnits).where(eq(accommodationUnits.id, unitId)).limit(1);
    if (!unit) throw new Error("That apartment could not be found.");
    const [category] = await tx.select().from(accommodationCategories).where(eq(accommodationCategories.id, unit.categoryId)).limit(1);
    if (!category) throw new Error("That apartment's category could not be found.");

    const existingRooms = await tx.select().from(rooms).where(eq(rooms.unitId, unitId));
    const listedRooms = existingRooms.filter((room) => room.status !== "INACTIVE");
    for (const existingRoom of listedRooms) {
      const existingBedspaces = await tx.select().from(bedspaces).where(eq(bedspaces.roomId, existingRoom.id));
      const currentCount = existingBedspaces.filter((space) => space.status !== "RETIRED").length;
      if (currentCount !== bedspaceCount) {
        throw new Error("Apply one bedspace count to all rooms in this apartment before adding another room.");
      }
    }
    const lastIndex = existingRooms.reduce((max, room) => {
      const match = room.code.match(/(\d+)$/);
      return Math.max(max, match ? Number(match[1]) : 0);
    }, 0);
    const nextIndex = lastIndex + 1;
    const [room] = await tx
      .insert(rooms)
      .values({
        unitId,
        name: `Room ${nextIndex}`,
        code: `R${nextIndex}`,
        genderRestriction: category.genderRestriction,
      })
      .returning();
    if (!room) throw new Error("Could not create the room.");

    const values = Array.from({ length: bedspaceCount }, (_, i) => ({ roomId: room.id, letter: bedspaceLabelForIndex(i) }));
    await tx.insert(bedspaces).values(values);

    await recordAudit(tx, {
      actor,
      action: "inventory.room_added_to_apartment",
      entityType: "accommodation_unit",
      entityId: unitId,
      after: { roomName: room.name, bedspaceCount },
    });
  });
}

/** Adds inventory to the category from the lodge summary without editing booking allocations. */
export async function addInventoryToApartmentCategory(actor: Actor, categoryId: string, count: number, templateUnitId: string) {
  authorize(actor, "inventory.write");
  if (!Number.isInteger(count) || count < 1 || count > 50) throw new Error("Add between 1 and 50 rooms or units at a time.");
  const db = getDb();
  return db.transaction(async (tx) => {
    const [category] = await tx.select().from(accommodationCategories).where(eq(accommodationCategories.id, categoryId)).for("update").limit(1);
    if (!category || category.status !== "ACTIVE") throw new Error("This apartment is not currently listed.");
    authorize(actor, "inventory.write", { lodgeId: category.lodgeId });
    const [lodge] = await tx.select({ status: lodges.status }).from(lodges).where(eq(lodges.id, category.lodgeId)).limit(1);
    if (!lodge || lodge.status !== "ACTIVE") throw new Error("Restore the lodge before adding inventory.");
    const [unit] = await tx.select().from(accommodationUnits).where(and(eq(accommodationUnits.id, templateUnitId), eq(accommodationUnits.categoryId, categoryId), eq(accommodationUnits.status, "ACTIVE"))).for("update").limit(1);
    if (!unit) throw new Error("The apartment inventory shown in this row is no longer active. Refresh and try again.");

    if (category.mode === "SHARED") {
      const existingRooms = await tx.select().from(rooms).where(eq(rooms.unitId, unit.id));
      const activeRooms = existingRooms.filter((room) => room.status === "ACTIVE");
      if (!activeRooms.length) throw new Error("Add bedspaces to an existing room before adding rooms here.");
      let bedspaceCount: number | undefined;
      for (const room of activeRooms) {
        const spaces = await tx.select().from(bedspaces).where(eq(bedspaces.roomId, room.id));
        const activeCount = spaces.filter((space) => space.status !== "RETIRED").length;
        if (!activeCount || (bedspaceCount !== undefined && bedspaceCount !== activeCount)) throw new Error("Rooms have different bedspace counts. Make them consistent before adding rooms.");
        bedspaceCount = activeCount;
      }
      const lastIndex = existingRooms.reduce((max, room) => Math.max(max, Number(room.code.match(/(\d+)$/)?.[1] ?? 0)), 0);
      const created = await tx.insert(rooms).values(Array.from({ length: count }, (_, index) => ({
        unitId: unit.id, name: `Room ${lastIndex + index + 1}`, code: `R${lastIndex + index + 1}`, capacity: 0,
        genderRestriction: category.genderRestriction,
      }))).returning({ id: rooms.id, name: rooms.name });
      await tx.insert(bedspaces).values(created.flatMap((room) => Array.from({ length: bedspaceCount! }, (_, index) => ({ roomId: room.id, letter: bedspaceLabelForIndex(index) }))));
      await recordAudit(tx, { actor, action: "inventory.rooms_added_from_lodge_overview", entityType: "accommodation_category", entityId: category.id, after: { roomsAdded: created.length, bedspacesPerRoom: bedspaceCount } });
      return { added: created.length, label: "rooms" };
    }

    const [template] = await tx.select().from(accommodationUnits).where(eq(accommodationUnits.id, unit.id)).limit(1);
    if (!template) throw new Error("Could not load an apartment unit to copy.");
    const created = await tx.insert(accommodationUnits).values(Array.from({ length: count }, () => ({
      categoryId: category.id, name: template.name,
      code: `${template.code.slice(0, 36)}-${Math.random().toString(36).slice(2, 10).toUpperCase()}`,
      description: template.description, capacity: template.capacity, images: template.images,
      bedSpecifications: template.bedSpecifications, bedTypes: template.bedTypes, bedSizes: template.bedSizes, status: "ACTIVE" as const,
    }))).returning({ id: accommodationUnits.id });
    const facilityRows = await tx.select({ facilityId: unitFacilities.facilityId }).from(unitFacilities).where(eq(unitFacilities.unitId, template.id));
    const overviewRows = await tx.select({ facilityId: unitOverviewFacilities.facilityId }).from(unitOverviewFacilities).where(eq(unitOverviewFacilities.unitId, template.id));
    if (facilityRows.length) await tx.insert(unitFacilities).values(created.flatMap((newUnit) => facilityRows.map((row) => ({ unitId: newUnit.id, facilityId: row.facilityId }))));
    if (overviewRows.length) await tx.insert(unitOverviewFacilities).values(created.flatMap((newUnit) => overviewRows.map((row) => ({ unitId: newUnit.id, facilityId: row.facilityId }))));
    await recordAudit(tx, { actor, action: "inventory.units_added_from_lodge_overview", entityType: "accommodation_category", entityId: category.id, after: { unitsAdded: created.length } });
    return { added: created.length, label: "units" };
  });
}
