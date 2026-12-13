import { and, eq, inArray, min, ne, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { accommodationCategories, events, keyCustody, lodges } from "@/db/schema";
import { recordAudit } from "@/lib/audit";
import { authorize, type Actor } from "@/lib/authz/authorize";
import type { Permission } from "@/lib/authz/permissions";

export interface CreateLodgeInput {
  eventId: string;
  name: string;
  slug: string;
  description?: string;
  address?: string;
  contactName?: string;
  contactPhone?: string;
  whatsappGroupUrl?: string | null;
  privateBookingOnly?: boolean;
  familyGroupFriendly?: boolean;
  personalTransportRecommended?: boolean;
  images?: string[];
}

function normalizeWhatsappGroupUrl(value?: string | null): string | null {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return null;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("Enter a valid WhatsApp group invite link.");
  }
  if (url.protocol !== "https:" || url.hostname.toLowerCase() !== "chat.whatsapp.com" || !url.pathname.slice(1)) {
    throw new Error("Use a WhatsApp group invite link from chat.whatsapp.com.");
  }
  return url.toString();
}

/** Slug must be URL-safe: lowercase letters, digits and hyphens only. */
export function isValidSlug(slug: string): boolean {
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug);
}

export async function createLodge(actor: Actor, input: CreateLodgeInput) {
  authorize(actor, "inventory.write");
  if (!isValidSlug(input.slug)) throw new Error("Slug must be lowercase letters, numbers and hyphens only.");

  const db = getDb();
  return db.transaction(async (tx) => {
    const [event] = await tx.select().from(events).where(eq(events.id, input.eventId)).limit(1);
    if (!event) throw new Error("That event could not be found.");
    const [duplicate] = await tx.select({ id: lodges.id }).from(lodges).where(and(eq(lodges.eventId, input.eventId), sql`lower(btrim(${lodges.name})) = lower(btrim(${input.name}))`)).limit(1);
    if (duplicate) throw new Error("A lodge with this name already exists for this event.");

    const [lodge] = await tx
      .insert(lodges)
      .values({
        eventId: input.eventId,
        name: input.name,
        slug: input.slug,
        description: input.description ?? "",
        address: input.address ?? "",
        contactName: input.contactName ?? "",
        contactPhone: input.contactPhone ?? "",
        whatsappGroupUrl: normalizeWhatsappGroupUrl(input.whatsappGroupUrl),
        privateBookingOnly: input.privateBookingOnly ?? false,
        images: input.images ?? [],
      })
      .returning();
    if (!lodge) throw new Error("Could not create the lodge.");

    await recordAudit(tx, {
      actor,
      action: "inventory.lodge_created",
      entityType: "lodge",
      entityId: lodge.id,
      after: lodge,
    });
    return lodge;
  });
}

export interface UpdateLodgeInput {
  name?: string;
  description?: string;
  address?: string;
  proximityKm?: string | null;
  contactName?: string;
  contactPhone?: string;
  whatsappGroupUrl?: string | null;
  privateBookingOnly?: boolean;
  familyGroupFriendly?: boolean;
  personalTransportRecommended?: boolean;
  images?: string[];
}

export async function updateLodge(actor: Actor, lodgeId: string, input: UpdateLodgeInput) {
  authorize(actor, "inventory.write");
  const db = getDb();
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(lodges).where(eq(lodges.id, lodgeId)).limit(1);
    if (!before) throw new Error("That lodge could not be found.");

    if (input.name !== undefined) {
      const [duplicate] = await tx.select({ id: lodges.id }).from(lodges).where(and(eq(lodges.eventId, before.eventId), ne(lodges.id, lodgeId), sql`lower(btrim(${lodges.name})) = lower(btrim(${input.name}))`)).limit(1);
      if (duplicate) throw new Error("A lodge with this name already exists for this event.");
    }

    const update = { ...input, updatedAt: new Date() };
    if (input.whatsappGroupUrl !== undefined) {
      update.whatsappGroupUrl = normalizeWhatsappGroupUrl(input.whatsappGroupUrl);
    }
    const [after] = await tx
      .update(lodges)
      .set(update)
      .where(eq(lodges.id, lodgeId))
      .returning();

    await recordAudit(tx, {
      actor,
      action: "inventory.lodge_updated",
      entityType: "lodge",
      entityId: lodgeId,
      before,
      after,
    });
    return after;
  });
}

/** Delete only an unused lodge. Historical inventory must remain available for bookings. */
export async function deleteLodge(actor: Actor, lodgeId: string) {
  authorize(actor, "inventory.write");
  const db = getDb();
  return db.transaction(async (tx) => {
    const [lodge] = await tx.select().from(lodges).where(eq(lodges.id, lodgeId)).limit(1);
    if (!lodge) throw new Error("That lodge could not be found.");
    const [category] = await tx.select({ id: accommodationCategories.id }).from(accommodationCategories).where(eq(accommodationCategories.lodgeId, lodgeId)).limit(1);
    if (category) throw new Error("This lodge still has apartments. Delete its apartments first, or archive the lodge to preserve its history.");
    const [keyRecord] = await tx.select({ id: keyCustody.id }).from(keyCustody).where(eq(keyCustody.lodgeId, lodgeId)).limit(1);
    if (keyRecord) throw new Error("This lodge has key-handover history and cannot be deleted. Archive it to preserve its records.");
    const [after] = await tx.delete(lodges).where(eq(lodges.id, lodgeId)).returning();
    if (!after) throw new Error("Could not delete the lodge.");
    await recordAudit(tx, { actor, action: "inventory.lodge_deleted", entityType: "lodge", entityId: lodgeId, before: lodge });
    return after;
  });
}

/**
 * Lodges are never hard-deleted (historical bookings may reference them via
 * category > unit). Deactivating hides a lodge from new bookings without
 * touching anything it's already tied to.
 */
export async function setLodgeStatus(
  actor: Actor,
  lodgeId: string,
  status: "ACTIVE" | "INACTIVE",
  reason?: string,
) {
  authorize(actor, "inventory.write");

  const db = getDb();
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(lodges).where(eq(lodges.id, lodgeId)).limit(1);
    if (!before) throw new Error("That lodge could not be found.");

    const [after] = await tx
      .update(lodges)
      .set({ status, updatedAt: new Date() })
      .where(eq(lodges.id, lodgeId))
      .returning();

    await recordAudit(tx, {
      actor,
      action: status === "ACTIVE" ? "inventory.lodge_activated" : "inventory.lodge_deactivated",
      entityType: "lodge",
      entityId: lodgeId,
      before,
      after,
      reason,
    });
    return after;
  });
}

export async function listLodges(actor?: Actor) {
  const canSeeAll = actor && (["inventory.read", "booking.read", "support.read"] as Permission[]).some((permission) => actor.globalPermissions.has(permission));
  const visibleIds = actor && !canSeeAll ? [...actor.lodgeIds] : null;
  if (visibleIds && visibleIds.length === 0) return [];
  const query = getDb().select({
    id: lodges.id,
    name: lodges.name,
    address: lodges.address,
    slug: lodges.slug,
    status: lodges.status,
    imageCount: sql<number>`cardinality(${lodges.images})`,
    minimumPriceMinor: min(accommodationCategories.defaultPriceMinor),
  }).from(lodges)
    .leftJoin(accommodationCategories, eq(accommodationCategories.lodgeId, lodges.id))
    .groupBy(lodges.id)
    .orderBy(lodges.name);
  return visibleIds ? query.where(inArray(lodges.id, visibleIds)) : query;
}

export async function getLodge(lodgeId: string) {
  const [row] = await getDb().select().from(lodges).where(eq(lodges.id, lodgeId)).limit(1);
  return row ?? null;
}
