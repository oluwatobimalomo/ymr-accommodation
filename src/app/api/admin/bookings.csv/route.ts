import { NextResponse } from "next/server";
import { getCurrentActor } from "@/lib/auth/session";
import { getBookingsDashboard } from "@/lib/booking/admin-queries";
import { csvCell } from "@/lib/admin/reports";
import { listLodges } from "@/lib/inventory/lodges";
import { eq, inArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import { bedspaces, bookingOccupants, rooms } from "@/db/schema";

export const dynamic = "force-dynamic";

const columns = {
  reference: ["Reference", (r: Record<string, any>) => r.reference],
  createdAt: ["Order date", (r: Record<string, any>) => r.createdAt],
  name: ["Customer name", (r: Record<string, any>) => r.bookerName],
  phone: ["Phone number", (r: Record<string, any>) => r.bookerPhone],
  email: ["Email address", (r: Record<string, any>) => r.bookerEmail],
  lodge: ["Lodge", (r: Record<string, any>) => r.lodgeName],
  apartment: ["Apartment", (r: Record<string, any>) => r.categoryName],
  bedspace: ["Bedspace", (r: Record<string, any>) => r.bedspaceLabel ?? ""],
  amount: ["Booking amount", (r: Record<string, any>) => r.amountMinor / 100],
  payment: ["Payment status", (r: Record<string, any>) => r.paymentStatus],
  stay: ["Accommodation status", (r: Record<string, any>) => r.accommodationStatus],
} as const;

export async function GET(request: Request) {
  const actor = await getCurrentActor();
  if (!actor) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const params = new URL(request.url).searchParams;
  const selected = params.getAll("column").filter((key): key is keyof typeof columns => key in columns);
  const keys = selected.length ? [...new Set(selected)] : Object.keys(columns) as Array<keyof typeof columns>;
  try {
    const data = await getBookingsDashboard(actor, { status: params.get("status") ?? undefined, allocation: params.get("allocation") ?? undefined, categoryId: params.get("categoryId") ?? undefined, lodgeId: params.get("lodgeId") ?? undefined, from: params.get("from") ?? undefined, to: params.get("to") ?? undefined, q: params.get("q") ?? undefined, all: true });
    const canSeeFinancials = actor.globalPermissions.has("payment.read") || actor.scopedPermissions.has("payment.read");
    const permittedKeys = canSeeFinancials ? keys : keys.filter((key) => key !== "amount" && key !== "payment");
    const labels = new Map<string, string[]>();
    if (permittedKeys.includes("bedspace")) {
      const db = getDb();
      const ids = data.rows.map((row) => row.id);
      for (let i = 0; i < ids.length; i += 1000) {
        const assignments = await db.select({
          bookingId: bookingOccupants.bookingId,
          floor: rooms.floorName,
          room: rooms.name,
          bed: bedspaces.letter,
        }).from(bookingOccupants)
          .innerJoin(bedspaces, eq(bedspaces.id, bookingOccupants.bedspaceId))
          .innerJoin(rooms, eq(rooms.id, bedspaces.roomId))
          .where(inArray(bookingOccupants.bookingId, ids.slice(i, i + 1000)))
          .orderBy(rooms.floorName, rooms.name, bedspaces.letter);
        for (const assignment of assignments) {
          const label = [assignment.floor, assignment.room, `BDS ${assignment.bed}`].filter(Boolean).join(" · ");
          labels.set(assignment.bookingId, [...(labels.get(assignment.bookingId) ?? []), label]);
        }
      }
    }
    const lines = [[...permittedKeys.map((key) => columns[key][0])], ...data.rows.map((row) => {
      const exportRow = { ...row, bedspaceLabel: labels.get(row.id)?.join("; ") ?? "" };
      return permittedKeys.map((key) => columns[key][1](exportRow as never));
    })].map((line) => line.map((value) => csvCell(value)).join(","));
    const lodgeNames = [...new Set(data.rows.map((row) => row.lodgeName))].sort((a, b) => a.localeCompare(b));
    if (!lodgeNames.length && params.get("lodgeId")) {
      const lodge = (await listLodges(actor)).find((item) => item.id === params.get("lodgeId"));
      if (lodge) lodgeNames.push(lodge.name);
    }
    const lodgeLabel = (lodgeNames.length ? lodgeNames.join(" - ") : "All lodges").slice(0, 120)
      .replace(/[\\\\/:"<>|?*\u0000-\u001f]/g, "-").trim();
    const filename = `${lodgeLabel} - Bookings.csv`;
    const asciiFilename = filename.normalize("NFKD").replace(/[^\x20-\x7e]/g, "");
    return new NextResponse(`\uFEFF${lines.join("\r\n")}`, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodeURIComponent(filename)}`, "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Unable to export bookings." }, { status: 403 });
  }
}
