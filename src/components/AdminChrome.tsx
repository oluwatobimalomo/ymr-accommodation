import Link from "next/link";
import type { Actor } from "@/lib/authz/authorize";
import { AdminNavigation } from "@/components/AdminNavigation";
import { SupportNotifications } from "@/components/SupportNotifications";
import { AdminActionFeedback } from "@/components/AdminActionFeedback";
import { getRoleDefinition } from "@/lib/authz/roles";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

export function AdminShell({ actor, children }: { actor: Actor; children: React.ReactNode }) {
  const roleLabel = actor.roleKeys.map((role) => getRoleDefinition(role)?.name ?? role.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase())).join(", ") || "Staff";
  const initials = actor.name.split(/\s+/).map((part) => part[0]).slice(0, 2).join("").toUpperCase();

  return (
    <div className="admin-shell">
      <aside className="admin-sidebar">
        <Link className="admin-brand" href="/admin" aria-label="YMR Accommodation admin home">
          <img src="/ymr-mark.png" alt="" />
          <span><strong>YMR Accommodation</strong><small>Administration</small></span>
        </Link>
        <AdminNavigation actor={actor} />
        <div className="admin-sidebar-foot">Young Ministers Retreat</div>
      </aside>
      <div className="admin-workspace">
        <header className="admin-topbar">
          <div className="admin-account">
            <SupportNotifications />
            <span className="admin-avatar" aria-hidden="true">{initials}</span>
            <span className="admin-account-copy"><strong>{actor.name}</strong><Badge className="admin-account-role" variant="secondary">{roleLabel}</Badge></span>
            <form method="post" action="/api/auth/logout"><Button className="admin-signout" variant="outline" size="sm" type="submit">Sign out</Button></form>
          </div>
        </header>
        <div className="admin-main">
          <AdminActionFeedback />
          {children}
        </div>
      </div>
    </div>
  );
}

/** Shows the ?error= query param set by handleAdminAction after a failed form submission. */
export function ErrorBanner({ error }: { error?: string }) {
  if (!error) return null;
  return <div className="alert" role="alert">{error}</div>;
}
