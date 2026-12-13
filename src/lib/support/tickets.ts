import { and, count, desc, eq, getTableColumns, gte, inArray, lte, or, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { accommodationCategories, bookings, lodges, supportTicketMessages, supportTickets } from "@/db/schema";
import { authorize, authorizeAnyAssignedLodge, type Actor } from "@/lib/authz/authorize";

async function nextTicketReference(): Promise<string> {
  // Simple, readable ticket reference. Collisions are astronomically
  // unlikely (timestamp + random suffix) and the table's unique constraint
  // on reference is the actual backstop.
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `TKT-${Date.now().toString(36).toUpperCase()}-${suffix}`;
}

export interface CreateTicketInput {
  bookingId?: string;
  lodgeId?: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  contactPreference?: "CALL" | "WHATSAPP";
  category: "PAYMENT" | "BOOKING" | "ACCOMMODATION" | "ALLOCATION" | "CHECK_IN" | "KEY" | "REFUND" | "GENERAL";
  subject: string;
  description: string;
}

export class ExistingOpenSupportTicketError extends Error {
  constructor() {
    super("You already have an open support ticket.");
    this.name = "ExistingOpenSupportTicketError";
  }
}

function normalizedTicketIdentity(email: string, phone: string) {
  return {
    email: email.trim().toLowerCase(),
    phone: phone.replace(/\D/g, ""),
  };
}

function matchingOpenTicketConditions(identity: { email: string; phone: string }) {
  const conditions = [];
  if (identity.email) conditions.push(sql`lower(btrim(${supportTickets.customerEmail})) = ${identity.email}`);
  if (identity.phone) conditions.push(sql`regexp_replace(coalesce(${supportTickets.customerPhone}, ''), '\\D', '', 'g') = ${identity.phone}`);
  return conditions;
}

/** Check active duplicates for a friendly response before the slower booking-reference verification. */
export async function hasBlockingSupportTicket(email: string, phone: string) {
  const identity = normalizedTicketIdentity(email, phone);
  const conditions = matchingOpenTicketConditions(identity);
  if (!conditions.length) return false;
  const [ticket] = await getDb().select({ id: supportTickets.id }).from(supportTickets)
    .where(and(inArray(supportTickets.status, ["OPEN", "WAITING_FOR_CUSTOMER", "ESCALATED"]), or(...conditions)))
    .limit(1);
  return Boolean(ticket);
}

/** Anyone can open a ticket - this is the public-facing entry point, no auth required. */
export async function createTicket(input: CreateTicketInput) {
  if (!input.customerName.trim()) throw new Error("Your name is required.");
  if (!input.customerEmail.trim()) throw new Error("Your email is required.");
  if (!input.subject.trim()) throw new Error("A subject is required.");
  if (!input.description.trim()) throw new Error("Please describe the issue.");
  if (!input.customerPhone?.trim()) throw new Error("Please provide a phone number so the lodge coordinator can contact you.");
  const contactPreference = input.contactPreference ?? "WHATSAPP";
  if (contactPreference !== "CALL" && contactPreference !== "WHATSAPP") throw new Error("Choose a valid contact preference.");

  const identity = normalizedTicketIdentity(input.customerEmail, input.customerPhone);
  const conditions = matchingOpenTicketConditions(identity);

  const db = getDb();
  return db.transaction(async (tx) => {
    // Serialize submissions sharing either identity field to avoid two simultaneous posts
    // both passing the duplicate check before either inserts its ticket.
    const identityKeys = [identity.email && `email:${identity.email}`, identity.phone && `phone:${identity.phone}`]
      .filter((key): key is string => Boolean(key))
      .sort();
    for (const key of identityKeys) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`support-ticket:${key}`}, 0))`);
    }
    const [existingOpenTicket] = await tx.select({ id: supportTickets.id }).from(supportTickets)
      .where(and(inArray(supportTickets.status, ["OPEN", "WAITING_FOR_CUSTOMER", "ESCALATED"]), or(...conditions)))
      .limit(1);
    if (existingOpenTicket) throw new ExistingOpenSupportTicketError();

    const reference = await nextTicketReference();
    const [ticket] = await tx
      .insert(supportTickets)
      .values({
        reference,
        bookingId: input.bookingId ?? null,
        lodgeId: input.lodgeId ?? null,
        customerName: input.customerName,
        customerEmail: input.customerEmail,
        customerPhone: input.customerPhone,
        contactPreference,
        category: input.category,
        subject: input.subject,
        description: input.description,
      })
      .returning();
    if (!ticket) throw new Error("Could not create the ticket.");

    await tx.insert(supportTicketMessages).values({
      ticketId: ticket.id,
      authorLabel: input.customerName,
      isStaff: false,
      body: input.description,
    });
    return ticket;
  });
}

export interface TicketFilters {
  status?: string;
  category?: string;
  preference?: string;
  lodgeId?: string;
  from?: string;
  to?: string;
  page?: number;
}

function buildTicketWhere(actor: Actor, filters: TicketFilters = {}) {
  authorizeAnyAssignedLodge(actor, "support.read");
  const where = [];
  const globalAccess = actor.globalPermissions.has("support.read");
  const assignedLodges = [...actor.lodgeIds];
  if (!globalAccess) {
    if (!assignedLodges.length || (filters.lodgeId && !assignedLodges.includes(filters.lodgeId))) where.push(sql`false`);
    else where.push(inArray(sql<string>`coalesce(${supportTickets.lodgeId}, ${accommodationCategories.lodgeId})`, assignedLodges));
  }
  if (["OPEN", "IN_PROGRESS", "WAITING_FOR_CUSTOMER", "ESCALATED", "RESOLVED", "CLOSED"].includes(filters.status ?? "")) where.push(eq(supportTickets.status, filters.status as never));
  if (["PAYMENT", "BOOKING", "ACCOMMODATION", "ALLOCATION", "CHECK_IN", "KEY", "REFUND", "GENERAL"].includes(filters.category ?? "")) where.push(eq(supportTickets.category, filters.category as never));
  if (["CALL", "WHATSAPP"].includes(filters.preference ?? "")) where.push(eq(supportTickets.contactPreference, filters.preference!));
  if (filters.from && !Number.isNaN(Date.parse(filters.from))) where.push(gte(supportTickets.createdAt, new Date(`${filters.from}T00:00:00`)));
  if (filters.to && !Number.isNaN(Date.parse(filters.to))) where.push(lte(supportTickets.createdAt, new Date(`${filters.to}T23:59:59.999`)));
  if (filters.lodgeId && globalAccess) where.push(eq(lodges.id, filters.lodgeId));
  return where;
}

export async function countTickets(actor: Actor, filters: TicketFilters = {}) {
  const where = buildTicketWhere(actor, filters);
  const rows = await getDb()
    .select({ status: supportTickets.status, total: count() })
    .from(supportTickets)
    .leftJoin(bookings, eq(bookings.id, supportTickets.bookingId))
    .leftJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
    .leftJoin(lodges, eq(lodges.id, sql`coalesce(${supportTickets.lodgeId}, ${accommodationCategories.lodgeId})`))
    .where(where.length ? and(...where) : undefined)
    .groupBy(supportTickets.status);
  const result = { total: 0, needsAttention: 0, escalated: 0, closed: 0 };
  for (const row of rows) {
    const total = Number(row.total);
    result.total += total;
    if (!["RESOLVED", "CLOSED"].includes(row.status)) result.needsAttention += total;
    if (row.status === "ESCALATED") result.escalated += total;
    if (row.status === "CLOSED") result.closed += total;
  }
  return result;
}

export async function listTickets(actor: Actor, filters: TicketFilters = {}) {
  const where = buildTicketWhere(actor, filters);
  const db = getDb();
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const pageSize = 50;
  return db
    .select({
      ...getTableColumns(supportTickets),
      lodgeName: lodges.name,
      lodgeContactName: lodges.contactName,
      lodgeContactPhone: lodges.contactPhone,
      latestMessage: sql<string | null>`(select ${supportTicketMessages.body} from ${supportTicketMessages} where ${supportTicketMessages.ticketId} = ${supportTickets.id} order by ${supportTicketMessages.createdAt} desc limit 1)`,
    })
    .from(supportTickets)
    .leftJoin(bookings, eq(bookings.id, supportTickets.bookingId))
    .leftJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
    .leftJoin(lodges, eq(lodges.id, sql`coalesce(${supportTickets.lodgeId}, ${accommodationCategories.lodgeId})`))
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(supportTickets.createdAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);
}

export async function getTicket(actor: Actor, ticketId: string) {
  authorizeAnyAssignedLodge(actor, "support.read");
  const db = getDb();
  const [row] = await db.select({ ticket: supportTickets, lodgeId: sql<string | null>`coalesce(${supportTickets.lodgeId}, ${accommodationCategories.lodgeId})`, lodgeName: lodges.name, contactName: lodges.contactName, contactPhone: lodges.contactPhone })
    .from(supportTickets).leftJoin(bookings, eq(bookings.id, supportTickets.bookingId))
    .leftJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
    .leftJoin(lodges, eq(lodges.id, sql`coalesce(${supportTickets.lodgeId}, ${accommodationCategories.lodgeId})`))
    .where(eq(supportTickets.id, ticketId)).limit(1);
  if (!row) return null;
  authorize(actor, "support.read", { lodgeId: row.lodgeId });
  const ticket = row.ticket;
  const lodge = row.lodgeId && row.lodgeName ? { id: row.lodgeId, name: row.lodgeName, contactName: row.contactName, contactPhone: row.contactPhone } : null;
  const messages = await db
    .select()
    .from(supportTicketMessages)
    .where(eq(supportTicketMessages.ticketId, ticketId))
    .orderBy(supportTicketMessages.createdAt);
  return { ticket, messages, lodge: lodge ?? null };
}

export async function replyToTicket(actor: Actor, ticketId: string, body: string) {
  await authorizeTicket(actor, ticketId, "support.manage");
  if (!body.trim()) throw new Error("A reply cannot be empty.");
  const db = getDb();
  await db.insert(supportTicketMessages).values({ ticketId, authorLabel: actor.name, isStaff: true, body });
  await db.update(supportTickets).set({ updatedAt: new Date() }).where(eq(supportTickets.id, ticketId));
}

export async function setTicketStatus(
  actor: Actor,
  ticketId: string,
  status: "OPEN" | "IN_PROGRESS" | "WAITING_FOR_CUSTOMER" | "ESCALATED" | "RESOLVED" | "CLOSED",
  contactSummary = "",
) {
  await authorizeTicket(actor, ticketId, "support.manage");
  if (!["OPEN", "IN_PROGRESS", "WAITING_FOR_CUSTOMER", "ESCALATED", "RESOLVED", "CLOSED"].includes(status)) throw new Error("Choose a valid support status.");
  const db = getDb();
  await db.transaction(async (tx) => {
    await tx.update(supportTickets).set({ status, updatedAt: new Date() }).where(eq(supportTickets.id, ticketId));
    if (contactSummary.trim()) {
      await tx.insert(supportTicketMessages).values({
        ticketId,
        authorLabel: actor.name,
        isStaff: true,
        body: contactSummary.trim(),
      });
    }
  });
}

export async function getLatestTicketNotification(actor: Actor) {
  authorizeAnyAssignedLodge(actor, "support.read");
  const scope = actor.globalPermissions.has("support.read") ? undefined : [...actor.lodgeIds];
  if (scope && !scope.length) return null;
  const [latest] = await getDb()
    .select({ id: supportTickets.id, reference: supportTickets.reference, createdAt: supportTickets.createdAt })
    .from(supportTickets)
    .leftJoin(bookings, eq(bookings.id, supportTickets.bookingId))
    .leftJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
    .orderBy(desc(supportTickets.createdAt))
    .where(scope ? inArray(sql<string>`coalesce(${supportTickets.lodgeId}, ${accommodationCategories.lodgeId})`, scope) : undefined)
    .limit(1);
  return latest ?? null;
}

async function authorizeTicket(actor: Actor, ticketId: string, permission: "support.manage") {
  const [row] = await getDb().select({ lodgeId: sql<string | null>`coalesce(${supportTickets.lodgeId}, ${accommodationCategories.lodgeId})` })
    .from(supportTickets).leftJoin(bookings, eq(bookings.id, supportTickets.bookingId))
    .leftJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
    .where(eq(supportTickets.id, ticketId)).limit(1);
  if (!row) throw new Error("That support ticket could not be found.");
  authorize(actor, permission, { lodgeId: row.lodgeId });
}

export async function countOpenTickets(actor: Actor): Promise<number> {
  authorizeAnyAssignedLodge(actor, "support.read");
  const assigned = actor.globalPermissions.has("support.read") ? null : [...actor.lodgeIds];
  if (assigned && !assigned.length) return 0;
  const [row] = await getDb()
    .select({ count: sql<number>`count(*)`.mapWith(Number) })
    .from(supportTickets).leftJoin(bookings, eq(bookings.id, supportTickets.bookingId))
    .leftJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
    .where(and(sql`${supportTickets.status} not in ('RESOLVED', 'CLOSED')`, assigned ? inArray(sql<string>`coalesce(${supportTickets.lodgeId}, ${accommodationCategories.lodgeId})`, assigned) : undefined));
  return row!.count;
}

export async function countOpenTicketsSince(actor: Actor, since: Date): Promise<number> {
  authorizeAnyAssignedLodge(actor, "support.read");
  const assigned = actor.globalPermissions.has("support.read") ? null : [...actor.lodgeIds];
  if (assigned && !assigned.length) return 0;
  const [row] = await getDb()
    .select({ count: sql<number>`count(*)`.mapWith(Number) })
    .from(supportTickets).leftJoin(bookings, eq(bookings.id, supportTickets.bookingId))
    .leftJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId))
    .where(and(
      sql`${supportTickets.status} not in ('RESOLVED', 'CLOSED')`,
      gte(supportTickets.createdAt, since),
      assigned ? inArray(sql<string>`coalesce(${supportTickets.lodgeId}, ${accommodationCategories.lodgeId})`, assigned) : undefined,
    ));
  return row!.count;
}
