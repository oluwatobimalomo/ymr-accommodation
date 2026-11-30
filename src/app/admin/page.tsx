import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentActor } from "@/lib/auth/session";
import { getDashboardStats } from "@/lib/dashboard";
import { formatNaira } from "@/lib/format-currency";
import { periodChange } from "@/lib/period-comparison";
import { RevenueDataTable } from "@/components/RevenueDataTable";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { ArrowRight, BedDouble, Building2, Check, ChevronRight, CircleDollarSign, ClipboardList, Clock3, Download, House, Tags } from "lucide-react";

export const dynamic = "force-dynamic";
export const metadata = { title: "Dashboard" };

export default async function AdminHome({ searchParams }: { searchParams: Promise<{ range?: string; from?: string; to?: string }> }) {
  const actor = await getCurrentActor();
  if (!actor) redirect("/admin/login");
  if (!actor.globalPermissions.has("payment.read") && !actor.scopedPermissions.has("payment.read")) redirect("/admin/operations");
  const params = await searchParams;
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const range = params.range ?? "30";
  const from = params.from ?? (range === "all" ? undefined : range === "custom" ? undefined : new Date(now.getTime() - (Number(range) || 30) * 86400000).toISOString().slice(0, 10));
  const to = params.to ?? (range === "all" ? undefined : today);
  const canExportReports = actor.globalPermissions.has("reports.export") || actor.scopedPermissions.has("reports.export");
  const reportExportQuery = new URLSearchParams(Object.entries({ from, to }).filter((entry): entry is [string, string] => Boolean(entry[1]))).toString();
  const canReadOperations = actor.globalPermissions.has("booking.read") || actor.scopedPermissions.has("booking.read");
  const formatPeriodDate = (value: string) => new Date(`${value}T00:00:00.000Z`).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const chartPeak = 150_000 * 100;
  let chartMax = chartPeak;

  let stats: Awaited<ReturnType<typeof getDashboardStats>> | null = null;
  let dbError: string | null = null;
  try {
    stats = await getDashboardStats({ from, to });
    if (stats.daily.length) {
      const max = Math.max(...stats.daily.map((point) => point.amount));
      // Amounts are stored in minor units. Round the axis up to a readable ₦150k block.
      chartMax = Math.max(chartPeak, Math.ceil(max / chartPeak) * chartPeak);
    }
  } catch {
    dbError = "Couldn't load dashboard data. If you just deployed or updated the app, make sure you've run `npm run db:migrate` against this database.";
  }

  return (
    <div className="admin-page stack dashboard-page">
      <div className="admin-page-heading">
        <div><span className="eyebrow">Overview</span><h1>Dashboard</h1><p>Accommodation performance and live inventory.</p></div>
        <div className="dashboard-heading-actions"><form method="get" className="dashboard-date-filter"><label><span>Period</span><select name="range" defaultValue={range}><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="all">All time</option><option value="custom">Custom period</option></select></label>{range === "custom" && <><label><span>From</span><input type="date" name="from" defaultValue={params.from} /></label><label><span>To</span><input type="date" name="to" defaultValue={params.to} /></label></>}<Button variant="outline" type="submit">Apply</Button></form>{canExportReports && <Button render={<Link href={`/api/admin/reports/bookings.csv${reportExportQuery ? `?${reportExportQuery}` : ""}`} />} className="dashboard-export-button"><Download aria-hidden="true" />Download CSV</Button>}<Button render={<Link href="/admin/lodges" />} className="dashboard-manage-button"><Building2 aria-hidden="true" />Manage lodges<ChevronRight aria-hidden="true" data-icon="inline-end" /></Button></div>
      </div>
      {dbError && <div className="alert" role="alert">{dbError}</div>}
      {!stats ? null : stats.lodges.total === 0 ? (
        <Card className="dashboard-empty-card">
          <CardHeader className="dashboard-empty-heading">
            <span className="eyebrow">Workspace setup</span>
            <CardTitle>Let&rsquo;s get your accommodation ready</CardTitle>
            <CardDescription>Your dashboard will fill in as you add the lodges and apartments guests can book.</CardDescription>
          </CardHeader>
          <CardContent className="dashboard-empty-content">
            <Empty className="dashboard-empty">
              <EmptyHeader>
                <EmptyMedia variant="icon"><Building2 aria-hidden="true" /></EmptyMedia>
                <EmptyTitle>No lodges have been added yet</EmptyTitle>
                <EmptyDescription>Start with a lodge. You can add its apartments, availability and rates next.</EmptyDescription>
              </EmptyHeader>
              <Button render={<Link href="/admin/lodges" />}>Add your first lodge<ChevronRight data-icon="inline-end" /></Button>
            </Empty>
            <ol className="dashboard-setup-steps" aria-label="Setup steps">
              <li><span><Check aria-hidden="true" /></span><div><strong>Create a lodge</strong><small>Add its name, location and photos</small></div><House aria-hidden="true" /></li>
              <li><span>2</span><div><strong>Add apartments</strong><small>Set room types and capacity</small></div><Building2 aria-hidden="true" /></li>
              <li><span>3</span><div><strong>Set dates and rates</strong><small>Choose when guests can book</small></div><Tags aria-hidden="true" /></li>
            </ol>
          </CardContent>
          <CardFooter className="dashboard-empty-footer">No sample figures are shown. Live activity appears here when real bookings come in.</CardFooter>
        </Card>
      ) : (
        <>
          <section className="dashboard-kpis" aria-label="Key metrics">
            <article><div className="dashboard-kpi-label"><span className="dashboard-kpi-icon"><CircleDollarSign aria-hidden="true" /></span><span>Paid revenue</span></div><strong>{formatNaira(stats.bookings.paidAmountMinor)}</strong><small>{stats.bookings.paid} paid bookings</small>{stats.comparison && <small className={`period-change period-change-${periodChange(stats.bookings.paidAmountMinor, stats.comparison.bookings.paidAmountMinor).direction}`}>{periodChange(stats.bookings.paidAmountMinor, stats.comparison.bookings.paidAmountMinor).label}</small>}</article>
            <article><div className="dashboard-kpi-label"><span className="dashboard-kpi-icon"><ClipboardList aria-hidden="true" /></span><span>Bookings</span></div><strong>{stats.bookings.total.toLocaleString()}</strong><small>In selected period</small>{stats.comparison && <small className={`period-change period-change-${periodChange(stats.bookings.total, stats.comparison.bookings.total).direction}`}>{periodChange(stats.bookings.total, stats.comparison.bookings.total).label}</small>}</article>
            <article><div className="dashboard-kpi-label"><span className="dashboard-kpi-icon"><Clock3 aria-hidden="true" /></span><span>Awaiting payment</span></div><strong>{stats.bookings.pending.toLocaleString()}</strong><small>Payment pending</small>{stats.comparison && <small className={`period-change period-change-${periodChange(stats.bookings.pending, stats.comparison.bookings.pending).direction}`}>{periodChange(stats.bookings.pending, stats.comparison.bookings.pending).label}</small>}</article>
            <article><div className="dashboard-kpi-label"><span className="dashboard-kpi-icon"><BedDouble aria-hidden="true" /></span><span>Available bedspaces</span></div><strong>{stats.bedspaces.availableNow.toLocaleString()}</strong><small>Live availability</small></article>
          </section>
          {stats.comparison && <p className="period-comparison-context">Selected period {from && to ? `${formatPeriodDate(from)}–${formatPeriodDate(to)}` : ""}; compared with {formatPeriodDate(stats.comparison.range.from)}–{formatPeriodDate(stats.comparison.range.to)}.</p>}
          <section className="dashboard-analysis-grid"><article className="card dashboard-chart-card"><div className="admin-section-heading"><div><span className="eyebrow">Paid bookings</span><h2>Revenue trend</h2></div><Link href="/admin/reports">Full reports <ArrowRight aria-hidden="true" /></Link></div>{stats.daily.length > 2 ? <><div className="dashboard-chart" role="img" aria-label={`Daily paid booking revenue. ${stats.daily.length} days are available in the data table below.`}><div className="dashboard-y-axis">{[3,2,1,0].map((step) => <span key={step}>{formatNaira(chartMax * step / 3)}</span>)}</div><div className="dashboard-plot"><div className="dashboard-grid-lines" aria-hidden="true"><i/><i/><i/><i/></div><div className="dashboard-bars">{stats.daily.map((point) => <div key={point.date} title={`${point.date}: ${formatNaira(point.amount)}`}><i style={{height:`${Math.max(2, point.amount / chartMax * 100)}%`}}/><small>{new Date(`${point.date}T12:00:00Z`).toLocaleDateString("en-NG", { day: "numeric", month: "short", timeZone: "UTC" })}</small></div>)}</div></div></div><RevenueDataTable rows={stats.daily.map((point) => ({ date: point.date, amountMinor: point.amount }))}/></> : stats.daily.length > 0 ? <div className="dashboard-sparse-revenue"><strong>{formatNaira(stats.bookings.paidAmountMinor)}</strong><span>{stats.daily.length === 1 ? "1 day with paid revenue" : `${stats.daily.length} days with paid revenue`}</span><div>{stats.daily.map((point) => <article key={point.date}><span>{new Date(`${point.date}T12:00:00Z`).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}</span><b>{formatNaira(point.amount)}</b></article>)}</div></div> : <p className="empty-state">No bookings for this period.</p>}</article>
            <article className="card dashboard-status-card"><div className="admin-section-heading"><div><span className="eyebrow">Payment mix</span><h2>Booking status</h2></div></div><div className="dashboard-status-list">{[{label:"Paid",count:stats.bookings.paid,color:"#237246"},{label:"Pending",count:stats.bookings.pending,color:"#8a5b0b"},{label:"Failed",count:stats.bookings.failed,color:"#99463e"}].map((item) => <div className="dashboard-status-row" key={item.label}><span className="dashboard-status-dot" style={{background:item.color}}/><span>{item.label}</span><strong>{item.count.toLocaleString()}</strong><small>{stats!.bookings.total ? Math.round(item.count / stats!.bookings.total * 100) : 0}%</small></div>)}</div><p className="dashboard-inventory-note">{stats.lodges.active} active lodges · {stats.units.total} apartments · {stats.bedspaces.total} bedspaces</p>{canReadOperations && stats.bookings.unallocated > 0 && <div className="dashboard-action-note"><div><strong>{stats.bookings.unallocated} paid {stats.bookings.unallocated === 1 ? "booking needs" : "bookings need"} allocation</strong><span>Assign a room before guests arrive.</span></div><Link href="/admin/operations?status=UNALLOCATED">Review guests <ArrowRight aria-hidden="true" /></Link></div>}</article>
          </section>
          <section className="card dashboard-recent-card"><div className="admin-section-heading"><div><span className="eyebrow">Guest activity</span><h2>Recent bookings</h2></div><Link href="/admin/bookings">View all bookings <ArrowRight aria-hidden="true" /></Link></div><div className="dashboard-recent-scroll"><table className="data-table dashboard-recent-table"><thead><tr><th scope="col">Guest name</th><th scope="col">Lodge / room category</th><th scope="col">Status</th><th scope="col">Amount</th><th scope="col">Check-in date</th></tr></thead><tbody>{stats.recentBookings.map((booking) => <tr key={booking.id}><td data-label="Guest name"><Link href={`/admin/bookings/${booking.id}`}>{booking.guestName}</Link><small>{booking.reference}</small></td><td data-label="Lodge / room category">{booking.lodgeName}<small>{booking.categoryName}</small></td><td data-label="Status"><span className={`status-pill status-${booking.paymentStatus.toLowerCase()}`}>{actor.roleKeys.includes("super_admin") && booking.isComplimentary ? "Complimentary" : booking.paymentStatus === "PAID" ? "Paid" : booking.paymentStatus === "PENDING" ? "Pending" : booking.paymentStatus === "FAILED" ? "Failed" : booking.paymentStatus.replaceAll("_", " ")}</span></td><td className="table-cell-nowrap" data-label="Amount">{formatNaira(booking.amountMinor)}</td><td className="table-cell-nowrap" data-label="Check-in date">{booking.checkInDate ? new Date(`${booking.checkInDate}T00:00:00`).toLocaleDateString("en-NG") : "—"}</td></tr>)}</tbody></table>{stats.recentBookings.length === 0 && <p className="empty-state">No bookings in this period.</p>}</div></section>
        </>
      )}
    </div>
  );
}
