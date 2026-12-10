"use client";

import { useState, type FormEvent } from "react";
import { ApartmentBrowser, type ApartmentListing } from "@/components/ApartmentBrowser";

type Access = { invitedEmail: string; lodgeName: string; lodgeSlug: string; apartments: ApartmentListing[] };

export function PrivateLodgeBookingAccess({ token }: { token: string }) {
  const [email, setEmail] = useState("");
  const [access, setAccess] = useState<Access | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      const response = await fetch(`/api/booking/private-lodge/${encodeURIComponent(token)}/access`, {
        method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", body: JSON.stringify({ email }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "We could not verify this invitation.");
      setAccess(body as Access);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "We could not verify this invitation."); }
    finally { setBusy(false); }
  }
  if (access) return <section className="stack private-lodge-access-results">
    <header className="card stack"><span className="eyebrow">Invitation email matched</span><h1>{access.lodgeName}</h1><p>Choose apartments and spaces for this reservation. The invited email is checked separately from the booking contact email.</p></header>
    <ApartmentBrowser apartments={access.apartments} lodgeName={access.lodgeName} lodgeSlug={access.lodgeSlug} privateLodgeAccess={{ token, email: access.invitedEmail }} />
  </section>;
  return <main className="container private-lodge-access-page">
    <section className="card stack">
      <span className="eyebrow">Private lodge invitation</span><h1>Open your reservation link</h1>
      <p>Enter the email address this invitation was sent to. Once verified, you can choose accommodation at the reserved lodge and use another email for the booking contact if you are assisting someone else.</p>
      <form className="stack" onSubmit={submit}>
        <label className="field"><span>Invited booker email</span><input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required /></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="btn" type="submit" disabled={busy}>{busy ? "Verifying…" : "View this lodge"}</button>
      </form>
    </section>
  </main>;
}
