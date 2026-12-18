import { NextResponse } from "next/server";
import { isSameOrigin } from "@/lib/auth/origin";
import { getCurrentActor } from "@/lib/auth/session";
import { releaseVerifiedPendingCheckoutHoldsForLodge } from "@/lib/booking/admin-queries";
import { ForbiddenError } from "@/lib/authz/authorize";
import { safeErrorMessage } from "@/lib/safe-error";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const returnUrl = new URL(`/admin/lodges/${id}`, request.url);
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Bad origin" }, { status: 403 });
  const actor = await getCurrentActor();
  if (!actor) return NextResponse.redirect(new URL("/admin/login", request.url), 303);

  try {
    const form = await request.formData();
    const result = await releaseVerifiedPendingCheckoutHoldsForLodge(actor, id, String(form.get("providerNote") ?? ""));
    returnUrl.searchParams.set("holdsReleased", String(result.released));
    returnUrl.searchParams.set("holdsSkipped", String(result.skipped.length));
    return NextResponse.redirect(returnUrl, 303);
  } catch (error) {
    returnUrl.searchParams.set("error", error instanceof ForbiddenError ? "You don't have permission to do this." : safeErrorMessage(error));
    return NextResponse.redirect(returnUrl, 303);
  }
}
