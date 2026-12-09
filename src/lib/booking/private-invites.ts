import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import type { Tx } from "@/db/client";
import { accommodationCategories, accommodationUnits, bedspaces, events, inventoryHolds, lodges, privateBookingInvites, rooms, unitFacilities, unitOverviewFacilities } from "@/db/schema";
import { authorize } from "@/lib/authz/authorize";
import type { Actor } from "@/lib/authz/authorize";
import { autoHoldBedspaces, autoHoldUnit, holdUnit } from "@/lib/booking/holds";
import { recordAudit } from "@/lib/audit";

export const hashPrivateBookingToken = (token: string) => createHash("sha256").update(token).digest("hex");
const hashToken = hashPrivateBookingToken;

async function addSharedRooms(tx: Tx, actor: Actor, categoryId: string, unitId: string, count: number, bedspacesPerRoom: number, genderRestriction: "ANY" | "MALE" | "FEMALE") {
  const activeRooms = await tx.select().from(rooms).where(and(eq(rooms.unitId, unitId), eq(rooms.status, "ACTIVE")));
  for (const room of activeRooms) {
    const spaces = await tx.select().from(bedspaces).where(eq(bedspaces.roomId, room.id));
    if (spaces.filter((space) => space.status !== "RETIRED").length !== bedspacesPerRoom) {
      throw new Error("New rooms must use the same bedspace count as the existing rooms. Update the apartment’s bedspaces per room first.");
    }
  }
  const allRooms = await tx.select().from(rooms).where(eq(rooms.unitId, unitId));
  const highest = allRooms.reduce((max, room) => Math.max(max, Number(room.code.match(/(\d+)$/)?.[1] ?? 0)), 0);
  const created = await tx.insert(rooms).values(Array.from({ length: count }, (_, index) => ({
    unitId, name: `Room ${highest + index + 1}`, code: `R${highest + index + 1}`, capacity: 0, genderRestriction,
  }))).returning({ id: rooms.id, name: rooms.name });
  await tx.insert(bedspaces).values(created.flatMap((room) => Array.from({ length: bedspacesPerRoom }, (_, index) => ({ roomId: room.id, letter: String(index + 1) }))));
  for (const room of created) await recordAudit(tx, { actor, action: "inventory.room_added_to_apartment", entityType: "accommodation_unit", entityId: unitId, after: { roomName: room.name, bedspaceCount: bedspacesPerRoom, reservedForPrivateInvite: true, categoryId } });
  return created.map((room) => room.id);
}

async function addPrivateUnits(tx: Tx, actor: Actor, categoryId: string, templateId: string, count: number) {
  const [template] = await tx.select().from(accommodationUnits).where(and(eq(accommodationUnits.id, templateId), eq(accommodationUnits.categoryId, categoryId))).limit(1);
  if (!template) throw new Error("Could not find a template apartment unit.");
  const created = await tx.insert(accommodationUnits).values(Array.from({ length: count }, () => ({
    categoryId, name: template.name,
    code: `${template.code.slice(0, 36)}-${randomBytes(4).toString("hex").toUpperCase()}`,
    description: template.description, capacity: template.capacity, images: template.images,
    bedSpecifications: template.bedSpecifications, bedTypes: template.bedTypes, bedSizes: template.bedSizes, status: "ACTIVE" as const,
  }))).returning({ id: accommodationUnits.id });
  const facilities = await tx.select({ facilityId: unitFacilities.facilityId }).from(unitFacilities).where(eq(unitFacilities.unitId, template.id));
  const overview = await tx.select({ facilityId: unitOverviewFacilities.facilityId }).from(unitOverviewFacilities).where(eq(unitOverviewFacilities.unitId, template.id));
  if (facilities.length) await tx.insert(unitFacilities).values(created.flatMap((unit) => facilities.map((facility) => ({ unitId: unit.id, facilityId: facility.facilityId }))));
  if (overview.length) await tx.insert(unitOverviewFacilities).values(created.flatMap((unit) => overview.map((facility) => ({ unitId: unit.id, facilityId: facility.facilityId }))));
  await recordAudit(tx, { actor, action: "inventory.private_units_added_for_invite", entityType: "accommodation_category", entityId: categoryId, after: { unitsAdded: created.length, reservedForPrivateInvite: true } });
  return created.map((unit) => unit.id);
}

export async function createPrivateBookingInvite(actor: Actor, input: {
  categoryId: string; unitId?: string; recipientName: string; recipientEmail: string; recipientGender?: "MALE" | "FEMALE"; quantity?: number; expiresInHours: number;
  addInventory?: { count: number; bedspacesPerRoom?: number };
}) {
  const recipientName = input.recipientName.trim();
  const recipientEmail = input.recipientEmail.trim().toLowerCase();
  if (!recipientName || !recipientEmail || !recipientEmail.includes("@")) throw new Error("Enter the guest's name and a valid email address.");
  if (!input.addInventory && (!Number.isInteger(input.quantity) || input.quantity! < 1 || input.quantity! > 50)) throw new Error("Quantity must be between 1 and 50.");
  if (![1, 6, 12, 24, 48, 72].includes(input.expiresInHours)) throw new Error("Choose a valid link duration.");
  const token = randomBytes(32).toString("base64url");
  const db = getDb();
  const created = await db.transaction(async (tx) => {
    const [category] = await tx.select().from(accommodationCategories).where(eq(accommodationCategories.id, input.categoryId)).for("update").limit(1);
    if (!category || category.status !== "ACTIVE") throw new Error("This apartment is not currently listed.");
    let quantity = input.quantity ?? 0;
    let newRoomIds: string[] = [];
    let newUnitIds: string[] = [];
    if (input.addInventory) {
      if (!input.unitId) throw new Error("Select the apartment whose inventory you want to extend.");
      if (!Number.isInteger(input.addInventory.count) || input.addInventory.count < 1 || input.addInventory.count > 50) throw new Error("Add between 1 and 50 rooms or units at a time.");
      const [unit] = await tx.select().from(accommodationUnits).where(and(eq(accommodationUnits.id, input.unitId), eq(accommodationUnits.categoryId, category.id))).for("update").limit(1);
      if (!unit) throw new Error("Could not find the apartment inventory to extend.");
      if (category.mode === "SHARED") {
        const perRoom = input.addInventory.bedspacesPerRoom;
        if (!Number.isInteger(perRoom) || perRoom! < 1 || perRoom! > 50) throw new Error("Enter between 1 and 50 bedspaces per room.");
        quantity = input.addInventory.count * perRoom!;
        if (quantity > 50) throw new Error("Add no more than 50 bedspaces for one private booking link.");
        newRoomIds = await addSharedRooms(tx, actor, category.id, unit.id, input.addInventory.count, perRoom!, category.genderRestriction);
      } else {
        quantity = input.addInventory.count;
        newUnitIds = await addPrivateUnits(tx, actor, category.id, unit.id, quantity);
      }
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) throw new Error("Quantity must be between 1 and 50.");
    if (quantity < category.minOrderQuantity) throw new Error(`This apartment requires a minimum reservation of ${category.minOrderQuantity}.`);
    if (category.maxOrderQuantity !== null && quantity > category.maxOrderQuantity) throw new Error(`This apartment allows up to ${category.maxOrderQuantity} per order.`);
    const recipientGender = category.mode === "SHARED" ? (category.genderRestriction === "ANY" ? input.recipientGender : category.genderRestriction) : undefined;
    if (category.mode === "SHARED" && recipientGender !== "MALE" && recipientGender !== "FEMALE") throw new Error("Choose the guest gender for the shared apartment invitation.");
    const [lodge] = await tx.select().from(lodges).where(eq(lodges.id, category.lodgeId)).limit(1);
    if (!lodge || lodge.status !== "ACTIVE") throw new Error("The lodge is not currently listed.");
    const [event] = await tx.select().from(events).where(eq(events.id, lodge.eventId)).limit(1);
    if (!event || event.status !== "OPEN") throw new Error("Booking is not currently open for this lodge.");
    authorize(actor, "inventory.write", { lodgeId: lodge.id });
    const expiresAt = new Date(Date.now() + input.expiresInHours * 60 * 60_000);
    const [invite] = await tx.insert(privateBookingInvites).values({
      categoryId: category.id, tokenHash: hashToken(token), recipientName, recipientEmail,
      recipientGender, reservedQuantity: quantity, expiresAt, createdBy: actor.userId,
    }).returning();
    if (!invite) throw new Error("Could not create the private booking link.");

    if (category.mode === "SHARED") {
      const roomsToHold = newRoomIds.length ? newRoomIds : (await tx.select({ id: rooms.id }).from(rooms).innerJoin(accommodationUnits, eq(accommodationUnits.id, rooms.unitId)).where(and(eq(accommodationUnits.categoryId, category.id), eq(accommodationUnits.status, "ACTIVE"), eq(rooms.status, "ACTIVE")))).map((room) => room.id);
      const holdIds = await autoHoldBedspaces(tx, roomsToHold, quantity, Math.max(1, Math.ceil((expiresAt.getTime() - Date.now()) / 60_000)), Array(quantity).fill(recipientGender!));
      await tx.update(inventoryHolds).set({ bookingInviteId: invite.id, expiresAt }).where(inArray(inventoryHolds.id, holdIds));
    } else {
      const units = newUnitIds.length ? newUnitIds.map((id) => ({ id })) : await tx.select({ id: accommodationUnits.id }).from(accommodationUnits).where(and(eq(accommodationUnits.categoryId, category.id), eq(accommodationUnits.status, "ACTIVE")));
      const holdIds: string[] = [];
      for (let i = 0; i < quantity; i++) holdIds.push(newUnitIds.length ? await holdUnit(tx, units[i]!.id, Math.max(1, Math.ceil((expiresAt.getTime() - Date.now()) / 60_000))) : (await autoHoldUnit(tx, units.map((unit) => unit.id), Math.max(1, Math.ceil((expiresAt.getTime() - Date.now()) / 60_000)))).holdId);
      await tx.update(inventoryHolds).set({ bookingInviteId: invite.id, expiresAt }).where(inArray(inventoryHolds.id, holdIds));
    }
    return { id: invite.id, expiresAt, reservedQuantity: quantity, addedRoomCount: newRoomIds.length, addedUnitCount: newUnitIds.length };
  });
  return { ...created, token, url: `${process.env.NEXT_PUBLIC_APP_URL ?? ""}/booking/private/${token}` };
}

export async function listPrivateBookingInvites(actor: Actor, categoryId: string) {
  const [category] = await getDb().select().from(accommodationCategories).where(eq(accommodationCategories.id, categoryId)).limit(1);
  if (!category) throw new Error("Apartment not found.");
  const [lodge] = await getDb().select({ id: lodges.id }).from(lodges).where(eq(lodges.id, category.lodgeId)).limit(1);
  authorize(actor, "inventory.read", { lodgeId: lodge?.id });
  const rows = await getDb().select().from(privateBookingInvites).where(eq(privateBookingInvites.categoryId, categoryId)).orderBy(desc(privateBookingInvites.createdAt));
  const now = new Date();
  return rows.map(({ tokenHash: _tokenHash, ...row }) => ({ ...row, status: row.status === "ACTIVE" && row.expiresAt <= now ? "EXPIRED" : row.status }));
}

export async function cancelPrivateBookingInvite(actor: Actor, inviteId: string) {
  const db = getDb();
  return db.transaction(async (tx) => {
    const [invite] = await tx.select().from(privateBookingInvites).where(eq(privateBookingInvites.id, inviteId)).for("update").limit(1);
    if (!invite) throw new Error("Private booking link not found.");
    const [category] = await tx.select().from(accommodationCategories).where(eq(accommodationCategories.id, invite.categoryId)).limit(1);
    authorize(actor, "inventory.write", { lodgeId: category?.lodgeId });
    if (invite.status !== "ACTIVE") return { cancelled: false };
    await tx.update(privateBookingInvites).set({ status: "CANCELLED" }).where(eq(privateBookingInvites.id, invite.id));
    await tx.delete(inventoryHolds).where(and(eq(inventoryHolds.bookingInviteId, invite.id), isNull(inventoryHolds.bookingId)));
    return { cancelled: true };
  });
}

export async function getPrivateBookingInvite(token: string) {
  if (!token || token.length > 100) return null;
  const [invite] = await getDb().select().from(privateBookingInvites).where(eq(privateBookingInvites.tokenHash, hashToken(token))).limit(1);
  if (!invite || invite.status !== "ACTIVE" || invite.expiresAt <= new Date() || invite.usedQuantity >= invite.reservedQuantity) return null;
  const [category] = await getDb().select().from(accommodationCategories).where(eq(accommodationCategories.id, invite.categoryId)).limit(1);
  if (!category || category.status !== "ACTIVE") return null;
  const [lodge] = await getDb().select().from(lodges).where(eq(lodges.id, category.lodgeId)).limit(1);
  const [event] = lodge ? await getDb().select().from(events).where(eq(events.id, lodge.eventId)).limit(1) : [];
  const remainingHolds = await getDb().select({ id: inventoryHolds.id }).from(inventoryHolds).where(and(eq(inventoryHolds.bookingInviteId, invite.id), isNull(inventoryHolds.bookingId)));
  if (!lodge || !event || remainingHolds.length === 0) return null;
  return { id: invite.id, category, lodge, currency: event.currency, recipientName: invite.recipientName, recipientEmail: invite.recipientEmail, recipientGender: invite.recipientGender, remaining: Math.min(remainingHolds.length, invite.reservedQuantity - invite.usedQuantity), expiresAt: invite.expiresAt };
}

