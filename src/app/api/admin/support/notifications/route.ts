import { NextResponse } from "next/server";
import { getCurrentActor } from "@/lib/auth/session";
import { can } from "@/lib/authz/authorize";
import { countPendingStaffAccessSince, getStaffAccessNotification } from "@/lib/admin/staff";
import { countOpenTickets, countOpenTicketsSince, getLatestTicketNotification } from "@/lib/support/tickets";

export async function GET(request: Request) {
  const actor = await getCurrentActor();
  if (!actor) return NextResponse.json({ error: "Sign in required" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  try {
    const sinceValue = new URL(request.url).searchParams.get("since");
    const parsedSince = sinceValue ? new Date(sinceValue) : null;
    const since = parsedSince && Number.isFinite(parsedSince.getTime()) ? parsedSince : null;
    const [latest, openCount, staffAccess, newPendingStaffCount] = await Promise.all([
      getLatestTicketNotification(actor),
      since ? countOpenTicketsSince(actor, since) : countOpenTickets(actor),
      can(actor, "users.manage") ? getStaffAccessNotification(actor) : Promise.resolve(null),
      since && can(actor, "users.manage") ? countPendingStaffAccessSince(actor, since) : Promise.resolve(null),
    ]);
    return NextResponse.json({ latest, openCount, staffAccess, newOpenCount: since ? openCount : null, newPendingStaffCount }, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch {
    return NextResponse.json({ error: "Support alerts unavailable" }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
