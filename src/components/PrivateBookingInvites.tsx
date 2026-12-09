"use client";

import { useEffect, useState } from "react";
import { Copy, Link2, XCircle } from "lucide-react";

type Invite = { id: string; recipientName: string; recipientEmail: string; reservedQuantity: number; usedQuantity: number; status: string; expiresAt: string; createdAt: string };

export function PrivateBookingInvites({ categoryId, unitId, mode, genderRestriction, currentBedspacesPerRoom }: { categoryId: string; unitId: string; mode: "PRIVATE" | "SHARED"; genderRestriction: "ANY" | "MALE" | "FEMALE"; currentBedspacesPerRoom: number }) {
  const [invites, setInvites] = useState<Invite[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [createdUrl, setCreatedUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [addInventory, setAddInventory] = useState(false);
  const [newRoomCount, setNewRoomCount] = useState(1);
  const [newBedspacesPerRoom, setNewBedspacesPerRoom] = useState(currentBedspacesPerRoom);

  async function refresh() {
    const response = await fetch(`/api/admin/private-booking-invites?categoryId=${encodeURIComponent(categoryId)}`, { cache: "no-store" });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? "Could not load private links.");
    setInvites(body.invites);
  }
  useEffect(() => { refresh().catch((reason) => setError(reason.message)); }, [categoryId]);

  async function create(form: FormData) {
    setBusy(true); setError(""); setNotice(""); setCreatedUrl("");
    try {
      const response = await fetch("/api/admin/private-booking-invites", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        categoryId, unitId, recipientName: form.get("recipientName"), recipientEmail: form.get("recipientEmail"), recipientGender: form.get("recipientGender"),
        quantity: addInventory ? (mode === "SHARED" ? newRoomCount * newBedspacesPerRoom : newRoomCount) : Number(form.get("quantity")),
        expiresInHours: Number(form.get("expiresInHours")),
        addInventory: addInventory ? { count: newRoomCount, bedspacesPerRoom: mode === "SHARED" ? newBedspacesPerRoom : undefined } : undefined,
      }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Could not create link.");
      setCreatedUrl(new URL(body.url, window.location.origin).toString());
      const added = body.addedRoomCount ? `${body.addedRoomCount} room(s) and ${body.reservedQuantity} bedspaces added and reserved. ` : body.addedUnitCount ? `${body.addedUnitCount} unit(s) added and reserved. ` : "";
      setNotice(`${added}Private link created. Copy and send it directly to this guest.`);
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not create link."); }
    finally { setBusy(false); }
  }

  async function cancel(id: string) {
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`/api/admin/private-booking-invites/${id}`, { method: "DELETE" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Could not cancel link.");
      setNotice("Link cancelled and its unclaimed spaces released."); await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not cancel link."); }
    finally { setBusy(false); }
  }

  return <section className="card stack">
    <div><span className="eyebrow">Recipient-only access</span><h2>Private booking links</h2><p className="listing-meta">Reserve spaces for a named guest. Their email is checked at checkout, and unclaimed spaces stay unavailable to public bookings until the link expires or is cancelled. Copy the link when it is created; for security, it is shown only once.</p></div>
    <form className="inventory-fields" action={(form) => create(form)}>
      <label className="field">Guest name<input name="recipientName" required maxLength={120} /></label>
      <label className="field">Guest email<input name="recipientEmail" type="email" required maxLength={254} /></label>
      {mode === "SHARED" && <label className="field">Guest gender{genderRestriction === "ANY" ? <select name="recipientGender" defaultValue="" required><option value="" disabled>Select gender</option><option value="FEMALE">Female</option><option value="MALE">Male</option></select> : <><input type="hidden" name="recipientGender" value={genderRestriction} /><span className="listing-meta">{genderRestriction === "FEMALE" ? "Female" : "Male"} spaces only</span></>}</label>}
      <label className="checkbox-option private-inventory-toggle"><input name="addInventoryNow" type="checkbox" checked={addInventory} onChange={(event) => setAddInventory(event.target.checked)} /><span>Add new inventory and reserve it for this guest<small>New spaces are created and held for the guest in one transaction.</small></span></label>
      {addInventory ? <>
        <label className="field">{mode === "SHARED" ? "New rooms to add" : "New units to add"}<input type="number" min="1" max="50" value={newRoomCount} onChange={(event) => setNewRoomCount(Math.max(1, Number(event.target.value)))} required /></label>
        {mode === "SHARED" && <label className="field">Bedspaces per new room<input type="number" min="1" max="50" value={newBedspacesPerRoom} onChange={(event) => setNewBedspacesPerRoom(Math.max(1, Number(event.target.value)))} required /></label>}
        <p className="listing-meta private-inventory-total">This link will reserve {mode === "SHARED" ? newRoomCount * newBedspacesPerRoom : newRoomCount} {mode === "SHARED" ? "bedspaces" : "units"}.</p>
      </> : <label className="field">Spaces to reserve<input name="quantity" type="number" min="1" max="50" defaultValue="1" required /></label>}
      <label className="field">Link expires<select name="expiresInHours" defaultValue="24"><option value="1">1 hour</option><option value="6">6 hours</option><option value="12">12 hours</option><option value="24">24 hours</option><option value="48">48 hours</option><option value="72">72 hours</option></select></label>
      <button className="btn" disabled={busy} type="submit"><Link2 size={17}/>Create private link</button>
    </form>
    {error && <p role="alert" className="form-error">{error}</p>}{notice && <p role="status" className="form-success">{notice}</p>}
    {createdUrl && <div className="private-booking-link"><code>{createdUrl}</code><button type="button" className="btn secondary" onClick={() => navigator.clipboard.writeText(createdUrl).then(() => setNotice("Link copied."))}><Copy size={16}/>Copy link</button></div>}
    <div className="stack"><h3>Issued links</h3>{invites.length ? invites.map((invite) => <article className="private-booking-invite" key={invite.id}>
      <div><strong>{invite.recipientName}</strong><span>{invite.recipientEmail}</span><small>{invite.usedQuantity} of {invite.reservedQuantity} spaces booked · Expires {new Date(invite.expiresAt).toLocaleString()}</small></div>
      <div className="badge-row"><span className="status-pill">{invite.status}</span>{invite.status === "ACTIVE" && <button type="button" className="btn secondary" disabled={busy} onClick={() => cancel(invite.id)}><XCircle size={16}/>Cancel</button>}</div>
    </article>) : <p>No private links have been issued for this apartment.</p>}</div>
  </section>;
}
