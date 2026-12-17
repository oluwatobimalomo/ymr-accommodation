import { NextResponse } from "next/server";
import { isSameOrigin } from "@/lib/auth/origin";
import { getCurrentActor } from "@/lib/auth/session";
import { createComplimentaryBookingOrder, InventoryUnavailableError, type OccupantInput } from "@/lib/booking/create-booking";
import { safeErrorMessage } from "@/lib/safe-error";

function redirect(request: Request, path: string) {
  return NextResponse.redirect(new URL(path, request.url), 303);
}

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Bad origin" }, { status: 403 });
  const actor = await getCurrentActor();
  if (!actor) return redirect(request, "/admin/login");
  if (!actor.roleKeys.includes("super_admin")) return NextResponse.json({ error: "Forbidden" }, { status: 404 });
  let categoryId = "";
  try {
    const form = await request.formData();
    categoryId = String(form.get("categoryId") ?? "").trim();
    const count = Number(form.get("occupantCount") ?? 0);
    if (!categoryId || !Number.isInteger(count) || count < 1 || count > 100) throw new Error("Select between 1 and 100 accommodation spaces.");
    const occupants: OccupantInput[] = [];
    for (let index = 0; index < count; index++) {
      const gender = String(form.get(`occupant_gender_${index}`) ?? "");
      if (gender !== "MALE" && gender !== "FEMALE" && gender !== "UNSPECIFIED") throw new Error("Choose a valid gender for each guest.");
      occupants.push({
        name: String(form.get(`occupant_name_${index}`) ?? "").trim(),
        phone: String(form.get(`occupant_phone_${index}`) ?? "").trim(),
        email: String(form.get(`occupant_email_${index}`) ?? "").trim(),
        gender,
        bedspaceId: String(form.get(`occupant_bedspace_${index}`) ?? "").trim() || undefined,
      });
    }
    const order = await createComplimentaryBookingOrder(actor, {
      bookerName: String(form.get("bookerName") ?? "").trim(),
      bookerPhone: String(form.get("bookerPhone") ?? "").trim(),
      bookerEmail: String(form.get("bookerEmail") ?? "").trim(),
      reason: String(form.get("reason") ?? ""),
      items: [{ categoryId, occupants, entireRoomId: String(form.get("entireRoomId") ?? "").trim() || undefined }],
    });
    return redirect(request, `/admin/complimentary-bookings?created=${encodeURIComponent(order.reference)}&bookingId=${encodeURIComponent(order.bookings[0]?.bookingId ?? "")}`);
  } catch (error) {
    const message = error instanceof InventoryUnavailableError ? error.message : safeErrorMessage(error);
    return redirect(request, `${categoryId ? `/admin/complimentary-bookings/${encodeURIComponent(categoryId)}` : "/admin/complimentary-bookings"}?error=${encodeURIComponent(message)}`);
  }
}
