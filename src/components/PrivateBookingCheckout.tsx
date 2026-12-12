"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";

export function PrivateBookingCheckout(props: {
  token: string; categoryId: string; email: string; recipientName: string; mode: "PRIVATE" | "SHARED"; recipientGender?: string | null; pricePerOccupant: boolean; maxQuantity: number; unitPriceMinor: number; currency: string;
}) {
  const { token, categoryId, email, recipientName, mode, maxQuantity, unitPriceMinor, currency } = props;
  const [quantity, setQuantity] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(formData: FormData) {
    setBusy(true); setError("");
    try {
      const occupants = Array.from({ length: quantity }, (_, i) => ({
        name: String(formData.get(`guest-${i}`) ?? "").trim(),
        gender: String(formData.get(`gender-${i}`) ?? props.recipientGender ?? "UNSPECIFIED"),
      }));
      const response = await fetch(`/api/booking/private/${encodeURIComponent(token)}/checkout`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ categoryId, bookerName: formData.get("name"), bookerPhone: formData.get("phone"), bookerEmail: formData.get("email"), occupants }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message = typeof body.error === "string" ? body.error : "Could not start checkout.";
        throw new Error(typeof body.requestId === "string" ? `${message} (Reference: ${body.requestId})` : message);
      }
      if (typeof body.redirectUrl !== "string" || !body.redirectUrl) throw new Error("Payment checkout did not return a redirect link. Please try again.");
      window.location.assign(body.redirectUrl);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not start checkout."); setBusy(false); }
  }
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // React form actions reset uncontrolled fields when their promise resolves,
    // including when checkout failed and the error was handled. Submit manually
    // so guests can correct an issue without re-entering their details.
    void submit(new FormData(event.currentTarget));
  }
  const amount = new Intl.NumberFormat("en-NG", { style: "currency", currency, maximumFractionDigits: 0 }).format(unitPriceMinor / 100);
  return <form className="stack private-booking-checkout" onSubmit={handleSubmit}>
    <h2>Complete your reservation</h2>
    <label className="field">Your full name<input name="name" defaultValue={recipientName} autoComplete="name" required /></label>
    <label className="field">Phone number<input name="phone" type="tel" autoComplete="tel" required /></label>
    <label className="field">Invited email address<input name="email" type="email" defaultValue={email} autoComplete="email" required /></label>
    <label className="field">Number of spaces<select value={quantity} onChange={(event) => setQuantity(Number(event.target.value))}>{Array.from({ length: maxQuantity }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}</select></label>
    <div className="stack"><h3>Guest details</h3>{Array.from({ length: quantity }, (_, i) => <div className="private-guest-fields" key={i}>
      <label className="field">Guest {i + 1} name<input name={`guest-${i}`} required /></label>
      {mode === "SHARED" && (props.recipientGender ? <span className="listing-meta">{props.recipientGender === "FEMALE" ? "Female" : "Male"} guest</span> : <label className="field">Gender<select name={`gender-${i}`} required defaultValue=""><option value="" disabled>Select</option><option value="FEMALE">Female</option><option value="MALE">Male</option></select></label>)}
    </div>)}</div>
    <p className="listing-meta">{amount} per {props.pricePerOccupant ? "occupant" : "apartment"} for the stay</p>
    {error && <p className="form-error" role="alert">{error}</p>}
    <p className="checkout-assurance">Please review the <Link href="/terms" target="_blank" rel="noopener noreferrer">booking terms</Link> and <Link href="/refund-policy" target="_blank" rel="noopener noreferrer">refund policy</Link> before paying.</p>
    <button className="btn" type="submit" disabled={busy}>{busy ? "Starting secure checkout…" : "Continue to payment"}</button>
  </form>;
}
