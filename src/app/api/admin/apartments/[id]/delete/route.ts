import { NextResponse } from "next/server";
import { isSameOrigin } from "@/lib/auth/origin";
import { getCurrentActor } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/authz/authorize";
import { deleteApartment, getApartmentDetail } from "@/lib/inventory/apartments";
import { safeErrorMessage } from "@/lib/safe-error";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Bad origin" }, { status: 403 });
  const actor = await getCurrentActor();
  if (!actor) return NextResponse.redirect(new URL("/admin/login", request.url), 303);
  const detail = await getApartmentDetail(id);
  const lodgePath = detail ? `/admin/lodges/${detail.category.lodgeId}` : "/admin/lodges";
  try {
    await deleteApartment(actor, id);
    const success = new URL(lodgePath, request.url);
    success.searchParams.set("saved", "record-deleted");
    return NextResponse.redirect(success, 303);
  } catch (error) {
    const target = new URL(lodgePath, request.url);
    target.searchParams.set("error", error instanceof ForbiddenError ? "You don't have permission to do this." : safeErrorMessage(error));
    return NextResponse.redirect(target, 303);
  }
}
