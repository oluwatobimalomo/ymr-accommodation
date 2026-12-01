"use client";

import { FormEvent, useState } from "react";

export function PasswordResetRequestForm() {
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/auth/password-reset/request", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) });
      const result = await response.json() as { message?: string; error?: string };
      if (!response.ok) throw new Error(result.error ?? "We couldn’t process your request. Please try again.");
      setMessage(result.message ?? "If an active staff account uses that email, we’ll send a password reset link shortly.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "We couldn’t process your request. Please try again.");
    } finally { setBusy(false); }
  }

  return <>
    <p>Enter the email address associated with your staff account. If the account is active, we’ll email you a reset link.</p>
    <form className="login-form" onSubmit={submit}>
      <div className="field"><label htmlFor="reset-email">Email address</label><input id="reset-email" type="email" required maxLength={254} autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} /></div>
      {error && <div className="alert" role="alert">{error}</div>}
      {message && <div className="alert" role="status">{message}</div>}
      <button className="btn" type="submit" disabled={busy}>{busy ? "Sending…" : "Send reset link"}</button>
    </form>
    <a className="login-back-link" href="/staff/login">← Back to staff sign in</a>
  </>;
}
