import Link from "next/link";
import { notFound } from "next/navigation";
import { Archive, RotateCcw, Trash2 } from "lucide-react";
import { ErrorBanner } from "@/components/AdminChrome";
import { Badge } from "@/components/Badge";
import { ImageThumb } from "@/components/ImageThumb";
import { ApartmentOrdersTable } from "@/components/ApartmentOrdersTable";
import { ImageUploadInput } from "@/components/ImageUploadInput";
import { ApartmentStayDates } from "@/components/ApartmentStayDates";
import { ApartmentAmenitiesForm } from "@/components/ApartmentAmenitiesForm";
import { ApartmentRoomInventory } from "@/components/ApartmentRoomInventory";
import { PrivateBookingInvites } from "@/components/PrivateBookingInvites";
import { requireActor } from "@/lib/auth/require";
import { can } from "@/lib/authz/authorize";
import { getApartmentDetail, getApartmentInventory, getApartmentOrders } from "@/lib/inventory/apartments";
import { listFacilities } from "@/lib/inventory/facilities";
import { getLodge } from "@/lib/inventory/lodges";
import { ConfirmSubmitButton } from "@/components/ConfirmSubmitButton";

export const dynamic = "force-dynamic";

const BED_TYPES = ["Single Bed", "Double Bed", "Bunk", "Triple Bed"];
const BED_SIZES = ["4x6", "6x6", "3x6", "5x6"];

export default async function ApartmentDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; tab?: string }>;
}) {
  const actor = await requireActor();
  if (!can(actor, "inventory.read")) notFound();
  const { id } = await params;
  const { error, tab: requestedTab } = await searchParams;
  const tab = requestedTab === "orders" || requestedTab === "inventory" || requestedTab === "private" ? requestedTab : "customize";
  const detail = await getApartmentDetail(id);
  if (!detail) notFound();
  const { unit, category, facilityIds, overviewFacilityIds } = detail;
  const lodge = await getLodge(category.lodgeId);
  const inventory = await getApartmentInventory(id);
  const currentBedspacesPerRoom = detail.rooms.find(({ room }) => room.status === "ACTIVE")?.bedspaceList.filter((space) => space.status !== "RETIRED").length || 2;
  const orders = tab === "orders" ? (await getApartmentOrders(actor, id) ?? []) : [];
  const allFacilities = (await listFacilities()).filter((facility) => !["bed", "air conditioning"].includes(facility.name.trim().toLowerCase()));
  const canWrite = can(actor, "inventory.write");
  return (
    <div className="stack admin-page apartment-admin-page">
      <Link className="back-link" href={`/admin/lodges/${category.lodgeId}`}>&larr; {lodge?.name ?? "Lodge"}</Link>
      <header className="apartment-admin-heading">
        <div><span className="eyebrow">{category.mode === "PRIVATE" ? "Private apartment" : "Shared apartment"} · Apartment management</span><h1>{unit.name}</h1><p>Update the guest listing, manage room inventory, and review booking activity.</p></div>
        <div className="apartment-admin-heading-actions"><div className="badge-row"><Badge>{category.mode === "PRIVATE" ? "Private" : "Shared"}</Badge>{category.genderRestriction !== "ANY" && <Badge>{category.genderRestriction === "MALE" ? "Male" : "Female"}</Badge>}<Badge>{category.status === "ACTIVE" ? "Listed" : "Archived"}</Badge></div>{canWrite && <div className="apartment-admin-actions">{category.status === "ACTIVE" ? <form method="post" action={`/api/admin/apartments/${unit.id}`}><input type="hidden" name="intent" value="status"/><input type="hidden" name="status" value="INACTIVE"/><ConfirmSubmitButton className="btn secondary" confirmation={`Archive “${unit.name}”? It will be hidden from new bookings while its history remains available.`}><Archive aria-hidden="true"/>Archive</ConfirmSubmitButton></form> : <form method="post" action={`/api/admin/apartments/${unit.id}`}><input type="hidden" name="intent" value="status"/><input type="hidden" name="status" value="ACTIVE"/><button className="btn secondary" type="submit"><RotateCcw aria-hidden="true"/>Restore listing</button></form>}<form method="post" action={`/api/admin/apartments/${unit.id}/delete`}><input type="hidden" name="intent" value="delete"/><ConfirmSubmitButton className="btn danger-quiet" confirmation={`Permanently delete “${unit.name}”? This is unavailable when the apartment has booking or allocation history.`}><Trash2 aria-hidden="true"/>Delete permanently</ConfirmSubmitButton></form></div>}</div>
      </header>
      <ErrorBanner error={error} />

      <nav className="admin-tabs" aria-label="Apartment management">
        <Link aria-current={tab === "orders" ? "page" : undefined} href={`?tab=orders`}>Orders</Link>
        <Link aria-current={tab === "inventory" ? "page" : undefined} href={`?tab=inventory`}>Inventory</Link>
        {canWrite && <Link aria-current={tab === "private" ? "page" : undefined} href={`?tab=private`}>Private links</Link>}
        <Link aria-current={tab === "customize" ? "page" : undefined} href={`?tab=customize`}>Customize</Link>
      </nav>

      {tab === "private" && canWrite && <PrivateBookingInvites categoryId={category.id} unitId={unit.id} mode={category.mode} genderRestriction={category.genderRestriction} currentBedspacesPerRoom={currentBedspacesPerRoom} />}

      {tab === "inventory" && inventory && <section className="card stack">
        <div><h2>Inventory</h2><p className="listing-meta">{inventory.available} available of {inventory.stock} listed units. {inventory.available <= category.lowStockAlert ? "Low stock alert threshold reached." : ""}</p></div>
        <form method="post" action={`/api/admin/apartments/${unit.id}`} className="inventory-fields">
          <input type="hidden" name="intent" value="inventory" />
          <label className="field">Price (₦)<input name="priceNaira" type="number" min="0.01" step="0.01" defaultValue={category.defaultPriceMinor / 100} required /></label>
          <label className="field">No. in stock<input name="stock" type="number" min="0" step="1" defaultValue={inventory.stock} required /></label>
          <label className="field">Minimum order<input name="minOrder" type="number" min="1" step="1" defaultValue={category.minOrderQuantity} required /></label>
          <label className="field">Maximum order<input name="maxOrder" type="number" min={category.minOrderQuantity} step="1" defaultValue={category.maxOrderQuantity ?? ""} placeholder="No limit" /></label>
          <label className="field">Low stock alert at<input name="lowStockAlert" type="number" min="0" step="1" defaultValue={category.lowStockAlert} required /></label>
          <label className="checkbox-option inventory-list-toggle"><input name="listed" type="checkbox" defaultChecked={category.status === "ACTIVE"} /><span>{category.status === "ACTIVE" ? "Listed for guest booking" : "Archived from guest booking"}<small>Unlisting hides this apartment from new bookings and preserves its order history.</small></span></label>
          <button className="btn" type="submit">Save inventory</button>
        </form>
      </section>}

      {tab === "orders" && <section className="card stack">
        <div className="orders-heading"><div><h2>Orders</h2></div></div>
        {orders.length ? <ApartmentOrdersTable orders={orders.map((order) => ({ ...order, createdAt: order.createdAt.toISOString() }))} /> : <p>No orders yet.</p>}
      </section>}

      {tab === "customize" && <div className="apartment-customize-layout">
      <section className="card stack apartment-customize-details">
        <div className="apartment-customize-section-heading"><span className="eyebrow">Listing profile</span><h2>Apartment details</h2><p>Name and stay dates shown to guests.</p></div>
        <form method="post" action={`/api/admin/apartments/${unit.id}`} className="apartment-details-form">
          <input type="hidden" name="intent" value="update" />
          <div className="field">
            <label htmlFor="name">Name</label>
            <input id="name" name="name" defaultValue={unit.name} required />
          </div>
          <ApartmentStayDates checkInDate={category.checkInDate} checkOutDate={category.checkOutDate} />
          <button className="btn" type="submit">
            Save
          </button>
        </form>
      </section>

      <section className="card stack apartment-customize-photos">
        <div className="apartment-customize-section-heading"><span className="eyebrow">Guest gallery</span><h2>Photos</h2><p>{unit.images.length} saved · The first kept photo is the cover guests see.</p></div>
        {unit.images.length > 0 ? <div className="apartment-photo-gallery">{unit.images.map((src, i) => (
          <article className="apartment-photo-card" key={i}><ImageThumb src={src} alt={`${unit.name} photo ${i + 1}`} aspect="16/10" /><div className="apartment-photo-card-meta"><span>{i === 0 ? <strong>Listing cover</strong> : `Photo ${i + 1}`}</span><label><input type="checkbox" name="keepImage" value={i} defaultChecked form="apartment-images-form" /><span>Keep photo</span></label></div></article>
        ))}</div> : <div className="apartment-photo-empty"><strong>No photos yet</strong><span>Add clear room photos to help guests choose this apartment.</span></div>}
        <form
          id="apartment-images-form"
          method="post"
          action={`/api/admin/apartments/${unit.id}`}
          encType="multipart/form-data"
          className="apartment-photo-upload"
        >
          <input type="hidden" name="intent" value="images" />
          <div><strong>Add to the gallery</strong><span>JPG, PNG, WebP or GIF. Large photos are optimized before upload.</span></div>
          <label className="field"><span>Choose photos</span><ImageUploadInput id="images" /></label>
          <button className="btn secondary" type="submit">Save photo changes</button>
        </form>
      </section>

      {allFacilities.length > 0 && (
        <section className="card stack apartment-customize-amenities">
          <div className="apartment-customize-section-heading"><span className="eyebrow">What guests get</span><h2>Amenities</h2></div>
          <ApartmentAmenitiesForm action={`/api/admin/apartments/${unit.id}`} facilities={allFacilities} initialFacilityIds={facilityIds} initialOverviewIds={overviewFacilityIds} />
        </section>
      )}

      <section className="card stack apartment-customize-beds">
        <div className="apartment-customize-section-heading"><span className="eyebrow">Sleeping arrangement</span><h2>Beds</h2><p>Choose the types and sizes available in this apartment.</p></div>
        <form method="post" action={`/api/admin/apartments/${unit.id}`} className="stack">
          <input type="hidden" name="intent" value="beds" />
          <fieldset className="checkbox-field">
            <legend>Bed type</legend>
            <div className="checkbox-grid">
              {BED_TYPES.map((bedType) => (
                <label className="checkbox-option" key={bedType}>
                  <input type="checkbox" name="bedTypes" value={bedType} defaultChecked={unit.bedTypes.includes(bedType) || unit.bedSpecifications.includes(bedType)} />
                  <span>{bedType}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="checkbox-field">
            <legend>Bed size</legend>
            <div className="checkbox-grid">
              {BED_SIZES.map((bedSize) => (
                <label className="checkbox-option" key={bedSize}>
                  <input type="checkbox" name="bedSizes" value={bedSize} defaultChecked={unit.bedSizes.includes(bedSize) || unit.bedSpecifications.includes(bedSize)} />
                  <span>{bedSize}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <button className="btn secondary" type="submit">Save beds</button>
        </form>
      </section>

      {category.mode === "SHARED" && <ApartmentRoomInventory apartmentId={unit.id} rooms={detail.rooms} canEditInventory={canWrite} />}
      </div>}
    </div>
  );
}
