import { NextResponse } from "next/server";
import { z } from "zod";
import { isSameOrigin } from "@/lib/auth/origin";
import { enforcePublicRateLimits } from "@/lib/auth/public-rate-limit";
import { requestStaffPasswordReset } from "@/lib/auth/password-reset";
import { processPendingEmails } from "@/lib/email/outbox";

export const dynamic = "force-dynamic";
const RequestBody = z.object({ email: z.string().trim().email().max(254) });
const genericMessage = "If an active staff account uses that email, we’ll send a password reset link shortly.";

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Request could not be verified." }, { status: 403 });
  try {
    const body = RequestBody.safeParse(await request.json());
    if (!body.success) return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
    const limits = await enforcePublicRateLimits(request, [
      { scope: "password-reset-ip", maxRequests: 10, windowMs: 60 * 60_000 },
      { scope: "password-reset-email", identity: body.data.email, bindIdentityToIp: true, maxRequests: 3, windowMs: 60 * 60_000 },
    ]);
    if (!limits.allowed) return NextResponse.json({ message: genericMessage }, { headers: { "Cache-Control": "no-store" } });

    const resetBase = process.env.NODE_ENV === "production" ? process.env.APP_ORIGIN : new URL(request.url).origin;
    if (!resetBase) throw new Error("Password reset origin is not configured.");
    await requestStaffPasswordReset(body.data.email, resetBase);
    try { await processPendingEmails(2); } catch (error) { console.error("Could not process password reset email:", error); }
    return NextResponse.json({ message: genericMessage }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Password reset request failed:", error);
    return NextResponse.json({ message: genericMessage }, { headers: { "Cache-Control": "no-store" } });
  }
}
