import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { processPendingEmails } from "@/lib/email/outbox";
import { getDb } from "@/db/client";
import { sweepExpiredHolds } from "@/lib/booking/holds";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const provided = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!secret || provided.length !== secret.length || !timingSafeEqual(Buffer.from(provided), Buffer.from(secret))) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  try {
    const inventory = await getDb().transaction((tx) => sweepExpiredHolds(tx));
    const emailOutbox = await processPendingEmails(4);
    return NextResponse.json({ inventory, emailOutbox }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Scheduled maintenance job failed:", error);
    return NextResponse.json({ error: "Scheduled maintenance failed." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
