import { boolean, char, integer, pgTable, text, timestamp, uniqueIndex, uuid, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { accommodationCategories, accommodationUnits, bedspaces, lodges, rooms } from "./inventory";
import { events } from "./events";
import { bookingOrders } from "./booking-orders";
import { users } from "./auth";
import { accommodationStatus, allocationStatus, occupantGender, paymentStatus } from "./enums";

/** A recipient-bound invitation with inventory reserved until its expiry. */
export const privateBookingInvites = pgTable("private_booking_invites", {
  id: uuid("id").primaryKey().defaultRandom(),
  categoryId: uuid("category_id").notNull().references(() => accommodationCategories.id, { onDelete: "restrict" }),
  tokenHash: char("token_hash", { length: 64 }).notNull().unique(),
  recipientName: text("recipient_name").notNull(),
  recipientEmail: text("recipient_email").notNull(),
  recipientGender: occupantGender("recipient_gender"),
  reservedQuantity: integer("reserved_quantity").notNull(),
  usedQuantity: integer("used_quantity").notNull().default(0),
  status: text("status").notNull().default("ACTIVE"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("private_booking_invites_category_created_idx").on(t.categoryId, t.createdAt)]);

/** A reusable lodge-scoped invitation bound to its invited booker's email. */
export const privateLodgeBookingInvites = pgTable("private_lodge_booking_invites", {
  id: uuid("id").primaryKey().defaultRandom(),
  lodgeId: uuid("lodge_id").notNull().references(() => lodges.id, { onDelete: "restrict" }),
  categoryId: uuid("category_id").references(() => accommodationCategories.id, { onDelete: "restrict" }),
  tokenHash: char("token_hash", { length: 64 }).notNull().unique(),
  recipientName: text("recipient_name").notNull(),
  recipientEmail: text("recipient_email").notNull(),
  status: text("status").notNull().default("ACTIVE"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("private_lodge_booking_invites_lodge_created_idx").on(t.lodgeId, t.createdAt), index("private_lodge_booking_invites_category_idx").on(t.categoryId)]);

/**
 * A temporary claim on one piece of inventory while the customer completes
 * payment. Exactly one of bedspaceId / roomId / unitId is set, matching
 * whichever level the category sells at. Existence of a non-expired row IS
 * the "held" state (mirroring how `sessions` works in Phase 1) — there is no
 * separate boolean to drift out of sync. The service layer sweeps expired
 * rows before checking availability, and every insert happens inside a
 * transaction that locks the target row first (see src/lib/booking/holds.ts).
 */
export const inventoryHolds = pgTable("inventory_holds", {
  id: uuid("id").primaryKey().defaultRandom(),
  bookingId: uuid("booking_id").references(() => bookings.id, { onDelete: "cascade" }),
  bookingInviteId: uuid("booking_invite_id").references(() => privateBookingInvites.id, { onDelete: "cascade" }),
  bedspaceId: uuid("bedspace_id").references(() => bedspaces.id, { onDelete: "cascade" }),
  roomId: uuid("room_id").references(() => rooms.id, { onDelete: "cascade" }),
  unitId: uuid("unit_id").references(() => accommodationUnits.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("inventory_holds_invite_idx").on(t.bookingInviteId),
  index("inventory_holds_expires_at_idx").on(t.expiresAt),
  index("inventory_holds_bedspace_idx").on(t.bedspaceId),
  index("inventory_holds_room_idx").on(t.roomId),
  index("inventory_holds_unit_idx").on(t.unitId),
]);

/**
 * Payment, accommodation and allocation status are three separate columns
 * on purpose (brief section 16) — e.g. PAID + UNALLOCATED is a valid, common
 * state right after a successful payment, before staff assign a room.
 */
export const bookings = pgTable("bookings", {
  id: uuid("id").primaryKey().defaultRandom(),
  eventId: uuid("event_id")
    .notNull()
    .references(() => events.id, { onDelete: "restrict" }),
  checkoutOrderId: uuid("checkout_order_id").references(() => bookingOrders.id, { onDelete: "restrict" }),
  reference: text("reference").notNull().unique(),
  categoryId: uuid("category_id")
    .notNull()
    .references(() => accommodationCategories.id, { onDelete: "restrict" }),
  bookerName: text("booker_name").notNull(),
  bookerPhone: text("booker_phone").notNull(),
  bookerEmail: text("booker_email").notNull(),
  occupantCount: integer("occupant_count").notNull(),
  amountMinor: integer("amount_minor").notNull(),
  discountMinor: integer("discount_minor").notNull().default(0),
  couponCode: text("coupon_code"),
  currency: char("currency", { length: 3 }).notNull(),
  paymentStatus: paymentStatus("payment_status").notNull().default("PENDING"),
  isComplimentary: boolean("is_complimentary").notNull().default(false),
  accommodationStatus: accommodationStatus("accommodation_status").notNull().default("UNALLOCATED"),
  allocationStatus: allocationStatus("allocation_status").notNull().default("NOT_ALLOCATED"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("bookings_created_at_idx").on(t.createdAt),
  index("bookings_category_created_idx").on(t.categoryId, t.createdAt),
  index("bookings_event_created_idx").on(t.eventId, t.createdAt),
  index("bookings_payment_created_idx").on(t.paymentStatus, t.createdAt),
]);

/**
 * Every occupant is its own row, independent of the primary booker (brief
 * section 17) — required for gender validation, check-in and key custody.
 * Exactly one of bedspaceId / roomId / unitId is set once allocated; it can
 * start null for a category where the system auto-allocates later.
 */
export const bookingOccupants = pgTable("booking_occupants", {
  id: uuid("id").primaryKey().defaultRandom(),
  bookingId: uuid("booking_id")
    .notNull()
    .references(() => bookings.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  phone: text("phone").notNull().default(""),
  email: text("email").notNull().default(""),
  gender: occupantGender("gender").notNull(),
  bedspaceId: uuid("bedspace_id").references(() => bedspaces.id, { onDelete: "restrict" }),
  roomId: uuid("room_id").references(() => rooms.id, { onDelete: "restrict" }),
  unitId: uuid("unit_id").references(() => accommodationUnits.id, { onDelete: "restrict" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("booking_occupants_booking_id_idx").on(t.bookingId),
  index("booking_occupants_bedspace_idx").on(t.bedspaceId),
]);

/** Immutable history of an occupant's shared-bedspace transfers. */
export const reallocationHistory = pgTable("reallocation_history", {
  id: uuid("id").primaryKey().defaultRandom(),
  bookingId: uuid("booking_id").notNull().references(() => bookings.id, { onDelete: "restrict" }),
  occupantId: uuid("occupant_id").notNull().references(() => bookingOccupants.id, { onDelete: "restrict" }),
  fromBedspaceId: uuid("from_bedspace_id").notNull().references(() => bedspaces.id, { onDelete: "restrict" }),
  toBedspaceId: uuid("to_bedspace_id").notNull().references(() => bedspaces.id, { onDelete: "restrict" }),
  reason: text("reason").notNull(),
  movedAt: timestamp("moved_at", { withTimezone: true }).notNull().defaultNow(),
  movedBy: uuid("moved_by").references(() => users.id, { onDelete: "set null" }),
}, (t) => [
  index("reallocation_history_booking_idx").on(t.bookingId, t.movedAt),
  index("reallocation_history_occupant_idx").on(t.occupantId, t.movedAt),
]);

/**
 * Durable claim for private whole-unit inventory. Multiple occupants from a
 * single booking may share the unit, but only one unreleased booking may own
 * the unit at a time. Temporary inventory_holds still govern checkout expiry.
 */
export const privateUnitAllocations = pgTable(
  "private_unit_allocations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    unitId: uuid("unit_id").notNull().references(() => accommodationUnits.id, { onDelete: "restrict" }),
    bookingId: uuid("booking_id").notNull().references(() => bookings.id, { onDelete: "restrict" }),
    allocatedAt: timestamp("allocated_at", { withTimezone: true }).notNull().defaultNow(),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releaseReason: text("release_reason"),
  },
  (t) => [
    uniqueIndex("private_unit_allocations_active_unit_uq").on(t.unitId).where(sql`${t.releasedAt} is null`),
    uniqueIndex("private_unit_allocations_booking_unit_uq").on(t.bookingId, t.unitId),
    index("private_unit_allocations_booking_idx").on(t.bookingId),
  ],
);

/** In-person collection of an approved accommodation upgrade balance. */
export const bookingBalancePayments = pgTable("booking_balance_payments", {
  id: uuid("id").primaryKey().defaultRandom(),
  bookingId: uuid("booking_id").notNull().references(() => bookings.id, { onDelete: "restrict" }),
  amountMinor: integer("amount_minor").notNull(),
  provider: text("provider").notNull().default("PAYSTACK_TERMINAL"),
  reference: text("reference").notNull().unique(),
  note: text("note").notNull().default(""),
  recordedBy: uuid("recorded_by").references(() => users.id, { onDelete: "set null" }),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("booking_balance_payments_booking_idx").on(t.bookingId, t.recordedAt)]);
