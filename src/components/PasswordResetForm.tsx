"use client";

import { FormEvent, useEffect, useState } from "react";

export function PasswordResetForm({ token }: { token: string }) {
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [complete, setComplete] = useState(false);
  useEffect(() => {
    if (token) window.history.replaceState(null, "", "/staff/reset-password");
  }, [token]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (password !== confirmPassword) { setError("The passwords do not match."); return; }
    setBusy(true);
    try {
      const response = await fetch("/api/auth/password-reset/confirm", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, password }) });
      const result = await response.json() as { message?: string; error?: string };
      if (!response.ok) throw new Error(result.error ?? "We couldn’t reset your password right now. Please try again.");
      setComplete(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "We couldn’t reset your password right now. Please try again.");
    } finally { setBusy(false); }
  }

  if (complete) return <>
    <div className="alert" role="status">Your password has been reset. You can now sign in.</div>
    <a className="btn" href="/staff/login?reset=1">Go to staff sign in</a>
  </>;

  return <>
    <p>Choose a new password with at least 12 characters. This reset link can only be used once.</p>
    <form className="login-form" onSubmit={submit}>
      <div className="field"><label htmlFor="new-password">New password</label><input id="new-password" type="password" required minLength={12} maxLength={200} autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} /></div>
      <div className="field"><label htmlFor="confirm-password">Confirm new password</label><input id="confirm-password" type="password" required minLength={12} maxLength={200} autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} /></div>
      {error && <div className="alert" role="alert">{error}</div>}
      <button className="btn" type="submit" disabled={busy || !token}>{busy ? "Saving…" : "Reset password"}</button>
    </form>
    {!token && <div className="alert" role="alert">This password reset link is invalid or has expired. Request a new one.</div>}
    <a className="login-back-link" href="/staff/forgot-password">Request another reset link</a>
  </>;
}
