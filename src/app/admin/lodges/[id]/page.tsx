import Link from "next/link";
import { notFound } from "next/navigation";
import { Trash2 } from "lucide-react";
import { ErrorBanner } from "@/components/AdminChrome";
import { Badge } from "@/components/Badge";
import { ImageThumb } from "@/components/ImageThumb";
import { AutoSubmitSelect } from "@/components/AutoSubmitSelect";
import { requireActor } from "@/lib/auth/require";
import { can } from "@/lib/authz/authorize";
import { getLodgeApartmentOverview, listApartmentsForLodge } from "@/lib/inventory/apartments";
import { getLodge } from "@/lib/inventory/lodges";
import { formatNaira } from "@/lib/format-currency";
import { ConfirmSubmitButton } from "@/components/ConfirmSubmitButton";
import { PrivateLodgeInvites } from "@/components/PrivateLodgeInvites";
import { LodgeOverviewInventoryAdd } from "@/components/LodgeOverviewInventoryAdd";

export const dynamic = "force-dynamic";

export default async function LodgeDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; q?: string; sort?: string; holdsReleased?: string; holdsSkipped?: string }>;
}) {
  const actor = await requireActor();
  if (!can(actor, "inventory.read") && !actor.scopedPermissions.has("inventory.read")) notFound();
  const { id } = await params;
  const { error, q, sort, holdsReleased, holdsSkipped } = await searchParams;
  const lodge = await getLodge(id);
  if (!lodge) notFound();
  if (!can(actor, "inventory.read", { lodgeId: lodge.id })) notFound();
  const query = q?.trim().toLocaleLowerCase() ?? "";
  const [allApartments, apartmentOverview] = await Promise.all([listApartmentsForLodge(id), getLodgeApartmentOverview(id)]);
  const apartments = allApartments
    .filter((apartment) => !query || apartment.name.toLocaleLowerCase().includes(query))
    .sort((a, b) => {
      if (sort === "price-asc") return a.priceMinor - b.priceMinor || a.name.localeCompare(b.name);
      if (sort === "price-desc") return b.priceMinor - a.priceMinor || a.name.localeCompare(b.name);
      if (sort === "name-desc") return b.name.localeCompare(a.name);
      return a.name.localeCompare(b.name);
    });
  const privateApartments = apartments.filter((apartment) => apartment.mode === "PRIVATE");
  const sharedApartments = apartments.filter((apartment) => apartment.mode === "SHARED");
  const canWrite = can(actor, "inventory.write", { lodgeId: lodge.id });
  const canSeeBookings = can(actor, "booking.read", { lodgeId: lodge.id });
  const canCancelBookings = can(actor, "booking.cancel", { lodgeId: lodge.id });
  const canSeePayments = can(actor, "payment.read", { lodgeId: lodge.id });
  const totalRoomsOrUnits = apartmentOverview.reduce((sum, item) => sum + item.roomsOrUnits, 0);
  const totalSpaces = apartmentOverview.reduce((sum, item) => sum + item.totalSpaces, 0);
  const totalAvailable = apartmentOverview.reduce((sum, item) => sum + item.available, 0);
  const totalHeld = apartmentOverview.reduce((sum, item) => sum + item.held, 0);
  const totalOccupied = apartmentOverview.reduce((sum, item) => sum + item.occupied, 0);
  const totalReceived = apartmentOverview.reduce((sum, item) => sum + item.receivedMinor, 0);
  const totalRefunded = apartmentOverview.reduce((sum, item) => sum + item.refundedMinor, 0);
  const totalPaidBookings = apartmentOverview.reduce((sum, item) => sum + item.paidBookings, 0);

  function ApartmentCards({ items }: { items: typeof apartments }) {
    return (
      <div className="grid">
        {items.map((a) => {
          const matchingListings = allApartments.filter((item) => item.mode === a.mode && item.name.trim().toLocaleLowerCase() === a.name.trim().toLocaleLowerCase());
          const listingNumber = matchingListings.findIndex((item) => item.unitId === a.unitId) + 1;
          return (
          <article key={a.unitId} className="listing-card">
            <ImageThumb src={a.image} alt={a.name} />
            <div className="listing-body">
              <h3>{a.name}</h3>
              <div className="badge-row">
                <Badge>{a.mode === "PRIVATE" ? "Private" : "Shared"}</Badge>
                {matchingListings.length > 1 && <Badge>Listing {listingNumber} of {matchingListings.length}</Badge>}
                {a.genderRestriction !== "ANY" && <Badge>{a.genderRestriction === "MALE" ? "Male" : "Female"}</Badge>}
                {a.listingStatus !== "ACTIVE" && <Badge>Archived · hidden from booking</Badge>}
              </div>
              <p className="listing-meta">{a.mode === "PRIVATE" ? (/chalet/i.test(a.name) ? "Chalet" : /single\s*room|room/i.test(a.name) ? "Single Room" : "Private apartment") : "Shared accommodation"}</p>
              {a.overviewFacilities.length > 0 && <p className="listing-meta"><strong>Some amenities:</strong> {a.overviewFacilities.map((name) => name.replace(/\bac\b/gi, "Air Conditioner")).join(", ")}</p>}
              {(a.bedTypes.length > 0 || a.bedSizes.length > 0) && <p className="listing-meta"><strong>{a.bedTypes.join(", ")}</strong>{a.bedSizes.length > 0 ? ` · ${a.bedSizes.join(", ")}` : ""}</p>}
              <p className="listing-price">
                <span className="price-unit">Price</span> <strong>{formatNaira(a.priceMinor)}</strong>
              </p>
              {canWrite && <div className="apartment-admin-card-actions"><Link className="btn secondary" href={`/admin/apartments/${a.unitId}`}>Manage apartment</Link></div>}
            </div>
          </article>
          );
        })}
      </div>
    );
  }

  return (
    <div className="stack lodge-detail-workspace">
      <div className="stack lodge-detail-fixed">
      <p>
        <Link href="/admin/lodges">&larr; All lodges</Link>
      </p>
      <ErrorBanner error={error} />
      {holdsReleased !== undefined && <p className="lodge-hold-release-result" role="status">Released {Number(holdsReleased) || 0} verified checkout {holdsReleased === "1" ? "hold" : "holds"}.{Number(holdsSkipped) > 0 ? ` ${holdsSkipped} skipped because their status changed or a successful payment was recorded.` : ""}</p>}
      <section className="card lodge-overview stack">
        <div className="admin-page-heading">
          <div className="lodge-overview-copy"><span className="eyebrow">{lodge.status === "ACTIVE" ? "Active property" : "Archived property"} · {lodge.privateBookingOnly ? "Private booking" : "Public booking"}</span><h2>{lodge.name}</h2><p><strong>Address:</strong> {lodge.address || "Not provided"}</p><p><strong>Distance to Old Auditorium:</strong> {lodge.proximityKm ? `${lodge.proximityKm} km` : "Not provided"}</p></div>
          <div className="lodge-actions">
            {canWrite && <Link className="btn secondary" href={`/admin/lodges/${lodge.id}/edit`}>Edit Lodge Details</Link>}
            {canWrite && <Link className="btn" href={`/admin/lodges/${lodge.id}/apartments/new`}>Add an Apartment</Link>}
            {canWrite && <form method="post" action={`/api/admin/lodges/${lodge.id}`}><input type="hidden" name="intent" value="status"/><input type="hidden" name="status" value={lodge.status === "ACTIVE" ? "INACTIVE" : "ACTIVE"}/><button className="btn secondary" type="submit">{lodge.status === "ACTIVE" ? "Archive lodge" : "Restore lodge"}</button></form>}
            {canWrite && <form method="post" action={`/api/admin/lodges/${lodge.id}/delete`}><input type="hidden" name="intent" value="delete"/><ConfirmSubmitButton className="btn danger-quiet" confirmation={`Permanently delete “${lodge.name}”? It must have no apartments or historical records.`}><Trash2 aria-hidden="true"/>Delete lodge</ConfirmSubmitButton></form>}
          </div>
        </div>
        <div className="lodge-contact-summary">
          <span><strong>Coordinator:</strong> {lodge.contactName || "Not provided"}</span>
          <span className="lodge-contact-separator" aria-hidden="true">|</span>
          <span><strong>Phone Number:</strong> {lodge.contactPhone || "Not provided"}</span>
        </div>
        {lodge.images.length > 0 && <div className="lodge-photo-strip">{lodge.images.map((src, i) => <ImageThumb key={i} src={src} alt={`${lodge.name} photo ${i + 1}`} aspect="16/10" />)}</div>}
      </section>

      {canWrite && <PrivateLodgeInvites lodgeId={lodge.id} enabled={lodge.privateBookingOnly && lodge.status === "ACTIVE"} apartments={apartmentOverview.filter((item) => item.listingStatus === "ACTIVE").map(({ categoryId, name }) => ({ id: categoryId, name }))} />}

      <section className="stack" aria-labelledby="lodge-operations-heading">
        <div className="admin-page-heading"><div><span className="eyebrow">Live lodge snapshot</span><h2 id="lodge-operations-heading">Rooms, availability & payments</h2><p>Availability reflects paid allocations and active checkout holds. Shared apartments show bedspaces; private apartments show bookable units.</p></div></div>
        <section className="occupancy-report-summary" aria-label="Lodge totals">
          <article className="card"><span>Apartments</span><strong>{apartmentOverview.length}</strong><small>Listings in this lodge</small></article>
          <article className="card"><span>Rooms / units</span><strong>{totalRoomsOrUnits}</strong><small>Current active inventory</small></article>
          <article className="card"><span>Total spaces</span><strong>{totalSpaces}</strong><small>Bedspaces and private units</small></article>
          <article className="card"><span>Available</span><strong>{totalAvailable}</strong><small>Bedspaces or private units</small></article>
          <article className="card"><span>On checkout hold</span><strong>{totalHeld}</strong><small>Temporary reservations</small></article>
          <article className="card"><span>Occupied</span><strong>{totalOccupied}</strong><small>Paid, allocated spaces</small></article>
          {canSeePayments && <article className="card"><span>Paid booking value</span><strong>{formatNaira(totalReceived)}</strong><small>{formatNaira(totalRefunded)} refunded</small></article>}
        </section>
        {canCancelBookings && totalHeld > 0 && <form method="post" action={`/api/admin/lodges/${lodge.id}/hold-release`} className="card lodge-bulk-hold-release">
          <div><strong>Release verified checkout holds</strong><p>Release every active pending hold for this lodge. Check Paystack first; successful payments are protected automatically.</p></div>
          <label className="field"><span>Paystack verification note</span><input name="providerNote" required minLength={5} maxLength={160} defaultValue="Verified failed or abandoned in Paystack by admin" /></label>
          <ConfirmSubmitButton className="btn danger-quiet" confirmation={`Release all active pending checkout holds for ${lodge.name} (currently showing ${totalHeld} held spaces)? Only do this after verifying each checkout is failed, abandoned, or cancelled in Paystack. Successful payment records will not be released.`}>Release all verified holds</ConfirmSubmitButton>
        </form>}
        <section className="card data-table-card" aria-label="Apartment inventory and payment summary">
          <div className="data-table-heading"><div><h3>Apartment summary</h3><span>{apartmentOverview.length} apartments · {canSeeBookings ? `${totalPaidBookings} paid bookings` : "Bookings hidden"}</span></div></div>
          {apartmentOverview.length ? <div className="data-table-wrap"><table className="data-table">
            <thead><tr><th scope="col">Apartment</th><th scope="col">Mode</th><th scope="col">Rooms / units</th><th scope="col">Rooms with space</th><th scope="col">Spaces available</th><th scope="col">On hold</th><th scope="col">Occupied</th>{canSeeBookings && <th scope="col">Paid bookings</th>}{canSeePayments && <th scope="col">Paid value</th>}{canWrite && <th scope="col">Quick add</th>}</tr></thead>
            <tbody>{apartmentOverview.map((item) => <tr key={item.categoryId}>
              <td data-label="Apartment">{item.name}<small>{item.listingStatus === "ACTIVE" ? "Listed" : "Hidden from booking"}</small></td>
              <td data-label="Mode">{item.mode === "SHARED" ? "Shared" : "Private"}</td>
              <td className="table-cell-nowrap" data-label="Rooms / units">{item.roomsOrUnits}</td>
              <td className="table-cell-nowrap" data-label="Rooms with space">{item.roomsLeft}</td>
              <td className="table-cell-nowrap" data-label="Spaces available">{item.available} {item.mode === "SHARED" ? "bedspaces" : "units"}</td>
              <td className="table-cell-nowrap" data-label="On hold">{item.held}{canCancelBookings && item.heldCheckouts.length > 0 && <details className="lodge-held-checkouts"><summary>Review checkouts</summary><div className="stack">{item.heldCheckouts.map((hold) => <article className="lodge-held-checkout" key={hold.bookingId}><div><Link href={`/admin/bookings/${hold.bookingId}`}>{hold.reference}</Link><small>{hold.paymentStatus} · {hold.spaces} {hold.spaces === 1 ? "space" : "spaces"} · {formatNaira(hold.amountMinor)}</small></div>{hold.paymentStatus === "PENDING" ? <form method="post" action={`/api/admin/bookings/${hold.bookingId}?returnTo=${encodeURIComponent(`/admin/lodges/${lodge.id}`)}`}><input type="hidden" name="intent" value="release-verified-hold"/><label className="field"><span>Verified Paystack result</span><input name="providerNote" required minLength={5} maxLength={160} placeholder="e.g. Abandoned in Paystack"/></label><ConfirmSubmitButton className="btn secondary" confirmation={`Release ${hold.spaces} held ${hold.spaces === 1 ? "space" : "spaces"} for ${hold.reference}? Confirm that Paystack shows this checkout as failed, abandoned, or cancelled. This will cancel the pending ticket and make the space bookable again.`}>Release verified hold</ConfirmSubmitButton></form> : <small>Only pending checkouts can be released here.</small>}</article>)}</div></details>}</td>
              <td className="table-cell-nowrap" data-label="Occupied">{item.occupied}</td>
              {canSeeBookings && <td className="table-cell-nowrap" data-label="Paid bookings">{item.paidBookings}</td>}
              {canSeePayments && <td className="table-cell-nowrap" data-label="Paid value">{formatNaira(item.receivedMinor)}{item.refundedMinor > 0 && <small>{formatNaira(item.refundedMinor)} refunded</small>}</td>}
              {canWrite && <td data-label="Quick add">{lodge.status === "ACTIVE" && item.listingStatus === "ACTIVE" ? <LodgeOverviewInventoryAdd categoryId={item.categoryId} unitId={item.unitId} mode={item.mode} /> : <span>Restore listing to add inventory</span>}</td>}
            </tr>)}</tbody>
          </table></div> : <div className="empty-state"><h3>No apartments yet</h3><p>Add an apartment to see its inventory and payment summary here.</p></div>}
        </section>
      </section>

      </div>
      <section className="stack lodge-apartments-panel">
      <div className="admin-page-heading apartment-list-heading">
        <div><span className="eyebrow">Accommodation inventory</span><h2>Apartments</h2><p>Search and sort this lodge’s private and shared listings.</p></div>
      </div>
      {allApartments.length > 0 && (
        <form method="get" className="directory-tools" role="search">
          <div className="directory-search-group"><label className="directory-search"><span className="sr-only">Search apartments</span><input name="q" type="search" defaultValue={q} placeholder="Search apartments by name" /></label><button className="btn secondary" type="submit">Search</button></div>
          <label className="directory-sort"><span>Sort by</span><AutoSubmitSelect name="sort" defaultValue={sort ?? "name-asc"} options={[{ value: "name-asc", label: "Name: A to Z" }, { value: "name-desc", label: "Name: Z to A" }, { value: "price-asc", label: "Price: lowest first" }, { value: "price-desc", label: "Price: highest first" }]} /></label>
        </form>
      )}
      {allApartments.length === 0 ? (
        <p>No apartments yet. Add the first one below.</p>
      ) : apartments.length === 0 ? (
        <p>No apartments match “{q}”. Try another name.</p>
      ) : (
        <div className="stack apartment-sections">
          {privateApartments.length > 0 && <section className="stack"><h3>Private apartments</h3><ApartmentCards items={privateApartments} /></section>}
          {sharedApartments.length > 0 && <section className="stack"><h3>Shared apartments</h3><ApartmentCards items={sharedApartments} /></section>}
        </div>
      )}
      </section>
    </div>
  );
}
