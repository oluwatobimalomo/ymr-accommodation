import { and, eq, gt, inArray, min, ne, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  accommodationCategories,
  accommodationUnits,
  bedspaces,
  bookingOccupants,
  bookings,
  bookingOrders,
  facilities,
  inventoryHolds,
  events,
  privateUnitAllocations,
  lodges,
  rooms,
  unitFacilities,
  unitOverviewFacilities,
} from "@/db/schema";
import { getBookingOperationTimestamps, type BookingOperationTimestamps } from "@/lib/booking/operation-audit";
import { sweepExpiredHolds } from "@/lib/booking/holds";

function coordinatorValue(value: string | null | undefined, lodgeName: string | null | undefined) {
  const text = value?.trim() ?? "";
  const lodge = lodgeName?.trim() ?? "";
  if (!text || !lodge || !text.toLowerCase().startsWith(lodge.toLowerCase())) return text;
  return text.slice(lodge.length).replace(/^\s*[:|–—-]\s*/, "").trim();
}

async function getGuestOperationTimestamps(bookingIds: string[]) {
  if (bookingIds.length === 0) return new Map<string, BookingOperationTimestamps>();
  try {
    return await getBookingOperationTimestamps(bookingIds);
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "unknown";
    console.error("Could not load guest operation history; continuing without audit timestamps.", { code });
    return new Map<string, BookingOperationTimestamps>();
  }
}

export async function listActiveLodges() {
  const db = getDb();
  const [activeLodges, prices, shuttleRows] = await Promise.all([db.select({
    id: lodges.id, name: lodges.name, slug: lodges.slug, description: lodges.description, address: lodges.address, proximityKm: lodges.proximityKm,
    familyGroupFriendly: lodges.familyGroupFriendly,
    imageRefs: sql<string[]>`COALESCE(ARRAY(SELECT CASE WHEN photo.image_value LIKE 'data:image/%' THEN '' ELSE photo.image_value END FROM unnest(${lodges.images}) WITH ORDINALITY AS photo(image_value, image_order) ORDER BY photo.image_order), ARRAY[]::text[])`,
  }).from(lodges).innerJoin(events, eq(events.id, lodges.eventId)).where(and(eq(lodges.status, "ACTIVE"), eq(lodges.privateBookingOnly, false), eq(events.status, "OPEN"))).orderBy(lodges.name), db
    .select({ lodgeId: accommodationCategories.lodgeId, minimumPriceMinor: min(accommodationCategories.defaultPriceMinor), apartmentTypes: sql<number>`count(*)`.mapWith(Number), privateTypes: sql<number>`count(*) filter (where ${accommodationCategories.mode} = 'PRIVATE')`.mapWith(Number), sharedTypes: sql<number>`count(*) filter (where ${accommodationCategories.mode} = 'SHARED')`.mapWith(Number), minimumPricingModel: sql<string>`(array_agg(${accommodationCategories.pricingModel} order by ${accommodationCategories.defaultPriceMinor} asc))[1]` })
    .from(accommodationCategories)
    .innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId))
    .innerJoin(events, eq(events.id, lodges.eventId))
    .where(and(eq(accommodationCategories.status, "ACTIVE"), eq(lodges.status, "ACTIVE"), eq(lodges.privateBookingOnly, false), eq(events.status, "OPEN")))
    .groupBy(accommodationCategories.lodgeId),
    db.select({ lodgeId: accommodationCategories.lodgeId })
      .from(accommodationCategories)
      .innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId))
      .innerJoin(events, eq(events.id, lodges.eventId))
      .innerJoin(accommodationUnits, eq(accommodationUnits.categoryId, accommodationCategories.id))
      .innerJoin(unitFacilities, eq(unitFacilities.unitId, accommodationUnits.id))
      .innerJoin(facilities, eq(facilities.id, unitFacilities.facilityId))
      .where(and(eq(accommodationCategories.status, "ACTIVE"), eq(accommodationUnits.status, "ACTIVE"), eq(lodges.status, "ACTIVE"), eq(lodges.privateBookingOnly, false), eq(events.status, "OPEN"), sql`lower(${facilities.name}) = 'free shuttle to old auditorium'`))]);
  const priceByLodge = new Map(prices.map((price) => [price.lodgeId, price]));
  const shuttleLodgeIds = new Set(shuttleRows.map((row) => row.lodgeId));
  return activeLodges.map((lodge) => {
    const price = priceByLodge.get(lodge.id);
    return { ...lodge, minimumPriceMinor: price?.minimumPriceMinor ?? null, apartmentTypes: price?.apartmentTypes ?? 0, privateTypes: price?.privateTypes ?? 0, sharedTypes: price?.sharedTypes ?? 0, minimumPricingModel: price?.minimumPricingModel ?? null, hasFreeShuttle: shuttleLodgeIds.has(lodge.id) };
  });
}

export async function getLodgeBySlug(slug: string) {
  const [row] = await getDb().select({
    id: lodges.id, name: lodges.name, slug: lodges.slug, status: lodges.status, description: lodges.description, address: lodges.address,
    familyGroupFriendly: lodges.familyGroupFriendly, personalTransportRecommended: lodges.personalTransportRecommended,
    imageCount: sql<number>`COALESCE(cardinality(${lodges.images}), 0)::int`,
    imageRefs: sql<string[]>`COALESCE(ARRAY(SELECT CASE WHEN photo.image_value LIKE 'data:image/%' THEN '' ELSE photo.image_value END FROM unnest(${lodges.images}) WITH ORDINALITY AS photo(image_value, image_order) ORDER BY photo.image_order), ARRAY[]::text[])`,
  }).from(lodges).innerJoin(events, eq(events.id, lodges.eventId)).where(and(eq(lodges.slug, slug), eq(lodges.privateBookingOnly, false), eq(events.status, "OPEN"))).limit(1);
  return row && row.status === "ACTIVE" ? row : null;
}

export async function listActiveCategoriesForLodge(lodgeId: string, options: { sweepHolds?: boolean } = {}) {
  const db = getDb();
  // Clear expired checkout claims before reporting availability so a sold-out
  // card can recover even when no new checkout request has reached the hold path.
  if (options.sweepHolds !== false) await db.transaction((tx) => sweepExpiredHolds(tx));
  const categoryRows = await db
    .select()
    .from(accommodationCategories)
    .where(and(eq(accommodationCategories.lodgeId, lodgeId), eq(accommodationCategories.status, "ACTIVE")))
    .orderBy(accommodationCategories.name)
    .then((rows) => rows.filter((r) => r.status === "ACTIVE"));

  const categoryIds = categoryRows.map((c) => c.id);
  const unitRows = categoryIds.length
    ? await db.select({
      unitId: accommodationUnits.id, categoryId: accommodationUnits.categoryId,
      images: sql<string[]>`COALESCE(ARRAY(SELECT CASE WHEN photo.image_value LIKE 'data:image/%' THEN '' ELSE photo.image_value END FROM unnest(${accommodationUnits.images}) WITH ORDINALITY AS photo(image_value, image_order) ORDER BY photo.image_order), ARRAY[]::text[])`,
      bedSpecifications: accommodationUnits.bedSpecifications, bedTypes: accommodationUnits.bedTypes, bedSizes: accommodationUnits.bedSizes,
    }).from(accommodationUnits).where(and(inArray(accommodationUnits.categoryId, categoryIds), eq(accommodationUnits.status, "ACTIVE"))).orderBy(accommodationUnits.createdAt, accommodationUnits.id)
    : [];
  const unitIds = unitRows.map((unit) => unit.unitId);
  const [facilityRows, overviewRows] = await Promise.all([
    unitIds.length ? db.select({ unitId: unitFacilities.unitId, name: facilities.name }).from(unitFacilities).innerJoin(facilities, eq(facilities.id, unitFacilities.facilityId)).where(inArray(unitFacilities.unitId, unitIds)) : [],
    unitIds.length ? db.select({ unitId: unitOverviewFacilities.unitId, name: facilities.name }).from(unitOverviewFacilities).innerJoin(facilities, eq(facilities.id, unitOverviewFacilities.facilityId)).where(inArray(unitOverviewFacilities.unitId, unitIds)) : [],
  ]);
  const unitByCategory = new Map<string, { image: string | null; images: string[]; bedSpecifications: string[]; bedTypes: string[]; bedSizes: string[]; facilities: string[]; overviewFacilities: string[] }>();
  const unitCategoryById = new Map<string, string>();
  for (const unit of unitRows) {
    unitCategoryById.set(unit.unitId, unit.categoryId);
    const existing = unitByCategory.get(unit.categoryId);
    const current = existing ?? { image: unit.images[0] ?? null, images: [], bedSpecifications: [], bedTypes: [], bedSizes: [], facilities: [], overviewFacilities: [] };
    // Private listings may contain many identical sellable units. Their gallery
    // is shared listing content, so use one representative unit's photos only.
    if (!existing) current.images.push(...unit.images.map((image, index) => image || `/api/public/units/${encodeURIComponent(unit.unitId)}/image?index=${index}`));
    current.bedSpecifications.push(...unit.bedSpecifications);
    current.bedTypes.push(...unit.bedTypes);
    current.bedSizes.push(...unit.bedSizes);
    unitByCategory.set(unit.categoryId, current);
  }
  for (const [rows, field] of [[facilityRows, "facilities"], [overviewRows, "overviewFacilities"]] as const) {
    for (const facility of rows) {
      if (facility.name.trim().toLowerCase() === "bed") continue;
      const categoryId = unitCategoryById.get(facility.unitId);
      const target = categoryId && unitByCategory.get(categoryId);
      if (target && !target[field].includes(facility.name)) target[field].push(facility.name);
    }
  }
  const bedspaceRows = categoryIds.length ? await db.select({
    categoryId: accommodationUnits.categoryId,
    bedspaceId: bedspaces.id,
    bedspaceLetter: bedspaces.letter,
    bedspaceStatus: bedspaces.status,
    roomName: rooms.name,
    floorName: rooms.floorName,
    roomGender: rooms.genderRestriction,
  }).from(accommodationUnits).innerJoin(rooms, eq(rooms.unitId, accommodationUnits.id)).innerJoin(bedspaces, eq(bedspaces.roomId, rooms.id))
    .where(and(inArray(accommodationUnits.categoryId, categoryIds), eq(accommodationUnits.status, "ACTIVE"), eq(rooms.status, "ACTIVE"), ne(bedspaces.status, "RETIRED"))) : [];
  const candidateBedspaceIds = bedspaceRows.map((bedspace) => bedspace.bedspaceId);
  const [paidAssignments, heldBedspaces] = await Promise.all([
    candidateBedspaceIds.length ? db.select({ bedspaceId: bookingOccupants.bedspaceId }).from(bookingOccupants).innerJoin(bookings, eq(bookings.id, bookingOccupants.bookingId))
      .where(and(inArray(bookingOccupants.bedspaceId, candidateBedspaceIds), eq(bookings.paymentStatus, "PAID"), sql`${bookings.accommodationStatus} <> 'CANCELLED'`)) : [],
    candidateBedspaceIds.length ? db.select({ bedspaceId: inventoryHolds.bedspaceId }).from(inventoryHolds)
      .where(and(inArray(inventoryHolds.bedspaceId, candidateBedspaceIds), gt(inventoryHolds.expiresAt, new Date()))) : [],
  ]);
  const paidBedspaceIds = new Set(paidAssignments.map((row) => row.bedspaceId).filter((id): id is string => id !== null));
  const heldBedspaceIds = new Set(heldBedspaces.map((row) => row.bedspaceId).filter((id): id is string => id !== null));
  const bedspacesByCategory = new Map<string, Array<{ id: string; letter: string; roomName: string; floorName: string | null; genderRestriction: string; status: "AVAILABLE" | "OCCUPIED" | "HELD" | "BLOCKED" | "MAINTENANCE" | "RETIRED" }>>();
  for (const bedspace of bedspaceRows) {
    const status = bedspace.bedspaceStatus !== "AVAILABLE" ? bedspace.bedspaceStatus as "BLOCKED" | "MAINTENANCE" | "RETIRED"
      : paidBedspaceIds.has(bedspace.bedspaceId) ? "OCCUPIED"
        : heldBedspaceIds.has(bedspace.bedspaceId) ? "HELD" : "AVAILABLE";
    const categoryBedspaces = bedspacesByCategory.get(bedspace.categoryId) ?? [];
    categoryBedspaces.push({
      id: bedspace.bedspaceId, letter: bedspace.bedspaceLetter, roomName: bedspace.roomName, floorName: bedspace.floorName, genderRestriction: bedspace.roomGender, status,
    });
    bedspacesByCategory.set(bedspace.categoryId, categoryBedspaces);
  }

  // Each category maps to (usually) one apartment/unit in the simplified
  // admin model - use its real photo instead of a generic placeholder
  // repeated identically across every category card.
  const privateUnitIds = unitRows.length ? unitRows.map((unit) => unit.unitId) : [];
  const now = new Date();
  const [allocations, privateHolds] = privateUnitIds.length ? await Promise.all([
    db.select({ unitId: privateUnitAllocations.unitId }).from(privateUnitAllocations).where(and(inArray(privateUnitAllocations.unitId, privateUnitIds), sql`${privateUnitAllocations.releasedAt} is null`)),
    db.select({ unitId: inventoryHolds.unitId }).from(inventoryHolds).where(and(inArray(inventoryHolds.unitId, privateUnitIds), gt(inventoryHolds.expiresAt, now))),
  ]) : [[], []];
  const unavailablePrivateIds = new Set([...allocations.map((row) => row.unitId), ...privateHolds.map((row) => row.unitId)]);
  const privateAvailableByCategory = new Map<string, number>();
  for (const unit of unitRows) if (!unavailablePrivateIds.has(unit.unitId)) privateAvailableByCategory.set(unit.categoryId, (privateAvailableByCategory.get(unit.categoryId) ?? 0) + 1);
  const privateStockByCategory = new Map<string, number>();
  for (const unit of unitRows) privateStockByCategory.set(unit.categoryId, (privateStockByCategory.get(unit.categoryId) ?? 0) + 1);
  return categoryRows.map((c) => ({
    ...c,
    image: unitByCategory.get(c.id)?.image ?? undefined,
    images: unitByCategory.get(c.id)?.images ?? [],
    bedSpecifications: unitByCategory.get(c.id)?.bedSpecifications ?? [],
    bedTypes: [...new Set(unitByCategory.get(c.id)?.bedTypes ?? [])],
    bedSizes: [...new Set(unitByCategory.get(c.id)?.bedSizes ?? [])],
    facilities: unitByCategory.get(c.id)?.facilities ?? [],
    overviewFacilities: unitByCategory.get(c.id)?.overviewFacilities ?? [],
    bedspaceOptions: bedspacesByCategory.get(c.id) ?? [],
    availableStock: c.mode === "PRIVATE" ? privateAvailableByCategory.get(c.id) ?? 0 : (bedspacesByCategory.get(c.id) ?? []).filter((bed) => bed.status === "AVAILABLE").length,
    totalStock: c.mode === "PRIVATE" ? privateStockByCategory.get(c.id) ?? 0 : (bedspacesByCategory.get(c.id) ?? []).filter((bed) => bed.status !== "RETIRED").length,
    minOrderQuantity: c.minOrderQuantity,
    maxOrderQuantity: c.maxOrderQuantity,
  }));
}

export async function getCategoryForBooking(categoryId: string, options: { includePrivateLodge?: boolean } = {}) {
  const [category] = await getDb()
    .select()
    .from(accommodationCategories)
    .where(eq(accommodationCategories.id, categoryId))
    .limit(1);
  if (!category || category.status !== "ACTIVE") return null;

  const db = getDb();
  // These reads are independent once we have the category. Run them together
  // so opening a booking page does not wait for a second database round trip.
  const [[lodge], units] = await Promise.all([
    db.select({ id: lodges.id, name: lodges.name, slug: lodges.slug, status: lodges.status, privateBookingOnly: lodges.privateBookingOnly }).from(lodges).where(eq(lodges.id, category.lodgeId)).limit(1),
    db.select({ id: accommodationUnits.id }).from(accommodationUnits).where(and(eq(accommodationUnits.categoryId, categoryId), eq(accommodationUnits.status, "ACTIVE"))),
  ]);
  if (!lodge || lodge.status !== "ACTIVE" || (lodge.privateBookingOnly && !options.includePrivateLodge)) return null;
  const unitIds = units.map((u) => u.id);
  const allRooms = unitIds.length
    ? await db.select().from(rooms).where(and(inArray(rooms.unitId, unitIds), eq(rooms.status, "ACTIVE")))
    : [];
  const roomIds = allRooms.map((r) => r.id);
  const allBedspaces = roomIds.length
    // Retired inventory stays in admin history, but should disappear entirely
    // from the guest picker after an inventory reduction.
    ? await db.select().from(bedspaces).where(and(inArray(bedspaces.roomId, roomIds), ne(bedspaces.status, "RETIRED")))
    : [];

  // The bedspaces.status column describes maintenance/admin state only. A
  // booking does not change it, so derive customer-facing availability from
  // the durable occupant assignment and any unexpired checkout hold.
  const bedspaceIds = allBedspaces.map((b) => b.id);
  const assigned = bedspaceIds.length
    ? await db
        .select({ bedspaceId: bookingOccupants.bedspaceId, paymentStatus: bookings.paymentStatus })
        .from(bookingOccupants)
        .innerJoin(bookings, eq(bookings.id, bookingOccupants.bookingId))
        .where(and(inArray(bookingOccupants.bedspaceId, bedspaceIds), sql`${bookings.accommodationStatus} <> 'CANCELLED'`))
    : [];
  const paidBedspaces = new Set(
    assigned.filter((row) => row.paymentStatus === "PAID").map((row) => row.bedspaceId!),
  );
  const activeHolds = bedspaceIds.length
    ? await db
        .select({ bedspaceId: inventoryHolds.bedspaceId })
        .from(inventoryHolds)
        .where(and(inArray(inventoryHolds.bedspaceId, bedspaceIds), gt(inventoryHolds.expiresAt, new Date())))
    : [];
  const heldBedspaces = new Set(activeHolds.map((row) => row.bedspaceId!));

  const bedspacesByRoom = new Map<string, typeof allBedspaces>();
  for (const bedspace of allBedspaces) {
    const roomBedspaces = bedspacesByRoom.get(bedspace.roomId) ?? [];
    roomBedspaces.push(bedspace);
    bedspacesByRoom.set(bedspace.roomId, roomBedspaces);
  }

  return {
    category,
    lodge,
    rooms: allRooms.map((r) => ({
      ...r,
      bedspaces: (bedspacesByRoom.get(r.id) ?? []).map((b) => ({
          ...b,
          status: b.status !== "AVAILABLE"
            ? b.status
            : paidBedspaces.has(b.id)
              ? "OCCUPIED" as const
              : heldBedspaces.has(b.id)
                ? "HELD" as const
                : "AVAILABLE" as const,
        })),
    })),
  };
}

export async function getBookingByReference(reference: string) {
  const db = getDb();
  const [order] = await db.select().from(bookingOrders).where(eq(bookingOrders.reference, reference)).limit(1);
  if (order) {
    const orderBookings = await db.select().from(bookings).where(eq(bookings.checkoutOrderId, order.id)).orderBy(bookings.createdAt);
    if (!orderBookings.length) return null;
    const bookingIds = orderBookings.map((booking) => booking.id);
    const operatedBookingIds = orderBookings
      .filter((booking) => booking.accommodationStatus === "CHECKED_IN" || booking.accommodationStatus === "CHECKED_OUT")
      .map((booking) => booking.id);
    const categoryIds = [...new Set(orderBookings.map((booking) => booking.categoryId))];
    const [occupants, stays, operationTimestamps] = await Promise.all([
      db.select().from(bookingOccupants).where(inArray(bookingOccupants.bookingId, bookingIds)),
      db.select({ categoryId: accommodationCategories.id, categoryName: accommodationCategories.name, lodgeName: lodges.name, coordinatorName: lodges.contactName, coordinatorPhone: lodges.contactPhone, checkInDate: accommodationCategories.checkInDate, checkOutDate: accommodationCategories.checkOutDate, defaultPriceMinor: accommodationCategories.defaultPriceMinor, pricingModel: accommodationCategories.pricingModel })
        .from(accommodationCategories).innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId)).where(inArray(accommodationCategories.id, categoryIds)),
      getGuestOperationTimestamps(operatedBookingIds),
    ]);
    const bedspaceIds = occupants.map((occupant) => occupant.bedspaceId).filter((id): id is string => id !== null);
    const bedspaceLabels = bedspaceIds.length ? await db.select({ id: bedspaces.id, letter: bedspaces.letter, roomName: rooms.name }).from(bedspaces).innerJoin(rooms, eq(rooms.id, bedspaces.roomId)).where(inArray(bedspaces.id, bedspaceIds)) : [];
    const first = orderBookings[0]!;
    const allPaid = orderBookings.every((booking) => booking.paymentStatus === "PAID");
    const anyCancelled = orderBookings.some((booking) => booking.paymentStatus === "CANCELLED");
    const uniqueValues = (items: string[]) => [...new Set(items.filter(Boolean))];
    const selectedStays = orderBookings.map((booking) => stays.find((stay) => stay.categoryId === booking.categoryId)).filter((stay) => stay !== undefined);
    const items = orderBookings.map((itemBooking, index) => {
      const stay = stays.find((candidate) => candidate.categoryId === itemBooking.categoryId);
      const itemOccupants = occupants.filter((occupant) => occupant.bookingId === itemBooking.id);
      const timestamps = operationTimestamps.get(itemBooking.id);
      const bookingValueMinor = stay?.pricingModel === "PER_PERSON" ? (stay.defaultPriceMinor ?? 0) * itemBooking.occupantCount : stay?.defaultPriceMinor ?? 0;
      return { reference: itemBooking.reference, lodgeName: stay?.lodgeName ?? "Accommodation", apartmentName: stay?.categoryName ?? "Assigned accommodation", amountMinor: itemBooking.amountMinor || (order.isComplimentary ? bookingValueMinor : 0), checkInDate: stay?.checkInDate ?? null, checkOutDate: stay?.checkOutDate ?? null, accommodationStatus: itemBooking.accommodationStatus, actualCheckInAt: timestamps?.checkedInAt?.toISOString() ?? null, actualCheckOutAt: timestamps?.checkedOutAt?.toISOString() ?? null, coordinatorName: coordinatorValue(stay?.coordinatorName, stay?.lodgeName), coordinatorPhone: coordinatorValue(stay?.coordinatorPhone, stay?.lodgeName), occupants: itemOccupants.map((occupant) => ({ name: occupant.name, gender: occupant.gender, allocation: bedspaceLabels.find((bedspace) => bedspace.id === occupant.bedspaceId) ? `BDS ${bedspaceLabels.find((bedspace) => bedspace.id === occupant.bedspaceId)!.letter} · ${bedspaceLabels.find((bedspace) => bedspace.id === occupant.bedspaceId)!.roomName}` : "" })), sequence: index + 1 };
    });
    return {
      booking: {
        ...first,
        reference: order.reference,
        bookerName: order.bookerName,
        bookerPhone: order.bookerPhone,
        bookerEmail: order.bookerEmail,
        amountMinor: order.amountMinor,
        bookingValueMinor: order.isComplimentary ? order.subtotalMinor : order.amountMinor,
        discountMinor: order.discountMinor,
        couponCode: order.couponCode,
        currency: order.currency,
        paymentStatus: allPaid ? "PAID" as const : anyCancelled ? "CANCELLED" as const : order.paymentStatus,
        occupantCount: occupants.length,
        accommodationStatus: allPaid && orderBookings.every((booking) => booking.accommodationStatus === "ALLOCATED") ? "ALLOCATED" as const : first.accommodationStatus,
        allocationStatus: allPaid && orderBookings.every((booking) => booking.allocationStatus === "FULLY_ALLOCATED") ? "FULLY_ALLOCATED" as const : first.allocationStatus,
      },
      isComplimentary: order.isComplimentary,
      occupants,
      items,
      isGift: Boolean(order.giftRecipientName),
      bookerEmail: order.bookerEmail,
      giftRecipient: order.giftRecipientName ? { name: order.giftRecipientName, phone: order.giftRecipientPhone ?? "", email: order.giftRecipientEmail ?? "" } : null,
      categoryName: uniqueValues(orderBookings.map((booking) => stays.find((stay) => stay.categoryId === booking.categoryId)?.categoryName ?? "")).join(", "),
      lodgeName: uniqueValues(selectedStays.map((stay) => stay.lodgeName)).join(", "),
      coordinatorName: uniqueValues(selectedStays.map((stay) => coordinatorValue(stay.coordinatorName, stay.lodgeName) || "Lodge coordinator")).join(" · "),
      coordinatorPhone: uniqueValues(selectedStays.map((stay) => coordinatorValue(stay.coordinatorPhone, stay.lodgeName))).join(" · "),
      checkInDate: selectedStays.length && selectedStays.every((stay) => stay.checkInDate === selectedStays[0]?.checkInDate) ? selectedStays[0]?.checkInDate ?? null : null,
      checkOutDate: selectedStays.length && selectedStays.every((stay) => stay.checkOutDate === selectedStays[0]?.checkOutDate) ? selectedStays[0]?.checkOutDate ?? null : null,
    };
  }
  const [booking] = await db.select().from(bookings).where(eq(bookings.reference, reference)).limit(1);
  if (!booking) return null;
  const hasGuestOperations = booking.accommodationStatus === "CHECKED_IN" || booking.accommodationStatus === "CHECKED_OUT";
  const [occupants, [stay], operationTimestamps] = await Promise.all([
    db.select().from(bookingOccupants).where(eq(bookingOccupants.bookingId, booking.id)),
    db.select({
      categoryName: accommodationCategories.name,
      lodgeName: lodges.name,
      coordinatorName: lodges.contactName,
      coordinatorPhone: lodges.contactPhone,
      checkInDate: accommodationCategories.checkInDate,
      checkOutDate: accommodationCategories.checkOutDate,
      defaultPriceMinor: accommodationCategories.defaultPriceMinor,
      pricingModel: accommodationCategories.pricingModel,
    })
      .from(accommodationCategories)
      .innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId))
      .where(eq(accommodationCategories.id, booking.categoryId))
      .limit(1),
    getGuestOperationTimestamps(hasGuestOperations ? [booking.id] : []),
  ]);
  const bedspaceIds = occupants.map((occupant) => occupant.bedspaceId).filter((id): id is string => id !== null);
  const bedspaceLabels = bedspaceIds.length ? await db.select({ id: bedspaces.id, letter: bedspaces.letter, roomName: rooms.name }).from(bedspaces).innerJoin(rooms, eq(rooms.id, bedspaces.roomId)).where(inArray(bedspaces.id, bedspaceIds)) : [];
  const timestamps = operationTimestamps.get(booking.id);
  const bookingValueMinor = stay?.pricingModel === "PER_PERSON" ? (stay.defaultPriceMinor ?? 0) * booking.occupantCount : stay?.defaultPriceMinor ?? 0;
  const item = { reference: booking.reference, lodgeName: stay?.lodgeName ?? "Accommodation", apartmentName: stay?.categoryName ?? "Assigned accommodation", amountMinor: booking.amountMinor || (booking.isComplimentary ? bookingValueMinor : 0), checkInDate: stay?.checkInDate ?? null, checkOutDate: stay?.checkOutDate ?? null, accommodationStatus: booking.accommodationStatus, actualCheckInAt: timestamps?.checkedInAt?.toISOString() ?? null, actualCheckOutAt: timestamps?.checkedOutAt?.toISOString() ?? null, coordinatorName: coordinatorValue(stay?.coordinatorName, stay?.lodgeName), coordinatorPhone: coordinatorValue(stay?.coordinatorPhone, stay?.lodgeName), occupants: occupants.map((occupant) => ({ name: occupant.name, gender: occupant.gender, allocation: bedspaceLabels.find((bedspace) => bedspace.id === occupant.bedspaceId) ? `BDS ${bedspaceLabels.find((bedspace) => bedspace.id === occupant.bedspaceId)!.letter} · ${bedspaceLabels.find((bedspace) => bedspace.id === occupant.bedspaceId)!.roomName}` : "" })), sequence: 1 };
  return {
    booking,
    bookingValueMinor: booking.isComplimentary ? booking.amountMinor || bookingValueMinor : booking.amountMinor,
    isComplimentary: booking.isComplimentary,
    occupants,
    items: [item],
    isGift: occupants.some((occupant) => occupant.name.trim().toLowerCase() !== booking.bookerName.trim().toLowerCase() || (occupant.phone && occupant.phone.trim() !== booking.bookerPhone.trim()) || (occupant.email && occupant.email.trim().toLowerCase() !== booking.bookerEmail.trim().toLowerCase())),
    bookerEmail: booking.bookerEmail,
    giftRecipient: null,
    categoryName: stay?.categoryName,
    lodgeName: stay?.lodgeName,
    coordinatorName: coordinatorValue(stay?.coordinatorName, stay?.lodgeName),
    coordinatorPhone: coordinatorValue(stay?.coordinatorPhone, stay?.lodgeName),
    checkInDate: stay?.checkInDate ?? null,
    checkOutDate: stay?.checkOutDate ?? null,
  };
}
