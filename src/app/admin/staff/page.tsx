import { notFound } from "next/navigation";
import { ErrorBanner } from "@/components/AdminChrome";
import { LodgeMultiSelect } from "@/components/LodgeMultiSelect";
import { requireActor } from "@/lib/auth/require";
import { getStaffDirectory } from "@/lib/admin/staff";

export const dynamic = "force-dynamic";
export const metadata = { title: "Staff access" };

export default async function AdminStaffPage({ searchParams }: { searchParams: Promise<{ error?: string; created?: string; q?: string; role?: string; status?: string; page?: string }> }) {
  const actor = await requireActor();
  const params = await searchParams;
  const requestedPage = Number.parseInt(params.page ?? "1", 10);
  let directory: Awaited<ReturnType<typeof getStaffDirectory>>;
  try { directory = await getStaffDirectory(actor, { q: params.q, role: params.role, status: params.status, page: Number.isFinite(requestedPage) ? requestedPage : 1 }); } catch { notFound(); }
  const staffQuery = new URLSearchParams();
  if (directory.filters.q) staffQuery.set("q", directory.filters.q);
  if (directory.filters.role) staffQuery.set("role", directory.filters.role);
  if (directory.filters.status) staffQuery.set("status", directory.filters.status);
  const staffPageHref = (page: number) => {
    const query = new URLSearchParams(staffQuery);
    query.set("page", String(page));
    return `/admin/staff?${query}`;
  };
  const firstStaff = directory.staffTotal ? (directory.staffPage - 1) * directory.staffPageSize + 1 : 0;
  const lastStaff = Math.min(directory.staffPage * directory.staffPageSize, directory.staffTotal);
  return <div className="admin-page stack staff-access-page">
    <header className="admin-page-heading staff-access-heading"><div><span className="eyebrow">Administration</span><h1>Staff access</h1><p>Review access requests and manage operational staff.</p></div></header>
    <div className="staff-page-status"><ErrorBanner error={params.error} /></div>
    <section className="staff-access-overview" aria-label="Staff access overview">
      <div><span className="staff-access-kicker">Access requests</span><strong>{directory.requests.length}</strong><small>Awaiting review</small></div>
      <div><span className="staff-access-kicker">Staff accounts</span><strong>{directory.staffTotal}</strong><small>Across your team</small></div>
      <p>Keep staff access current. Coordinators see assigned lodges; overseers can work across all lodges.</p>
    </section>
    <div className="staff-access-grid">
      <section className="card staff-access-create">
        <details className="staff-create-toggle" open={directory.staffTotal < 10}>
        <summary><span><span className="staff-access-kicker">Administrator setup</span><strong>Add a staff member</strong></span><span className="staff-create-toggle-label">Create account <span aria-hidden="true">⌄</span></span></summary>
        <div className="staff-create-content">
        <p className="listing-meta">Coordinators need lodge assignments. Overseers automatically see operations across all lodges. Neither role can access financial records.</p>
        <form method="post" action="/api/admin/staff" className="staff-create-form">
          <input type="hidden" name="intent" value="create" />
          <label className="field"><span>Full name</span><input name="name" required minLength={2} maxLength={120} /></label>
          <label className="field"><span>Email address</span><input name="email" type="email" required maxLength={254} autoComplete="off" /></label>
          <label className="field"><span>Initial password (12+ characters)</span><input name="password" type="password" required minLength={12} autoComplete="new-password" /></label>
          <label className="field"><span>Role</span><select name="roleKey" required defaultValue="accommodation_officer">{directory.roles.map((role) => <option value={role.key} key={role.key}>{role.name}</option>)}</select></label>
          <div className="staff-lodge-field"><span className="staff-field-label">Lodge assignments</span><LodgeMultiSelect lodges={directory.lodges} /><small>For a Lodge Coordinator. Overseers automatically cover every lodge.</small></div>
          <button className="btn" type="submit">Create staff account</button>
        </form>
        <div className="staff-self-register"><strong>Let staff request access themselves</strong><span>Share this registration link with staff. They set their own password and remain pending until approval.</span><a href="/staff">/staff ↗</a></div>
        </div>
        </details>
      </section>

      <div className="staff-access-directory-panel">
        <section className="card staff-directory-section" aria-labelledby="staff-pending-heading">
          <div className="staff-section-title"><div><span className="staff-access-kicker">Approval queue</span><h2 id="staff-pending-heading">Access requests</h2></div><span className="staff-count-badge">{directory.requests.length} pending</span></div>
          {directory.requests.length ? <div className="staff-request-list">{directory.requests.map((request) => <article className="staff-request-card" key={request.id}>
            <div className="staff-request-heading"><div className="staff-identity"><strong>{request.name}</strong><span>{request.email}</span><small>Requested {directory.roles.find((role) => role.key === request.requestedRole)?.name ?? request.requestedRole} · {request.createdAt.toLocaleDateString()}</small></div>
              <form method="post" action="/api/admin/staff" className="staff-reject-form"><input type="hidden" name="intent" value="reject" /><input type="hidden" name="requestId" value={request.id} /><button className="btn secondary" type="submit">Decline request</button></form>
            </div>
            <form method="post" action="/api/admin/staff" className="staff-approval-form">
              <input type="hidden" name="intent" value="approve" /><input type="hidden" name="requestId" value={request.id} />
              <label className="field"><span>Approve as</span><select name="roleKey" defaultValue={request.requestedRole}>{directory.roles.filter((role) => role.key === "accommodation_officer" || role.key === "accommodation_overseer").map((role) => <option value={role.key} key={role.key}>{role.name}</option>)}</select></label>
              <div className="staff-lodge-field"><span className="staff-field-label">Assign lodges (Coordinators only)</span><LodgeMultiSelect lodges={directory.lodges} /><small>Leave unselected for an Overseer; they automatically cover all lodges.</small></div>
              <div className="staff-approval-actions"><button className="btn" type="submit">Approve access</button></div>
            </form>
          </article>)}</div> : <p className="staff-empty-state">No access requests are waiting for review.</p>}
        </section>
        <section className="card staff-directory-section" aria-labelledby="staff-accounts-heading">
          <div className="staff-section-title"><div><span className="staff-access-kicker">Current team</span><h2 id="staff-accounts-heading">Staff accounts</h2></div><span className="staff-count-badge">{directory.staffTotal} accounts</span></div>
          <div className="staff-directory-toolbar">
            <form method="get" className="staff-directory-filters" role="search" aria-label="Search staff accounts">
              <label className="field"><span>Find a staff member</span><input type="search" name="q" defaultValue={directory.filters.q} placeholder="Search name or email" /></label>
              <label className="field"><span>Role</span><select name="role" defaultValue={directory.filters.role}><option value="">All roles</option>{directory.roles.map((role) => <option value={role.key} key={role.key}>{role.name}</option>)}<option value="super_admin">Super Admin</option></select></label>
              <label className="field"><span>Account status</span><select name="status" defaultValue={directory.filters.status}><option value="">All statuses</option><option value="ACTIVE">Active</option><option value="DISABLED">Disabled</option></select></label>
              <button className="btn secondary" type="submit">Find staff</button>
              {(directory.filters.q || directory.filters.role || directory.filters.status) && <a className="text-button" href="/admin/staff">Clear</a>}
            </form>
            <span className="staff-directory-result-count">Showing {firstStaff}–{lastStaff} of {directory.staffTotal}</span>
          </div>
          {directory.staff.length ? <div className="staff-directory">{directory.staff.map((member) => {
            const roleName = member.roleKey === "super_admin" ? "Super Admin" : directory.roles.find((role) => role.key === member.roleKey)?.name ?? member.roleKey ?? "No role assigned";
            const lodgeNames = member.lodgeIds.map((id) => directory.lodges.find((lodge) => lodge.id === id)?.name).filter(Boolean);
            return <article className="staff-directory-row" key={member.id}>
            <div className="staff-identity"><span className="staff-avatar" aria-hidden="true">{member.name.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase()}</span><div><strong>{member.name}</strong><span>{member.email}</span></div></div>
            <div className="staff-account-meta"><span className={`staff-role-badge${member.roleKey === "super_admin" ? " is-admin" : ""}`}>{roleName}</span><span className={`staff-status-badge${member.status === "ACTIVE" ? " is-active" : " is-disabled"}`}>{member.status === "ACTIVE" ? "Active" : "Disabled"}</span><small>{member.roleKey === "accommodation_officer" ? lodgeNames.length ? lodgeNames.join(" · ") : "No lodge assignments" : member.roleKey === "accommodation_overseer" ? "Access across all lodges" : member.roleKey === "super_admin" ? "Managed separately" : ""}</small></div>
            {member.roleKey === "super_admin" ? <form method="post" action="/api/admin/staff" className="staff-admin-account-status"><input type="hidden" name="intent" value="account-status" /><input type="hidden" name="userId" value={member.id} /><label className="field"><span>Super Admin account status</span><select name="status" defaultValue={member.status}><option value="ACTIVE">Active</option><option value="DISABLED">Disabled</option></select></label><button className="btn secondary" type="submit">Save account status</button></form> : <details className="staff-edit-details"><summary><span>Edit access</span><span className="staff-edit-chevron" aria-hidden="true">⌄</span></summary><form method="post" action="/api/admin/staff" className="staff-update-form">
              <input type="hidden" name="intent" value="update" /><input type="hidden" name="userId" value={member.id} />
              <label className="field"><span>Name</span><input name="name" required minLength={2} maxLength={120} defaultValue={member.name} /></label>
              <label className="field"><span>Role</span><select name="roleKey" required defaultValue={member.roleKey ?? "support_agent"}>{directory.roles.map((role) => <option value={role.key} key={role.key}>{role.name}</option>)}</select></label>
              <label className="field"><span>Account status</span><select name="status" defaultValue={member.status}><option value="ACTIVE">Active</option><option value="DISABLED">Disabled</option></select></label>
              <div className="staff-lodge-field"><span className="staff-field-label">Assigned lodges</span><LodgeMultiSelect lodges={directory.lodges} selected={member.lodgeIds} /><small>Only applies to Lodge Coordinators.</small></div>
              <button className="btn secondary" type="submit">Save access</button>
            </form></details>}
          </article>;
          })}</div> : <p className="staff-empty-state">No staff accounts match these filters.</p>}
          {directory.staffTotal > directory.staffPageSize && <nav className="table-pagination staff-directory-pagination" aria-label="Staff directory pages"><span>Page {directory.staffPage} of {directory.staffPageCount}</span><div>{directory.staffPage > 1 && <a className="btn secondary" href={staffPageHref(directory.staffPage - 1)}>Previous</a>}{directory.staffPage < directory.staffPageCount && <a className="btn secondary" href={staffPageHref(directory.staffPage + 1)}>Next</a>}</div></nav>}
        </section>
      </div>
    </div>
  </div>;
}
