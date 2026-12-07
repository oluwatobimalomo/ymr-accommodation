import Link from "next/link";
import { notFound } from "next/navigation";
import { Trash2 } from "lucide-react";
import { ErrorBanner } from "@/components/AdminChrome";
import { Badge } from "@/components/Badge";
import { ImageThumb } from "@/components/ImageThumb";
import { AutoSubmitSelect } from "@/components/AutoSubmitSelect";
import { requireActor } from "@/lib/auth/require";
import { can } from "@/lib/authz/authorize";
import { listApartmentsForLodge } from "@/lib/inventory/apartments";
import { getLodge } from "@/lib/inventory/lodges";
import { formatNaira } from "@/lib/format-currency";
import { ConfirmSubmitButton } from "@/components/ConfirmSubmitButton";

export const dynamic = "force-dynamic";

export default async function LodgeDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; q?: string; sort?: string }>;
}) {
  const actor = await requireActor();
  if (!can(actor, "inventory.read")) notFound();
  const { id } = await params;
  const { error, q, sort } = await searchParams;
  const lodge = await getLodge(id);
  if (!lodge) notFound();
  const query = q?.trim().toLocaleLowerCase() ?? "";
  const allApartments = await listApartmentsForLodge(id);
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
  const canWrite = can(actor, "inventory.write");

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
              {a.description && <p className="listing-meta">{a.description}</p>}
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
      <section className="card lodge-overview stack">
        <div className="admin-page-heading">
          <div className="lodge-overview-copy"><span className="eyebrow">{lodge.status === "ACTIVE" ? "Active property" : "Archived property"}</span><h2>{lodge.name}</h2><p><strong>Address:</strong> {lodge.address || "Not provided"}</p><p><strong>Distance to Old Auditorium:</strong> {lodge.proximityKm ? `${lodge.proximityKm} km` : "Not provided"}</p></div>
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
