import { randomBytes } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { accommodationCategories, events, lodges, privateLodgeBookingInvites } from "@/db/schema";
import { authorize } from "@/lib/authz/authorize";
import type { Actor } from "@/lib/authz/authorize";
import { hashPrivateBookingToken } from "@/lib/booking/private-invites";
import { recordAudit } from "@/lib/audit";

export async function createPrivateLodgeInvite(actor: Actor, input: { lodgeId: string; categoryId: string; recipientName: string; recipientEmail: string; expiresInHours: number }) {
  const recipientName = input.recipientName.trim();
  const recipientEmail = input.recipientEmail.trim().toLowerCase();
  if (recipientName.length < 2 || recipientName.length > 120) throw new Error("Enter the invited booker's name.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail) || recipientEmail.length > 254) throw new Error("Enter a valid invited booker email.");
  if (![1, 6, 12, 24, 48, 72].includes(input.expiresInHours)) throw new Error("Choose a valid link duration.");
  const token = randomBytes(32).toString("base64url");
  const db = getDb();
  const invite = await db.transaction(async (tx) => {
    const [lodge] = await tx.select().from(lodges).where(eq(lodges.id, input.lodgeId)).for("update").limit(1);
    if (!lodge || lodge.status !== "ACTIVE") throw new Error("The lodge must be active before issuing a booking link.");
    if (!lodge.privateBookingOnly) throw new Error("Enable private booking for this lodge before issuing private links.");
    const [category] = await tx.select().from(accommodationCategories).where(and(eq(accommodationCategories.id, input.categoryId), eq(accommodationCategories.lodgeId, lodge.id))).for("update").limit(1);
    if (!category || category.status !== "ACTIVE") throw new Error("Choose an active apartment in this lodge.");
    const [event] = await tx.select().from(events).where(eq(events.id, lodge.eventId)).limit(1);
    if (!event || event.status !== "OPEN") throw new Error("Booking is not currently open for this lodge.");
    authorize(actor, "inventory.write", { lodgeId: lodge.id });
    const expiresAt = new Date(Date.now() + input.expiresInHours * 60 * 60_000);
    const [created] = await tx.insert(privateLodgeBookingInvites).values({
      lodgeId: lodge.id, categoryId: category.id, tokenHash: hashPrivateBookingToken(token), recipientName, recipientEmail,
      expiresAt, createdBy: actor.userId,
    }).returning({ id: privateLodgeBookingInvites.id, expiresAt: privateLodgeBookingInvites.expiresAt });
    if (!created) throw new Error("Could not create the private lodge link.");
    await recordAudit(tx, { actor, action: "booking.private_lodge_invite_created", entityType: "lodge", entityId: lodge.id, after: { inviteId: created.id, recipientEmail, expiresAt } });
    return created;
  });
  const origin = process.env.NEXT_PUBLIC_APP_URL ?? process.env.APP_ORIGIN ?? "https://accommodation.ymrglobal.org";
  return { ...invite, token, url: `${origin.replace(/\/$/, "")}/booking/private-lodge/${token}` };
}

export async function listPrivateLodgeInvites(actor: Actor, lodgeId: string) {
  const [lodge] = await getDb().select({ id: lodges.id }).from(lodges).where(eq(lodges.id, lodgeId)).limit(1);
  if (!lodge) throw new Error("Lodge not found.");
  authorize(actor, "inventory.read", { lodgeId });
  const rows = await getDb().select({
    id: privateLodgeBookingInvites.id, recipientName: privateLodgeBookingInvites.recipientName,
    categoryId: privateLodgeBookingInvites.categoryId, categoryName: accommodationCategories.name,
    recipientEmail: privateLodgeBookingInvites.recipientEmail, status: privateLodgeBookingInvites.status,
    expiresAt: privateLodgeBookingInvites.expiresAt, createdAt: privateLodgeBookingInvites.createdAt,
  }).from(privateLodgeBookingInvites).leftJoin(accommodationCategories, eq(accommodationCategories.id, privateLodgeBookingInvites.categoryId)).where(eq(privateLodgeBookingInvites.lodgeId, lodgeId)).orderBy(desc(privateLodgeBookingInvites.createdAt));
  const now = new Date();
  return rows.map((row) => ({ ...row, status: row.status === "ACTIVE" && row.expiresAt <= now ? "EXPIRED" : row.status }));
}

export async function cancelPrivateLodgeInvite(actor: Actor, inviteId: string) {
  const db = getDb();
  return db.transaction(async (tx) => {
    const [invite] = await tx.select().from(privateLodgeBookingInvites).where(eq(privateLodgeBookingInvites.id, inviteId)).for("update").limit(1);
    if (!invite) throw new Error("Private lodge link not found.");
    authorize(actor, "inventory.write", { lodgeId: invite.lodgeId });
    if (invite.status !== "ACTIVE") return { cancelled: false };
    await tx.update(privateLodgeBookingInvites).set({ status: "CANCELLED" }).where(eq(privateLodgeBookingInvites.id, invite.id));
    await recordAudit(tx, { actor, action: "booking.private_lodge_invite_cancelled", entityType: "lodge", entityId: invite.lodgeId, before: { inviteId: invite.id, status: invite.status }, after: { status: "CANCELLED" } });
    return { cancelled: true };
  });
}

export async function verifyPrivateLodgeInvite(token: string, enteredEmail: string) {
  if (!token || token.length > 100) return null;
  const email = enteredEmail.trim().toLowerCase();
  const [invite] = await getDb().select().from(privateLodgeBookingInvites)
    .where(eq(privateLodgeBookingInvites.tokenHash, hashPrivateBookingToken(token))).limit(1);
  if (!invite || invite.status !== "ACTIVE" || invite.expiresAt <= new Date() || invite.recipientEmail !== email) return null;
  if (!invite.categoryId) return null;
  const [category] = await getDb().select({ id: accommodationCategories.id }).from(accommodationCategories).where(and(eq(accommodationCategories.id, invite.categoryId), eq(accommodationCategories.lodgeId, invite.lodgeId), eq(accommodationCategories.status, "ACTIVE"))).limit(1);
  const [lodge] = await getDb().select().from(lodges).where(and(eq(lodges.id, invite.lodgeId), eq(lodges.status, "ACTIVE"), eq(lodges.privateBookingOnly, true))).limit(1);
  const [event] = lodge ? await getDb().select().from(events).where(and(eq(events.id, lodge.eventId), eq(events.status, "OPEN"))).limit(1) : [];
  if (!lodge || !event || !category) return null;
  return { invite, lodge, event };
}
