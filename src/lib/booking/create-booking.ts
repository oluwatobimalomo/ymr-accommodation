import { and, eq, inArray, isNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  accommodationCategories,
  accommodationUnits,
  bedspaces,
  bookingOccupants,
  bookings,
  bookingOrders,
  events,
  inventoryHolds,
  lodges,
  privateBookingInvites,
  privateLodgeBookingInvites,
  rooms,
} from "@/db/schema";
import { autoHoldBedspaces, autoHoldUnit, holdBedspace, holdEntireRoom, holdUnit, InventoryUnavailableError } from "./holds";
import { nextBookingReference } from "./reference";
import { recordAudit } from "@/lib/audit";
import { quoteCoupon, recordBookingCouponRedemption, recordOrderCouponRedemption } from "@/lib/coupons/coupons";
import { enqueueBookingEmails } from "@/lib/payments/confirm-payment";
import { processPendingEmails } from "@/lib/email/outbox";
import type { Actor } from "@/lib/authz/authorize";
import { hashPrivateBookingToken } from "./private-invites";

export interface OccupantInput {
  name: string;
  phone?: string;
  email?: string;
  gender: "MALE" | "FEMALE" | "UNSPECIFIED";
  /** Required when the category lets the customer pick the exact bedspace. */
  bedspaceId?: string;
}

export interface CreateBookingInput {
  categoryId: string;
  bookerName: string;
  bookerPhone: string;
  bookerEmail: string;
  occupants: OccupantInput[];
  /** SHARED + allowEntireRoomBooking: book every bedspace in this room at once. */
  entireRoomId?: string;
  /** PRIVATE + customerSelectsRoom: the specific unit the customer chose. */
  unitId?: string;
  couponCode?: string;
}

export interface CreateBookingResult {
  reference: string;
  bookingId: string;
  amountMinor: number;
  currency: string;
}

export interface CreateBookingOrderInput {
  bookerName: string;
  bookerPhone: string;
  bookerEmail: string;
  giftRecipient?: { name: string; phone: string; email: string };
  items: Array<Omit<CreateBookingInput, "bookerName" | "bookerPhone" | "bookerEmail" | "couponCode">>;
  couponCode?: string;
  /** Internal checkout-only token for a recipient-bound invitation. */
  privateInviteToken?: string;
  /** Lodge-level invitation: recipient email is identity; bookerEmail may differ. */
  privateLodgeInviteToken?: string;
  invitedBookerEmail?: string;
}

export interface CreateBookingOrderResult {
  reference: string;
  amountMinor: number;
  currency: string;
  bookings: CreateBookingResult[];
}

type Assignment = { bedspaceId?: string; unitId?: string };

function assertNonEmptyName(value: string, field: string) {
  if (!value.trim()) throw new Error(`${field} is required.`);
}

/**
 * Orchestrates one booking end to end: validate, hold inventory, generate
 * the reference, write booking + occupant rows, all inside one transaction.
 * Payment is Phase 4 — this leaves the booking at paymentStatus PENDING.
 *
 * Scope note: PRIVATE categories are handled at the whole-UNIT level only
 * (matching every private example in the brief, e.g. "Chalet A" with no
 * room breakdown). A private category that also breaks into individual
 * bookable rooms would need a small follow-up; the schema already supports
 * it (holdRoom exists), this orchestration function just doesn't call it yet.
 */
export async function createBooking(input: CreateBookingInput): Promise<CreateBookingResult> {
  const db = getDb();
  return db.transaction(async (tx) => createBookingInTransaction(tx, input));
}

export async function createBookingOrder(input: CreateBookingOrderInput): Promise<CreateBookingOrderResult> {
  return createBookingOrderInternal(input);
}

export async function createComplimentaryBookingOrder(
  actor: Actor,
  input: CreateBookingOrderInput & { reason: string },
): Promise<CreateBookingOrderResult> {
  if (!actor.roleKeys.includes("super_admin")) throw new Error("Only a Super Admin can create complimentary bookings.");
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 500) throw new Error("Enter a complimentary booking reason between 5 and 500 characters.");
  const { reason: _reason, ...bookingInput } = input;
  const result = await createBookingOrderInternal(bookingInput, { actor, reason });
  try { await processPendingEmails(5); } catch (error) { console.error("Could not process complimentary booking confirmation emails:", error); }
  return result;
}

async function createBookingOrderInternal(
  input: CreateBookingOrderInput,
  complimentary?: { actor: Actor; reason: string },
): Promise<CreateBookingOrderResult> {
  assertNonEmptyName(input.bookerName, "Booker name");
  assertNonEmptyName(input.bookerPhone, "Phone number");
  assertNonEmptyName(input.bookerEmail, "Email");
  if (input.items.length === 0) throw new Error("Add at least one apartment to your bag.");
  const totalSpaces = input.items.reduce((total, item) => total + item.occupants.length, 0);
  const maxSpacesPerOrder = complimentary ? 100 : 12;
  if (totalSpaces > maxSpacesPerOrder) throw new Error(`A ${complimentary ? "complimentary reservation" : "single checkout"} can contain up to ${maxSpacesPerOrder} accommodation spaces.`);
  const selectedBedspaceIds = input.items.flatMap((item) => item.occupants.map((occupant) => occupant.bedspaceId).filter((id): id is string => Boolean(id)));
  if (new Set(selectedBedspaceIds).size !== selectedBedspaceIds.length) {
    throw new Error("The same bedspace is selected more than once. Remove the duplicate from your bag and choose another available bedspace.");
  }
  for (const item of input.items) {
    if (item.occupants.length === 0) throw new Error("Add at least one guest to each apartment.");
    for (const occupant of item.occupants) assertNonEmptyName(occupant.name, "Each guest's name");
  }

  return getDb().transaction(async (tx) => {
    let privateInvite: typeof privateBookingInvites.$inferSelect | undefined;
    let privateLodgeInvite: typeof privateLodgeBookingInvites.$inferSelect | undefined;
    if (input.privateInviteToken && input.privateLodgeInviteToken) throw new Error("Use one private booking invitation at a time.");
    if (input.privateInviteToken) {
      [privateInvite] = await tx.select().from(privateBookingInvites)
        .where(eq(privateBookingInvites.tokenHash, hashPrivateBookingToken(input.privateInviteToken))).for("update").limit(1);
      const quantity = input.items.reduce((total, item) => total + item.occupants.length, 0);
      if (!privateInvite || privateInvite.status !== "ACTIVE" || privateInvite.expiresAt <= new Date()) throw new InventoryUnavailableError("This private booking link has expired or is no longer active.");
      if (privateInvite.recipientEmail !== input.bookerEmail.trim().toLowerCase()) throw new Error("Use the email address this private booking link was sent to.");
      if (input.items.length !== 1 || input.items[0]?.categoryId !== privateInvite.categoryId) throw new Error("This link is only valid for the apartment in the invitation.");
      if (privateInvite.recipientGender && input.items[0]!.occupants.some((occupant) => occupant.gender !== privateInvite!.recipientGender)) {
        throw new Error(`This invitation is reserved for ${privateInvite.recipientGender.toLowerCase()} guests.`);
      }
      const inviteHolds = await tx.select({ id: inventoryHolds.id }).from(inventoryHolds)
        .where(and(eq(inventoryHolds.bookingInviteId, privateInvite.id), isNull(inventoryHolds.bookingId)));
      if (quantity < 1 || quantity > inviteHolds.length || quantity > privateInvite.reservedQuantity - privateInvite.usedQuantity) throw new InventoryUnavailableError("The requested spaces are no longer available on this private link.");
    }
    if (input.privateLodgeInviteToken) {
      [privateLodgeInvite] = await tx.select().from(privateLodgeBookingInvites)
        .where(eq(privateLodgeBookingInvites.tokenHash, hashPrivateBookingToken(input.privateLodgeInviteToken))).for("update").limit(1);
      if (!privateLodgeInvite || privateLodgeInvite.status !== "ACTIVE" || privateLodgeInvite.expiresAt <= new Date()) throw new InventoryUnavailableError("This private lodge link has expired or is no longer active.");
      if (!input.invitedBookerEmail || privateLodgeInvite.recipientEmail !== input.invitedBookerEmail.trim().toLowerCase()) throw new Error("Verify with the email address this lodge invitation was sent to.");
      if (!privateLodgeInvite.categoryId || input.items.some((item) => item.categoryId !== privateLodgeInvite!.categoryId)) throw new Error("This link only allows bookings for the apartment named in the invitation.");
    }
    const details = [] as Array<{ category: typeof accommodationCategories.$inferSelect; lodge: typeof lodges.$inferSelect; event: typeof events.$inferSelect; item: CreateBookingOrderInput["items"][number] }>;
    for (const item of input.items) {
      const [category] = await tx.select().from(accommodationCategories).where(eq(accommodationCategories.id, item.categoryId)).limit(1);
      if (!category || category.status !== "ACTIVE") throw new Error("One of the apartments in your bag is no longer available.");
      const [lodge] = await tx.select().from(lodges).where(eq(lodges.id, category.lodgeId)).limit(1);
      if (!lodge || lodge.status !== "ACTIVE") throw new Error("One of the lodges in your bag is no longer available.");
      if (privateLodgeInvite && (privateLodgeInvite.lodgeId !== lodge.id || privateLodgeInvite.categoryId !== category.id)) throw new Error("This invitation only allows bookings for the apartment named in the invitation.");
      if (lodge.privateBookingOnly && !complimentary && privateInvite?.categoryId !== category.id && privateLodgeInvite?.lodgeId !== lodge.id) throw new Error("One of the apartments in your bag is no longer available. Please choose another listing.");
      const [event] = await tx.select().from(events).where(eq(events.id, lodge.eventId)).limit(1);
      if (!event || event.status !== "OPEN") throw new Error("Booking is not currently open for one of the selected lodges.");
      if (category.mode === "PRIVATE") {
        for (const occupant of item.occupants) details.push({ category, lodge, event, item: { ...item, occupants: [occupant] } });
      } else {
        details.push({ category, lodge, event, item });
      }
    }
    const first = details[0]!;
    if (details.some((detail) => detail.event.id !== first.event.id || detail.event.currency !== first.event.currency)) {
      throw new Error("All apartments in one checkout must belong to the same event and currency.");
    }
    const quantities = new Map<string, { category: typeof accommodationCategories.$inferSelect; count: number }>();
    for (const { category, item } of details) {
      const current = quantities.get(category.id) ?? { category, count: 0 };
      current.count += item.occupants.length;
      quantities.set(category.id, current);
    }
    for (const { category, count } of quantities.values()) {
      if (count < category.minOrderQuantity) throw new Error(`${category.name} requires a minimum order of ${category.minOrderQuantity}.`);
      if (category.maxOrderQuantity !== null && count > category.maxOrderQuantity) throw new Error(`${category.name} allows at most ${category.maxOrderQuantity} per order.`);
    }
    const subtotalMinor = details.reduce((total, { category, item }) => total + (
      category.pricingModel === "PER_PERSON" ? category.defaultPriceMinor * item.occupants.length : category.defaultPriceMinor
    ), 0);
    const coupon = !complimentary && input.couponCode?.trim() ? await quoteCoupon(tx, {
      code: input.couponCode, eventId: first.event.id, email: input.bookerEmail, phone: input.bookerPhone,
      items: details.map(({ category, item }) => ({ categoryId: category.id, subtotalMinor: category.pricingModel === "PER_PERSON" ? category.defaultPriceMinor * item.occupants.length : category.defaultPriceMinor })),
    }) : null;
    const discountMinor = coupon?.discountMinor ?? 0;
    // Complimentary bookings skip checkout, but retain the real accommodation
    // value so tickets, emails, and booking lists agree on the quoted price.
    const amountMinor = complimentary ? subtotalMinor : subtotalMinor - discountMinor;
    if (!complimentary && amountMinor <= 0) throw new Error("The discount cannot cover the entire booking total. Choose a smaller fixed discount.");
    const reference = await nextBookingReference(tx, first.event.id, first.lodge.name);
    const [order] = await tx.insert(bookingOrders).values({
      eventId: first.event.id,
      reference,
      bookerName: input.bookerName,
      bookerPhone: input.bookerPhone,
      bookerEmail: input.bookerEmail,
      giftRecipientName: input.giftRecipient?.name ?? null,
      giftRecipientPhone: input.giftRecipient?.phone ?? null,
      giftRecipientEmail: input.giftRecipient?.email ?? null,
      amountMinor,
      subtotalMinor,
      discountMinor,
      couponCode: coupon?.code ?? null,
      currency: first.event.currency,
      isComplimentary: Boolean(complimentary),
      paymentStatus: complimentary ? "PAID" : "PENDING",
    }).returning();
    if (!order) throw new Error("Could not create checkout.");

    if (coupon) {
      await recordOrderCouponRedemption(tx, {
        couponId: coupon.coupon.id, bookingOrderId: order.id, email: input.bookerEmail, phone: input.bookerPhone,
        discountMinor, expiresAt: new Date(Date.now() + first.event.holdMinutes * 60_000),
      });
    }

    const created: CreateBookingResult[] = [];
    let allocatedDiscount = 0;
    const eligibleSubtotal = coupon?.eligibleSubtotalMinor ?? 0;
    const lastEligibleIndex = coupon ? details.reduce((last, detail, index) => coupon.eligibleCategoryIds.includes(detail.category.id) ? index : last, -1) : -1;
    for (const [index, { category, item }] of details.entries()) {
      const itemSubtotal = category.pricingModel === "PER_PERSON" ? category.defaultPriceMinor * item.occupants.length : category.defaultPriceMinor;
      const eligible = coupon && coupon.eligibleCategoryIds.includes(category.id);
      const itemDiscount = eligible
        ? index === lastEligibleIndex ? discountMinor - allocatedDiscount : Math.floor(discountMinor * itemSubtotal / eligibleSubtotal)
        : 0;
      allocatedDiscount += itemDiscount;
      created.push(await createBookingInTransaction(tx, {
        ...item,
        bookerName: input.bookerName,
        bookerPhone: input.bookerPhone,
        bookerEmail: input.bookerEmail,
      }, order.id, index === 0 ? reference : undefined, { amountMinor: complimentary ? itemSubtotal : itemSubtotal - itemDiscount, discountMinor: itemDiscount, couponCode: coupon?.code ?? null, allowZero: Boolean(complimentary), isComplimentary: Boolean(complimentary), bookingInviteId: privateInvite?.id, allowPrivateLodge: Boolean(privateLodgeInvite || complimentary) }));
    }
    if (complimentary) {
      const bookingIds = created.map((booking) => booking.bookingId);
      await tx.update(bookings).set({ paymentStatus: "PAID", isComplimentary: true, accommodationStatus: "ALLOCATED", allocationStatus: "FULLY_ALLOCATED", updatedAt: new Date() }).where(inArray(bookings.id, bookingIds));
      await tx.delete(inventoryHolds).where(inArray(inventoryHolds.bookingId, bookingIds));
      await enqueueBookingEmails(tx, {
        dedupeBase: order.id, reference: order.reference, recipientName: order.bookerName, recipientEmail: order.bookerEmail,
        bookerName: order.bookerName, amountMinor: order.subtotalMinor, isComplimentary: true, bookingIds,
      });
      await recordAudit(tx, { actor: complimentary.actor, action: "booking.complimentary_created", entityType: "booking_order", entityId: order.id,
        after: { reference: order.reference, amountMinor, subtotalMinor, bookingIds }, reason: complimentary.reason });
    }
    return { reference, amountMinor, currency: first.event.currency, bookings: created };
  });
}

async function createBookingInTransaction(
  tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0],
  input: CreateBookingInput,
  checkoutOrderId?: string,
  referenceOverride?: string,
  pricingOverride?: { amountMinor: number; discountMinor: number; couponCode: string | null; allowZero?: boolean; isComplimentary?: boolean; bookingInviteId?: string; allowPrivateLodge?: boolean },
): Promise<CreateBookingResult> {
    assertNonEmptyName(input.bookerName, "Booker name");
    assertNonEmptyName(input.bookerPhone, "Phone number");
    assertNonEmptyName(input.bookerEmail, "Email");
    if (input.occupants.length === 0) throw new Error("At least one occupant is required.");
    for (const o of input.occupants) assertNonEmptyName(o.name, "Each occupant's name");
    const [category] = await tx
      .select()
      .from(accommodationCategories)
      .where(eq(accommodationCategories.id, input.categoryId))
      .limit(1);
    if (!category || category.status !== "ACTIVE") throw new Error("That accommodation category is not available.");
    if (!checkoutOrderId && (input.occupants.length < category.minOrderQuantity || (category.maxOrderQuantity !== null && input.occupants.length > category.maxOrderQuantity))) throw new Error("The quantity selected is outside this apartment's order limits.");
    if (category.mode === "SHARED" && input.occupants.some((occupant) => occupant.gender === "UNSPECIFIED")) {
      throw new Error("Choose your gender for the shared bedspace so we can confirm it matches the room.");
    }

    const [lodge] = await tx.select().from(lodges).where(eq(lodges.id, category.lodgeId)).limit(1);
    if (!lodge || lodge.status !== "ACTIVE") throw new Error("That lodge is not currently available.");
    if (lodge.privateBookingOnly && !pricingOverride?.allowPrivateLodge && !pricingOverride?.bookingInviteId) throw new Error("This accommodation is not available. Please choose another listing.");

    const [event] = await tx.select().from(events).where(eq(events.id, lodge.eventId)).limit(1);
    if (!event) throw new Error("That event could not be found.");
    if (event.status !== "OPEN") throw new Error("Booking is not currently open for this event.");

    const occupantCount = input.occupants.length;
    const subtotalMinor =
      category.pricingModel === "PER_PERSON" ? category.defaultPriceMinor * occupantCount : category.defaultPriceMinor;
    const coupon = !checkoutOrderId && input.couponCode?.trim()
      ? await quoteCoupon(tx, { code: input.couponCode, eventId: event.id, items: [{ categoryId: category.id, subtotalMinor }], email: input.bookerEmail, phone: input.bookerPhone })
      : null;
    const discountMinor = pricingOverride?.discountMinor ?? coupon?.discountMinor ?? 0;
    const amountMinor = pricingOverride?.amountMinor ?? subtotalMinor - discountMinor;
    if (amountMinor <= 0 && !pricingOverride?.allowZero) throw new Error("The discount cannot cover the entire booking total. Choose a smaller fixed discount.");
    const couponCode = pricingOverride?.couponCode ?? coupon?.code ?? null;

    const assignments = await resolveAssignments(tx, category, input, occupantCount, event.holdMinutes, pricingOverride?.bookingInviteId);
    if (category.mode === "SHARED") {
      const assignedBedspaceIds = assignments.map((assignment) => assignment.bedspaceId).filter((id): id is string => !!id);
      const assignedRooms = assignedBedspaceIds.length ? await tx.select({ bedspaceId: bedspaces.id, roomName: rooms.name, genderRestriction: rooms.genderRestriction })
        .from(bedspaces).innerJoin(rooms, eq(rooms.id, bedspaces.roomId)).where(inArray(bedspaces.id, assignedBedspaceIds)) : [];
      const roomByBedspace = new Map(assignedRooms.map((room) => [room.bedspaceId, room]));
      for (const [index, occupant] of input.occupants.entries()) {
        const room = assignments[index]?.bedspaceId ? roomByBedspace.get(assignments[index]!.bedspaceId!) : undefined;
        if (!room) throw new Error("We could not confirm the assigned bedspace. Please choose another space.");
        if (room.genderRestriction !== "ANY" && room.genderRestriction !== occupant.gender) {
          throw new Error(`This bedspace is in ${room.roomName} (${room.genderRestriction === "MALE" ? "Male" : "Female"}-only). Choose the matching gender or another space.`);
        }
      }
    }
    const reference = referenceOverride ?? await nextBookingReference(tx, event.id, lodge.name);

    const [booking] = await tx
      .insert(bookings)
      .values({
        eventId: event.id,
        checkoutOrderId: checkoutOrderId ?? null,
        reference,
        categoryId: category.id,
        bookerName: input.bookerName,
        bookerPhone: input.bookerPhone,
        bookerEmail: input.bookerEmail,
        occupantCount,
        amountMinor,
        discountMinor,
        couponCode,
        isComplimentary: pricingOverride?.isComplimentary ?? false,
        currency: event.currency,
      })
      .returning();
    if (!booking) throw new Error("Could not create the booking.");

    if (coupon) {
      await recordBookingCouponRedemption(tx, {
        couponId: coupon.coupon.id, bookingId: booking.id, email: input.bookerEmail, phone: input.bookerPhone,
        discountMinor, expiresAt: new Date(Date.now() + event.holdMinutes * 60_000),
      });
    }

    try {
      await tx.insert(bookingOccupants).values(
        input.occupants.map((o, i) => ({
          bookingId: booking.id,
          name: o.name,
          phone: o.phone ?? "",
          email: o.email ?? "",
          gender: o.gender,
          bedspaceId: assignments[i]?.bedspaceId ?? null,
          unitId: assignments[i]?.unitId ?? null,
        })),
      );
    } catch (error) {
      // The occupant trigger creates the durable private-unit claim. Its
      // partial unique index is the final guard against a competing claim.
      if (isUniqueViolation(error)) {
        throw new InventoryUnavailableError("This accommodation was just reserved by another participant.");
      }
      throw error;
    }

    const targetUnitIds = [...new Set(assignments.map((a) => a.unitId).filter((v): v is string => !!v))];
    if (category.mode === "PRIVATE" && targetUnitIds.length) {
      await recordAudit(tx, {
        actor: null,
        action: "inventory.private_unit_reserved",
        entityType: "booking",
        entityId: booking.id,
        after: { unitIds: targetUnitIds },
      });
    }

    const targetBedspaceIds = assignments.map((a) => a.bedspaceId).filter((v): v is string => !!v);
    if (targetBedspaceIds.length) {
      await tx
        .update(inventoryHolds)
        .set({ bookingId: booking.id, expiresAt: new Date(Date.now() + event.holdMinutes * 60_000) })
        .where(inArray(inventoryHolds.bedspaceId, targetBedspaceIds));
    }
    if (targetUnitIds.length) {
      await tx.update(inventoryHolds).set({ bookingId: booking.id, expiresAt: new Date(Date.now() + event.holdMinutes * 60_000) }).where(inArray(inventoryHolds.unitId, targetUnitIds));
    }

    return { reference, bookingId: booking.id, amountMinor, currency: event.currency };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "23505";
}

async function resolveAssignments(
  tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0],
  category: typeof accommodationCategories.$inferSelect,
  input: CreateBookingInput,
  occupantCount: number,
  holdMinutes: number,
  bookingInviteId?: string,
): Promise<Assignment[]> {
  if (bookingInviteId) {
    if (category.mode === "SHARED") {
      const holds = await tx.select({ bedspaceId: bedspaces.id, roomName: rooms.name, genderRestriction: rooms.genderRestriction })
        .from(inventoryHolds).innerJoin(bedspaces, eq(bedspaces.id, inventoryHolds.bedspaceId)).innerJoin(rooms, eq(rooms.id, bedspaces.roomId))
        .where(and(eq(inventoryHolds.bookingInviteId, bookingInviteId), isNull(inventoryHolds.bookingId), eq(bedspaces.status, "AVAILABLE"))).for("update");
      if (holds.length < occupantCount) throw new InventoryUnavailableError("The reserved spaces for this link are no longer available.");
      const available = [...holds];
      return input.occupants.map((occupant) => {
        const index = available.findIndex((hold) => hold.genderRestriction === "ANY" || hold.genderRestriction === occupant.gender);
        if (index < 0) throw new InventoryUnavailableError("This invitation does not have enough spaces for the selected guest genders.");
        return { bedspaceId: available.splice(index, 1)[0]!.bedspaceId };
      });
    }
    const units = await tx.select({ id: accommodationUnits.id }).from(accommodationUnits).where(eq(accommodationUnits.categoryId, category.id));
    const holds = await tx.select({ unitId: inventoryHolds.unitId }).from(inventoryHolds)
      .where(and(eq(inventoryHolds.bookingInviteId, bookingInviteId), isNull(inventoryHolds.bookingId), inArray(inventoryHolds.unitId, units.map((unit) => unit.id))))
      .for("update").limit(occupantCount);
    if (holds.length < occupantCount) throw new InventoryUnavailableError("The reserved apartments for this link are no longer available.");
    return holds.map((hold) => ({ unitId: hold.unitId! }));
  }
  if (category.mode === "SHARED") {
    if (input.entireRoomId) {
      if (!category.allowEntireRoomBooking) throw new Error("Booking an entire room is not available for this category.");
      await holdEntireRoom(tx, input.entireRoomId, holdMinutes);
      const roomBedspaces = await tx.select().from(bedspaces).where(eq(bedspaces.roomId, input.entireRoomId));
      if (roomBedspaces.length !== occupantCount) {
        throw new Error(`This room has ${roomBedspaces.length} bedspaces; you provided ${occupantCount} occupant(s).`);
      }
      return roomBedspaces.map((b) => ({ bedspaceId: b.id }));
    }

    if (category.customerSelectsBedspace) {
      const ids = input.occupants.map((o) => o.bedspaceId);
      if (ids.some((id) => !id)) throw new Error("Please select a bedspace for every occupant.");
      if (new Set(ids).size !== ids.length) throw new Error("Each occupant needs a different bedspace.");

      // Check gender BEFORE holding anything or touching the database
      // trigger that also enforces this: that trigger's job is to be the
      // unconditional last line of defense, not the first place a mismatch
      // is ever caught. Catching it here means a real customer sees a
      // specific, actionable message instead of a generic "something went
      // wrong" (a mismatch caught only by the trigger surfaces as a raw,
      // sanitized database error with no useful detail for the customer).
      const bedspaceRows = await tx
        .select({ bedspaceId: bedspaces.id, roomGender: rooms.genderRestriction, roomName: rooms.name })
        .from(bedspaces)
        .innerJoin(rooms, eq(rooms.id, bedspaces.roomId))
        .where(inArray(bedspaces.id, ids as string[]));
      const genderById = new Map(bedspaceRows.map((b) => [b.bedspaceId, b]));

      for (const [i, occupant] of input.occupants.entries()) {
        const target = genderById.get(ids[i] as string);
        if (!target) throw new Error("That bedspace could not be found.");
        if (target.roomGender !== "ANY" && target.roomGender !== occupant.gender) {
          const wrongLabel = target.roomGender === "MALE" ? "Male" : "Female";
          const rightLabel = occupant.gender === "MALE" ? "Male" : "Female";
          throw new Error(
            `${occupant.name || "One of your occupants"} is ${rightLabel.toLowerCase()}, but that bedspace is in ${target.roomName} (${wrongLabel}-only). Please go back and choose a bedspace in the ${rightLabel} section instead.`,
          );
        }
      }

      for (const id of ids as string[]) await holdBedspace(tx, id, holdMinutes);
      return ids.map((id) => ({ bedspaceId: id as string }));
    }

    const units = await tx.select().from(accommodationUnits).where(eq(accommodationUnits.categoryId, category.id));
    const unitIds = units.map((u) => u.id);
    const candidateRooms = unitIds.length ? await tx.select().from(rooms).where(inArray(rooms.unitId, unitIds)) : [];
    const roomIds = candidateRooms.filter((r) => r.status === "ACTIVE").map((r) => r.id);
    const holdIds = await autoHoldBedspaces(tx, roomIds, occupantCount, holdMinutes, input.occupants.map((occupant) => occupant.gender));
    const heldRows = await tx.select().from(inventoryHolds).where(inArray(inventoryHolds.id, holdIds));
    const holdById = new Map(heldRows.map((hold) => [hold.id, hold]));
    return holdIds.map((id) => ({ bedspaceId: holdById.get(id)!.bedspaceId! }));
  }

  // PRIVATE, whole-unit only (see the scope note on createBooking).
  if (input.unitId) {
    if (!category.customerSelectsRoom) throw new Error("This category does not let customers choose a specific unit.");
    const [unit] = await tx
      .select({ id: accommodationUnits.id })
      .from(accommodationUnits)
      .where(and(eq(accommodationUnits.id, input.unitId), eq(accommodationUnits.categoryId, category.id)))
      .limit(1);
    if (!unit) throw new Error("That unit is not part of this accommodation category.");
    await holdUnit(tx, input.unitId, holdMinutes);
    return input.occupants.map(() => ({ unitId: input.unitId }));
  }

  const units = await tx.select().from(accommodationUnits).where(eq(accommodationUnits.categoryId, category.id));
  const { unitId } = await autoHoldUnit(
    tx,
    units.map((u) => u.id),
    holdMinutes,
  );
  return input.occupants.map(() => ({ unitId }));
}

export { InventoryUnavailableError };
