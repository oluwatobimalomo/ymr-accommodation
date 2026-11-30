import { and, count, desc, eq, gte, inArray, lt, sql, sum } from "drizzle-orm";
import { getDb } from "@/db/client";
import { accommodationCategories, bookings, events, lodges } from "@/db/schema";
import type { Actor } from "@/lib/authz/authorize";

export interface BookingReportFilters { from?: string; to?: string; eventId?: string; status?: string; page?: string; all?: boolean; }
function validDate(value?: string) { return value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ? value : undefined; }

export async function getBookingReport(actor: Actor, filters: BookingReportFilters = {}) {
  const db = getDb();
  const from = validDate(filters.from), to = validDate(filters.to);
  const conditions = [];
  if (from) conditions.push(gte(bookings.createdAt, new Date(`${from}T00:00:00.000Z`)));
  if (to) { const until = new Date(`${to}T00:00:00.000Z`); until.setUTCDate(until.getUTCDate() + 1); conditions.push(lt(bookings.createdAt, until)); }
  if (filters.eventId && /^[0-9a-f-]{36}$/i.test(filters.eventId)) conditions.push(eq(bookings.eventId, filters.eventId));
  if (actor.roleKeys.includes("super_admin") && filters.status === "COMPLIMENTARY") conditions.push(eq(bookings.isComplimentary, true));
  else if (["PENDING", "PAID", "FAILED", "REFUNDED", "CANCELLED"].includes(filters.status ?? "")) {
    conditions.push(eq(bookings.paymentStatus, filters.status as never));
  }
  if (!actor.globalPermissions.has("reports.read")) {
    const allowed = [...actor.lodgeIds];
    if (!allowed.length) return { events: [], rows: [], page: 1, pageSize: 25, totalRows: 0, daily: [], summary: { bookings: 0, paid: 0, pending: 0, cancelled: 0, paidAmountMinor: 0, guests: 0 }, comparison: null };
    conditions.push(inArray(lodges.id, allowed));
  }
  const where = conditions.length ? and(...conditions) : undefined;
  const pageSize = filters.all ? 10000 : 25;
  const page = filters.all ? 1 : Math.max(1, Number.parseInt(filters.page ?? "1", 10) || 1);
  let comparisonRange: { from: string; to: string; start: Date; until: Date } | null = null;
  if (from && to) {
    const start = new Date(`${from}T00:00:00.000Z`);
    const end = new Date(`${to}T00:00:00.000Z`);
    const duration = Math.floor((end.getTime() - start.getTime()) / 86400000) + 1;
    if (duration > 0 && duration <= 3660) {
      const previousEnd = new Date(start);
      previousEnd.setUTCDate(previousEnd.getUTCDate() - 1);
      const previousStart = new Date(previousEnd);
      previousStart.setUTCDate(previousStart.getUTCDate() - duration + 1);
      const previousUntil = new Date(previousEnd);
      previousUntil.setUTCDate(previousUntil.getUTCDate() + 1);
      // Date predicates are first; the comparison query carries over event, status, and access scope.
      comparisonRange = { from: previousStart.toISOString().slice(0, 10), to: previousEnd.toISOString().slice(0, 10), start: previousStart, until: previousUntil };
    }
  }
  const comparisonPromise = comparisonRange
    ? db.select({ bookings: count(), paid: sql<number>`count(*) filter (where ${bookings.paymentStatus} = 'PAID' and ${bookings.isComplimentary} = false)`.mapWith(Number), paidAmountMinor: sum(sql`case when ${bookings.paymentStatus} = 'PAID' and ${bookings.isComplimentary} = false then ${bookings.amountMinor} else 0 end`).mapWith(Number), guests: sum(bookings.occupantCount).mapWith(Number) }).from(bookings).innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId)).innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId)).where(and(...conditions.slice((from ? 1 : 0) + (to ? 1 : 0)), gte(bookings.createdAt, comparisonRange.start), lt(bookings.createdAt, comparisonRange.until))).then(([row]) => ({ from: comparisonRange!.from, to: comparisonRange!.to, bookings: Number(row?.bookings ?? 0), paid: Number(row?.paid ?? 0), paidAmountMinor: Number(row?.paidAmountMinor ?? 0), guests: Number(row?.guests ?? 0) }))
    : Promise.resolve(null);
  const base = db.select({ id: bookings.id, reference: bookings.reference, createdAt: bookings.createdAt, eventId: bookings.eventId, eventName: events.name, lodgeId: lodges.id, lodgeName: lodges.name, categoryName: accommodationCategories.name, bookerName: bookings.bookerName, bookerPhone: bookings.bookerPhone, bookerEmail: bookings.bookerEmail, amountMinor: bookings.amountMinor, defaultPriceMinor: accommodationCategories.defaultPriceMinor, pricingModel: accommodationCategories.pricingModel, currency: bookings.currency, paymentStatus: bookings.paymentStatus, isComplimentary: bookings.isComplimentary, accommodationStatus: bookings.accommodationStatus, allocationStatus: bookings.allocationStatus, occupantCount: bookings.occupantCount })
    .from(bookings).innerJoin(events, eq(events.id, bookings.eventId)).innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId)).innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId));
  const [eventRows, rows, [aggregate], daily, comparison] = await Promise.all([
    db.select({ id: events.id, name: events.name }).from(events).orderBy(desc(events.year)),
    base.where(where).orderBy(desc(bookings.createdAt)).limit(pageSize).offset((page - 1) * pageSize),
    db.select({ bookings: count(), paid: sql<number>`count(*) filter (where ${bookings.paymentStatus} = 'PAID' and ${bookings.isComplimentary} = false)`.mapWith(Number), pending: sql<number>`count(*) filter (where ${bookings.paymentStatus} = 'PENDING')`.mapWith(Number), cancelled: sql<number>`count(*) filter (where ${bookings.accommodationStatus} = 'CANCELLED' or ${bookings.paymentStatus} = 'CANCELLED')`.mapWith(Number), paidAmountMinor: sum(sql`case when ${bookings.paymentStatus} = 'PAID' and ${bookings.isComplimentary} = false then ${bookings.amountMinor} else 0 end`).mapWith(Number), guests: sum(bookings.occupantCount).mapWith(Number) }).from(bookings).innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId)).innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId)).where(where),
    db.select({ date: sql<string>`to_char(date_trunc('day', ${bookings.createdAt}), 'YYYY-MM-DD')`, amountMinor: sum(sql`case when ${bookings.paymentStatus} = 'PAID' and ${bookings.isComplimentary} = false then ${bookings.amountMinor} else 0 end`).mapWith(Number), count: count() }).from(bookings).innerJoin(accommodationCategories, eq(accommodationCategories.id, bookings.categoryId)).innerJoin(lodges, eq(lodges.id, accommodationCategories.lodgeId)).where(where).groupBy(sql`date_trunc('day', ${bookings.createdAt})`).orderBy(sql`date_trunc('day', ${bookings.createdAt}) desc`).limit(30),
    comparisonPromise,
  ]);
  const totalRows = Number(aggregate?.bookings ?? 0);
  const visibleRows = rows.map((row) => ({ ...row, amountMinor: row.isComplimentary && row.amountMinor === 0 ? row.defaultPriceMinor * (row.pricingModel === "PER_PERSON" ? row.occupantCount : 1) : row.amountMinor }));
  return { events: eventRows, rows: visibleRows, page, pageSize, totalRows, daily: daily.reverse(), comparison, summary: { bookings: totalRows, paid: Number(aggregate?.paid ?? 0), pending: Number(aggregate?.pending ?? 0), cancelled: Number(aggregate?.cancelled ?? 0), paidAmountMinor: Number(aggregate?.paidAmountMinor ?? 0), guests: Number(aggregate?.guests ?? 0) } };
}

export function csvCell(value: string | number | Date | null | undefined) {
  let text = value instanceof Date ? value.toISOString() : String(value ?? "");
  if (/^[\s]*[=+@\-]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}
