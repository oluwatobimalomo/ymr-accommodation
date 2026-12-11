import { NextResponse } from "next/server";
import { isSameOrigin } from "@/lib/auth/origin";
import { verifyPrivateLodgeInvite } from "@/lib/booking/private-lodge-invites";
import { listActiveCategoriesForLodge } from "@/lib/booking/queries";
import { safeErrorMessage } from "@/lib/safe-error";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Bad origin." }, { status: 403 });
  try {
    const { token } = await params;
    const body = await request.json() as Record<string, unknown>;
    const email = String(body.email ?? "").trim().toLowerCase();
    const verified = await verifyPrivateLodgeInvite(token, email);
    if (!verified) return NextResponse.json({ error: "This link is expired, unavailable, or the email does not match the invited booker." }, { status: 403 });
    const apartments = (await listActiveCategoriesForLodge(verified.lodge.id)).filter((apartment) => apartment.id === verified.invite.categoryId);
    return NextResponse.json({
      invitedEmail: verified.invite.recipientEmail,
      lodgeName: verified.lodge.name,
      lodgeSlug: verified.lodge.slug,
      apartments,
    }, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch (error) { return NextResponse.json({ error: safeErrorMessage(error) }, { status: 400 }); }
}
