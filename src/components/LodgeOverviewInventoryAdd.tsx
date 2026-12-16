"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function LodgeOverviewInventoryAdd({ categoryId, unitId, mode }: { categoryId: string; unitId: string; mode: "PRIVATE" | "SHARED" }) {
  const [count, setCount] = useState("1");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const router = useRouter();

  async function addInventory() {
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/admin/lodge-apartment-inventory", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ categoryId, unitId, count: Number(count) }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Could not add inventory.");
      setMessage(`Added ${body.added} ${body.label}.`);
      router.refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not add inventory.");
    } finally { setBusy(false); }
  }

  return <div className="lodge-overview-inventory-action">
    <label className="sr-only" htmlFor={`add-inventory-${categoryId}`}>Number of {mode === "SHARED" ? "rooms" : "units"} to add</label>
    <input id={`add-inventory-${categoryId}`} type="number" min="1" max="50" value={count} onChange={(event) => setCount(event.target.value)} disabled={busy} />
    <button type="button" className="btn secondary" disabled={busy || !Number.isInteger(Number(count)) || Number(count) < 1 || Number(count) > 50} onClick={addInventory}>Add {mode === "SHARED" ? "rooms" : "units"}</button>
    {(message || error) && <small role={error ? "alert" : "status"} className={error ? "form-error" : "form-success"}>{error || message}</small>}
  </div>;
}
