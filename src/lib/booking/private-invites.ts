import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import { accommodationCategories, accommodationUnits, events, inventoryHolds, lodges, privateBookingInvites, rooms } from "@/db/schema";
import { authorize } from "@/lib/authz/authorize";
import type { Actor } from "@/lib/authz/authorize";
import { autoHoldBedspaces, autoHoldUnit } from "@/lib/booking/holds";

export const hashPrivateBookingToken = (token: string) => createHash("sha256").update(token).digest("hex");
const hashToken = hashPrivateBookingToken;

export async function createPrivateBookingInvite(actor: Actor, input: {
  categoryId: string; recipientName: string; recipientEmail: string; recipientGender?: "MALE" | "FEMALE"; quantity: number; expiresInHours: number;
}) {
  const recipientName = input.recipientName.trim();
  const recipientEmail = input.recipientEmail.trim().toLowerCase();
  if (!recipientName || !recipientEmail || !recipientEmail.includes("@")) throw new Error("Enter the guest's name and a valid email address.");
  if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > 50) throw new Error("Quantity must be between 1 and 50.");
  if (![1, 6, 12, 24, 48, 72].includes(input.expiresInHours)) throw new Error("Choose a valid link duration.");
  const token = randomBytes(32).toString("base64url");
  const db = getDb();
  const created = await db.transaction(async (tx) => {
    const [category] = await tx.select().from(accommodationCategories).where(eq(accommodationCategories.id, input.categoryId)).for("update").limit(1);
    if (!category || category.status !== "ACTIVE") throw new Error("This apartment is not currently listed.");
    if (input.quantity < category.minOrderQuantity) throw new Error(`This apartment requires a minimum reservation of ${category.minOrderQuantity}.`);
    if (category.maxOrderQuantity !== null && input.quantity > category.maxOrderQuantity) throw new Error(`This apartment allows up to ${category.maxOrderQuantity} per order.`);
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
      recipientGender, reservedQuantity: input.quantity, expiresAt, createdBy: actor.userId,
    }).returning();
    if (!invite) throw new Error("Could not create the private booking link.");

    if (category.mode === "SHARED") {
      const units = await tx.select({ id: accommodationUnits.id }).from(accommodationUnits).where(and(eq(accommodationUnits.categoryId, category.id), eq(accommodationUnits.status, "ACTIVE")));
      const unitIds = units.map((unit) => unit.id);
      const allRooms = unitIds.length ? await tx.select({ id: rooms.id }).from(rooms).where(and(inArray(rooms.unitId, unitIds), eq(rooms.status, "ACTIVE"))) : [];
      const holdIds = await autoHoldBedspaces(tx, allRooms.map((room) => room.id), input.quantity, Math.max(1, Math.ceil((expiresAt.getTime() - Date.now()) / 60_000)), Array(input.quantity).fill(recipientGender!));
      await tx.update(inventoryHolds).set({ bookingInviteId: invite.id, expiresAt }).where(inArray(inventoryHolds.id, holdIds));
    } else {
      const units = await tx.select({ id: accommodationUnits.id }).from(accommodationUnits).where(eq(accommodationUnits.categoryId, category.id));
      const holdIds: string[] = [];
      for (let i = 0; i < input.quantity; i++) holdIds.push((await autoHoldUnit(tx, units.map((unit) => unit.id), Math.max(1, Math.ceil((expiresAt.getTime() - Date.now()) / 60_000)))).holdId);
      await tx.update(inventoryHolds).set({ bookingInviteId: invite.id, expiresAt }).where(inArray(inventoryHolds.id, holdIds));
    }
    return { id: invite.id, expiresAt };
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

