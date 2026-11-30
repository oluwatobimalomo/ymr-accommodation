"use client";

import type { ReactNode } from "react";

export function ConfirmSubmitButton({ children, confirmation, className }: { children: ReactNode; confirmation: string; className?: string }) {
  return <button className={className} type="submit" onClick={(event) => { if (!window.confirm(confirmation)) event.preventDefault(); }}>{children}</button>;
}
