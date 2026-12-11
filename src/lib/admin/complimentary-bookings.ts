import { and, asc, desc, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { accommodationCategories, bookingOrders, bookings, events, lodges } from "@/db/schema";

export async function listComplimentaryBookingCategories() {
  return getDb().select({
    id: accommodationCategories.id,
    name: accommodationCategories.name,
    priceMinor: accommodationCategories.defaultPriceMinor,
    mode: accommodationCategories.mode,
    pricingModel: accommodationCategories.pricingModel,
    lodgeId: lodges.id,
    lodgeName: lodges.name,
    privateBookingOnly: lodges.privateBookingOnly,
    eventId: events.id,
    eventName: events.name,
  }).from(accommodationCategories)
    .innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId))
    .innerJoin(events, eq(events.id, lodges.eventId))
    .where(and(eq(accommodationCategories.status, "ACTIVE"), eq(lodges.status, "ACTIVE"), eq(events.status, "OPEN")))
    .orderBy(asc(events.year), asc(lodges.name), asc(accommodationCategories.name));
}

export async function listComplimentaryBookings() {
  const rows = await getDb().select({
    id: bookings.id,
    reference: bookings.reference,
    checkoutOrderId: bookings.checkoutOrderId,
    guestName: bookings.bookerName,
    guestEmail: bookings.bookerEmail,
    guestPhone: bookings.bookerPhone,
    amountMinor: bookings.amountMinor,
    occupantCount: bookings.occupantCount,
    paymentStatus: bookings.paymentStatus,
    stayStatus: bookings.accommodationStatus,
    createdAt: bookings.createdAt,
    apartmentName: accommodationCategories.name,
    defaultPriceMinor: accommodationCategories.defaultPriceMinor,
    pricingModel: accommodationCategories.pricingModel,
    lodgeName: lodges.name,
    orderSubtotalMinor: bookingOrders.subtotalMinor,
  }).from(bookings)
    .innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
    .innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId))
    .leftJoin(bookingOrders, eq(bookingOrders.id, bookings.checkoutOrderId))
    .where(eq(bookings.isComplimentary, true))
    .orderBy(desc(bookings.createdAt));
  const orderCounts = new Map<string, number>();
  for (const row of rows) if (row.checkoutOrderId) orderCounts.set(row.checkoutOrderId, (orderCounts.get(row.checkoutOrderId) ?? 0) + 1);
  return rows.map((row) => ({
    ...row,
    amountMinor: row.amountMinor || (row.checkoutOrderId && orderCounts.get(row.checkoutOrderId) === 1 ? row.orderSubtotalMinor ?? 0 : (row.defaultPriceMinor ?? 0) * (row.pricingModel === "PER_PERSON" ? row.occupantCount : 1)),
  }));
}

export async function isComplimentaryCategoryOpen(categoryId: string) {
  const [row] = await getDb().select({ id: accommodationCategories.id })
    .from(accommodationCategories)
    .innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId))
    .innerJoin(events, eq(events.id, lodges.eventId))
    .where(and(eq(accommodationCategories.id, categoryId), eq(accommodationCategories.status, "ACTIVE"), eq(lodges.status, "ACTIVE"), eq(events.status, "OPEN")))
    .limit(1);
  return Boolean(row);
}
