import Link from "next/link";
import { notFound } from "next/navigation";
import { ErrorBanner } from "@/components/AdminChrome";
import { requireActor } from "@/lib/auth/require";
import { listComplimentaryBookingCategories, listComplimentaryBookings } from "@/lib/admin/complimentary-bookings";
import { formatNaira } from "@/lib/format-currency";

export const dynamic = "force-dynamic";
export const metadata = { title: "Complimentary bookings" };

export default async function ComplimentaryBookingsPage({ searchParams }: { searchParams: Promise<{ error?: string; created?: string; bookingId?: string }> }) {
  const actor = await requireActor();
  if (!actor.roleKeys.includes("super_admin")) notFound();
  const [{ error, created, bookingId }, categories, bookings] = await Promise.all([searchParams, listComplimentaryBookingCategories(), listComplimentaryBookings()]);
  const groups = categories.reduce((map, category) => {
    map.set(category.eventName, [...(map.get(category.eventName) ?? []), category]);
    return map;
  }, new Map<string, typeof categories>());

  return <div className="admin-page stack">
    <header className="admin-page-heading"><div><span className="eyebrow">Super Admin · Reservations</span><h1>Complimentary bookings</h1><p>Reserve accommodation for approved leaders, pastors and guests. These bookings are confirmed without Paystack.</p></div></header>
    {error && <ErrorBanner error={error} />}
    {created && <div className="alert" role="status">Complimentary booking {created} was created. The guest confirmation email has been queued.{bookingId && <> <Link href={`/admin/bookings/${bookingId}`}>View booking</Link></>}</div>}
    {!categories.length ? <div className="card empty-state"><h2>No open accommodation</h2><p>Complimentary reservations can be created when an event is open and has active apartments.</p></div> : [...groups.entries()].map(([eventName, eventCategories]) => <section className="card stack" key={eventName}><div className="admin-section-heading"><div><span className="eyebrow">Open event</span><h2>{eventName}</h2></div><span>{eventCategories.length} apartments</span></div><div className="grid accommodation-listing-grid">{eventCategories.map((category) => <article className="card stack" key={category.id}><div><span className="eyebrow">{category.lodgeName}{category.privateBookingOnly ? " · Private lodge" : ""}</span><h3>{category.name}</h3><p className="listing-meta">{category.privateBookingOnly ? "Hidden from public booking · " : ""}Standard rate {formatNaira(category.priceMinor)}</p></div><Link className="btn secondary" href={`/admin/complimentary-bookings/${category.id}`}>Reserve this apartment</Link></article>)}</div></section>)}
    <section className="card report-table-card"><div className="admin-section-heading"><div><span className="eyebrow">Super Admin records</span><h2>Existing complimentary bookings</h2><p>These reservations also appear in apartment booking activity with their standard booking value.</p></div><span>{bookings.length} bookings</span></div>{bookings.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Reference</th><th>Guest</th><th>Lodge / apartment</th><th>Booking value</th><th>Created</th><th>Stay status</th></tr></thead><tbody>{bookings.map((booking) => <tr key={booking.id}><td><Link className="booking-ref" href={`/admin/bookings/${booking.id}`}>{booking.reference}</Link></td><td>{booking.guestName}<small>{booking.guestEmail}</small></td><td>{booking.lodgeName}<small>{booking.apartmentName}</small></td><td>{formatNaira(booking.amountMinor)}</td><td>{booking.createdAt.toLocaleDateString("en-NG")}</td><td>{booking.stayStatus.replaceAll("_", " ")}</td></tr>)}</tbody></table></div> : <p className="empty-state">No complimentary bookings have been created yet.</p>}</section>
  </div>;
}
