import Link from "next/link";
import { notFound } from "next/navigation";
import { ErrorBanner } from "@/components/AdminChrome";
import { ImageThumb } from "@/components/ImageThumb";
import { ImageUploadInput } from "@/components/ImageUploadInput";
import { requireActor } from "@/lib/auth/require";
import { can } from "@/lib/authz/authorize";
import { getLodge } from "@/lib/inventory/lodges";

export const dynamic = "force-dynamic";

export default async function EditLodgePage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const actor = await requireActor();
  if (!can(actor, "inventory.write")) return <p>You do not have permission to edit lodges.</p>;
  const [{ id }, { error }] = await Promise.all([params, searchParams]);
  const lodge = await getLodge(id);
  if (!lodge) notFound();

  return (
    <div className="stack admin-page lodge-editor-page">
      <Link className="back-link" href={`/admin/lodges/${id}`}>&larr; Back to {lodge.name}</Link>
      <div className="admin-page-heading lodge-editor-heading"><div><span className="eyebrow">Property settings / {lodge.status === "ACTIVE" ? "Active lodge" : "Archived lodge"}</span><h1>{lodge.name}</h1><p>Manage the listing guests see, how they contact the lodge, and the photos that help them choose it.</p></div><Link className="btn secondary" href={`/admin/lodges/${id}`}>View lodge</Link></div>
      <ErrorBanner error={error} />
      <section className="card stack lodge-details-card">
        <div className="lodge-section-heading"><div><span className="eyebrow">Listing profile</span><h2>Lodge details</h2></div><p>Keep the location and coordinator information current for guests and staff.</p></div>
        <form method="post" action={`/api/admin/lodges/${id}`} className="lodge-details-form">
          <input type="hidden" name="intent" value="update" />
          <div className="field"><label htmlFor="name">Lodge name</label><input id="name" name="name" defaultValue={lodge.name} required autoComplete="organization" /></div>
          <div className="field lodge-form-wide"><label htmlFor="address">Address or area</label><input id="address" name="address" defaultValue={lodge.address} autoComplete="street-address" /></div>
          <div className="field"><label htmlFor="proximityKm">Distance to Old Auditorium</label><div className="lodge-input-with-unit"><input id="proximityKm" name="proximityKm" type="number" min="0" step="0.1" defaultValue={lodge.proximityKm ?? ""} placeholder="e.g. 1.5" /><span>km</span></div></div>
          <div className="field"><label htmlFor="contactName">Coordinator name</label><input id="contactName" name="contactName" defaultValue={lodge.contactName} autoComplete="name" /></div>
          <div className="field"><label htmlFor="contactPhone">Coordinator phone</label><input id="contactPhone" name="contactPhone" type="tel" defaultValue={lodge.contactPhone} autoComplete="tel" /></div>
          <div className="field lodge-form-wide"><label htmlFor="whatsappGroupUrl">Lodge WhatsApp group invite link <span className="field-optional">Optional</span></label><input id="whatsappGroupUrl" name="whatsappGroupUrl" type="url" inputMode="url" defaultValue={lodge.whatsappGroupUrl ?? ""} placeholder="https://chat.whatsapp.com/…" aria-describedby="whatsapp-group-help" /><small id="whatsapp-group-help" className="field-hint">Guests can request to join after booking. Lodge coordinators approve requests in WhatsApp.</small></div>
          <label className="checkbox-option lodge-form-wide"><input type="checkbox" name="familyGroupFriendly" defaultChecked={lodge.familyGroupFriendly}/><span>Best for families &amp; groups<small>Show this recommendation on the lodge page after guests open its listing.</small></span></label>
          <label className="checkbox-option lodge-form-wide"><input type="checkbox" name="personalTransportRecommended" defaultChecked={lodge.personalTransportRecommended}/><span>Personal transport recommended<small>Let guests know that they should arrange their own transport to the Old Auditorium.</small></span></label>
          <label className="checkbox-option lodge-form-wide"><input type="checkbox" name="privateBookingOnly" defaultChecked={lodge.privateBookingOnly}/><span>Private booking only<small>Hide this lodge from public accommodation pages and require an invited email for new bookings.</small></span></label>
          <div className="lodge-form-actions lodge-form-wide"><span>Changes apply to the public lodge listing.</span><button className="btn" type="submit">Save lodge details</button></div>
        </form>
      </section>
      <section className="card stack lodge-details-card">
        <div className="lodge-section-heading"><div><span className="eyebrow">Gallery</span><h2>Property photos</h2></div><p>{lodge.images.length} {lodge.images.length === 1 ? "photo" : "photos"} saved · The first kept photo becomes the listing cover.</p></div>
        {lodge.images.length > 0 ? <div className="lodge-photo-grid">{lodge.images.map((src, i) => <article key={i} className={`lodge-photo-card${i === 0 ? " is-cover" : ""}`}><ImageThumb src={src} alt={`${lodge.name} photo ${i + 1}`} aspect="16/10" /><div className="lodge-photo-card-meta"><span>{i === 0 ? <strong className="lodge-cover-badge">Listing cover</strong> : <span>Photo {i + 1}</span>}</span><label className="image-keep-label"><input type="checkbox" name="keepImage" value={i} defaultChecked form="lodge-images-form" /><span>Keep</span></label></div></article>)}</div> : <div className="lodge-empty-gallery"><span aria-hidden="true">▧</span><strong>No property photos yet</strong><p>Add a few clear photos so guests can picture the lodge before booking.</p></div>}
        <form id="lodge-images-form" method="post" action={`/api/admin/lodges/${id}`} encType="multipart/form-data" className="lodge-photo-form">
          <input type="hidden" name="intent" value="images" />
          <div className="lodge-photo-upload"><div className="lodge-photo-upload-copy"><strong>Add photos to the gallery</strong><span>JPG, PNG, WebP or GIF. Large images are optimized before upload.</span></div><div className="field"><label htmlFor="images">Choose photos</label><ImageUploadInput id="images" /></div><button className="btn secondary" type="submit">Save photo changes</button></div>
        </form>
      </section>
      <section className="lodge-status-row"><div><strong>Listing status</strong><span>{lodge.status === "ACTIVE" ? "Guests can currently find and book this lodge." : "This lodge is hidden from guest booking."}</span></div><form method="post" action={`/api/admin/lodges/${id}`}>
        <input type="hidden" name="intent" value="status" /><input type="hidden" name="status" value={lodge.status === "ACTIVE" ? "INACTIVE" : "ACTIVE"} />
        <button className="btn secondary" type="submit">{lodge.status === "ACTIVE" ? "Deactivate lodge" : "Reactivate lodge"}</button>
      </form></section>
    </div>
  );
}
