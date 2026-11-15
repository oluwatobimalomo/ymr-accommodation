import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { accommodationCategories, events, lodges } from "@/db/schema";

export async function listComplimentaryBookingCategories() {
  return getDb().select({
    id: accommodationCategories.id,
    name: accommodationCategories.name,
    priceMinor: accommodationCategories.defaultPriceMinor,
    mode: accommodationCategories.mode,
    pricingModel: accommodationCategories.pricingModel,
    lodgeId: lodges.id,
    lodgeName: lodges.name,
    eventId: events.id,
    eventName: events.name,
  }).from(accommodationCategories)
    .innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId))
    .innerJoin(events, eq(events.id, lodges.eventId))
    .where(and(eq(accommodationCategories.status, "ACTIVE"), eq(lodges.status, "ACTIVE"), eq(events.status, "OPEN")))
    .orderBy(asc(events.year), asc(lodges.name), asc(accommodationCategories.name));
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
