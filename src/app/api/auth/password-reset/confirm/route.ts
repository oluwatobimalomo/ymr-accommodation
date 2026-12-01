import { NextResponse } from "next/server";
import { z } from "zod";
import { isSameOrigin } from "@/lib/auth/origin";
import { resetStaffPassword } from "@/lib/auth/password-reset";

export const dynamic = "force-dynamic";
const ResetBody = z.object({ token: z.string().min(32).max(200), password: z.string().min(12).max(200) });
const invalidLinkMessage = "This password reset link is invalid or has expired. Request a new one.";

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Request could not be verified." }, { status: 403 });
  try {
    const body = ResetBody.safeParse(await request.json());
    if (!body.success) return NextResponse.json({ error: "Use a password with at least 12 characters and a valid reset link." }, { status: 400 });
    await resetStaffPassword(body.data.token, body.data.password);
    return NextResponse.json({ message: "Your password has been reset. You can now sign in." }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof Error && error.message === invalidLinkMessage) {
      return NextResponse.json({ error: invalidLinkMessage }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }
    console.error("Password reset failed:", error);
    return NextResponse.json({ error: "We couldn’t reset your password right now. Please try again." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
