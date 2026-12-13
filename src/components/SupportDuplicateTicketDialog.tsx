"use client";

import { useEffect, useRef } from "react";

export function SupportDuplicateTicketDialog({ open }: { open: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
  }, [open]);

  function dismiss() {
    dialog.current?.close();
    window.history.replaceState({}, "", "/support");
  }

  return <dialog ref={dialog} className="support-duplicate-dialog" aria-labelledby="support-duplicate-title" onCancel={(event) => { event.preventDefault(); dismiss(); }}>
    <div className="support-duplicate-dialog-content">
      <span className="support-duplicate-emoji" aria-hidden="true">😅</span>
      <h2 id="support-duplicate-title">Oops, we’ve got you!</h2>
      <p>Oops! Looks like you have an open ticket already. Our team will be in touch with you shortly</p>
      <button className="btn" type="button" onClick={dismiss}>Okay, I’ll wait 😄</button>
    </div>
  </dialog>;
}
