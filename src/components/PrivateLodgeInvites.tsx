"use client";

import { useEffect, useState } from "react";
import { Copy, Link2, XCircle } from "lucide-react";

type Invite = { id: string; recipientName: string; recipientEmail: string; status: string; expiresAt: string; createdAt: string };

export function PrivateLodgeInvites({ lodgeId, enabled }: { lodgeId: string; enabled: boolean }) {
  const [invites, setInvites] = useState<Invite[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [createdUrl, setCreatedUrl] = useState("");
  const [busy, setBusy] = useState(false);
  async function refresh() {
    const response = await fetch(`/api/admin/private-lodge-booking-invites?lodgeId=${encodeURIComponent(lodgeId)}`, { cache: "no-store" });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? "Could not load private links.");
    setInvites(body.invites);
  }
  useEffect(() => { if (enabled) refresh().catch((reason) => setError(reason.message)); }, [lodgeId, enabled]);
  async function create(form: FormData) {
    setBusy(true); setError(""); setNotice(""); setCreatedUrl("");
    try {
      const response = await fetch("/api/admin/private-lodge-booking-invites", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lodgeId, recipientName: form.get("recipientName"), recipientEmail: form.get("recipientEmail"), expiresInHours: Number(form.get("expiresInHours")) }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Could not create the lodge link.");
      setCreatedUrl(new URL(body.url, window.location.origin).toString());
      setNotice("Private lodge link created. Share it only with the invited booker.");
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not create the lodge link."); }
    finally { setBusy(false); }
  }
  async function cancel(id: string) {
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`/api/admin/private-lodge-booking-invites/${id}`, { method: "DELETE" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Could not cancel the link.");
      setNotice("Link cancelled."); await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not cancel the link."); }
    finally { setBusy(false); }
  }
  return <section className="card stack private-lodge-invites">
    <div><span className="eyebrow">Invite-only reservations</span><h2>Private lodge booking links</h2><p className="listing-meta">This lodge is hidden from public accommodation pages. Invited bookers enter the email address listed here before viewing the lodge. They may use different booking contact details at checkout.</p></div>
    {enabled ? <form className="inventory-fields" action={(form) => create(form)}>
      <label className="field">Invited booker name<input name="recipientName" required maxLength={120}/></label>
      <label className="field">Invited booker email<input name="recipientEmail" type="email" required maxLength={254}/></label>
      <label className="field">Link expires<select name="expiresInHours" defaultValue="24"><option value="1">1 hour</option><option value="6">6 hours</option><option value="12">12 hours</option><option value="24">24 hours</option><option value="48">48 hours</option><option value="72">72 hours</option></select></label>
      <button className="btn" disabled={busy} type="submit"><Link2 size={17}/>Create lodge link</button>
    </form> : <p className="alert">Enable “Private booking only” in lodge settings to issue lodge-level links.</p>}
    {error && <p role="alert" className="form-error">{error}</p>}{notice && <p role="status" className="form-success">{notice}</p>}
    {createdUrl && <div className="private-booking-link"><code>{createdUrl}</code><button type="button" className="btn secondary" onClick={() => navigator.clipboard.writeText(createdUrl).then(() => setNotice("Link copied."))}><Copy size={16}/>Copy link</button></div>}
    <div className="stack"><h3>Issued lodge links</h3>{invites.length ? invites.map((invite) => <article className="private-booking-invite" key={invite.id}><div><strong>{invite.recipientName}</strong><span>{invite.recipientEmail}</span><small>Expires {new Date(invite.expiresAt).toLocaleString()}</small></div><div className="badge-row"><span className="status-pill">{invite.status}</span>{invite.status === "ACTIVE" && <button type="button" className="btn secondary" disabled={busy} onClick={() => cancel(invite.id)}><XCircle size={16}/>Cancel</button>}</div></article>) : <p>No lodge-level links have been issued.</p>}</div>
  </section>;
}
