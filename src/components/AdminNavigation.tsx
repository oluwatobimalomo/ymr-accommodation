"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Building2, CalendarDays, ChartNoAxesCombined, ClipboardCheck, CreditCard, Headset, LayoutDashboard, NotebookTabs, ShieldCheck, UsersRound, UserRoundCog } from "lucide-react";
import type { Actor } from "@/lib/authz/authorize";
import { Button } from "@/components/ui/button";

type NavigationLink = {
  href: string;
  label: string;
  icon: "dashboard" | "lodges" | "events" | "payments" | "bookings" | "operations" | "reports" | "checkin" | "support" | "staff" | "audit";
};

type NavigationGroup = { label: string; links: NavigationLink[] };

const navigationGroups: NavigationGroup[] = [
  { label: "Overview", links: [
    { href: "/admin", label: "Dashboard", icon: "dashboard" },
  ] },
  { label: "Inventory & events", links: [
    { href: "/admin/lodges", label: "Lodges", icon: "lodges" },
    { href: "/admin/events", label: "Events", icon: "events" },
  ] },
  { label: "Reservations & guests", links: [
    { href: "/admin/bookings", label: "Bookings", icon: "bookings" },
    { href: "/admin/complimentary-bookings", label: "Compl. Bookings", icon: "bookings" },
    { href: "/admin/operations", label: "Guest Operations", icon: "operations" },
    { href: "/admin/support", label: "Support", icon: "support" },
  ] },
  { label: "Reports & finance", links: [
    { href: "/admin/reports", label: "Reports", icon: "reports" },
    { href: "/admin/occupancy-reports", label: "Occupancy Reports", icon: "reports" },
    { href: "/admin/check-in-reports", label: "Check-in Reports", icon: "checkin" },
    { href: "/admin/payment-reports", label: "Payment Reports", icon: "payments" },
    { href: "/admin/reconciliation", label: "Paystack Recon.", icon: "payments" },
    { href: "/admin/coupons", label: "Discount codes", icon: "payments" },
  ] },
  { label: "Administration", links: [
    { href: "/admin/staff", label: "Staff Access", icon: "staff" },
    { href: "/admin/audit", label: "Audit Log", icon: "audit" },
  ] },
];

const links = navigationGroups.flatMap((group) => group.links);

function Icon({ name }: { name: (typeof links)[number]["icon"] }) {
  const icons = { dashboard: LayoutDashboard, lodges: Building2, events: CalendarDays, payments: CreditCard, bookings: NotebookTabs, operations: UsersRound, reports: ChartNoAxesCombined, checkin: ClipboardCheck, support: Headset, staff: UserRoundCog, audit: ShieldCheck };
  const IconComponent = icons[name];
  return <IconComponent aria-hidden="true" />;
}

export function AdminNavigation({ actor }: { actor: Actor }) {
  const pathname = usePathname();
  const [isOpen, setIsOpen] = useState(false);
  useEffect(() => setIsOpen(false), [pathname]);
  const canSeeLink = (link: (typeof links)[number]) => link.href === "/admin"
    ? actor.globalPermissions.has("payment.read") || actor.scopedPermissions.has("payment.read")
    : link.href === "/admin/reports"
    ? actor.globalPermissions.has("reports.read") || actor.scopedPermissions.has("reports.read")
    : link.href === "/admin/staff" ? actor.globalPermissions.has("users.manage")
    : link.href === "/admin/events" ? actor.globalPermissions.has("events.manage")
    : link.href === "/admin/coupons" ? actor.globalPermissions.has("coupon.manage")
    : link.href === "/admin/audit" ? actor.globalPermissions.has("audit.read")
    : link.href === "/admin/occupancy-reports" || link.href === "/admin/check-in-reports" ? actor.globalPermissions.has("booking.read") || (actor.scopedPermissions.has("booking.read") && actor.lodgeIds.size > 0)
    : link.href === "/admin/reconciliation" || link.href === "/admin/payment-reports" ? actor.globalPermissions.has("payment.reconcile")
    : link.href === "/admin/lodges" ? actor.globalPermissions.has("inventory.write")
    : link.href === "/admin/operations" || link.href === "/admin/bookings" || link.href === "/admin/support"
      ? actor.globalPermissions.has(link.href === "/admin/support" ? "support.read" : "booking.read") || actor.scopedPermissions.has(link.href === "/admin/support" ? "support.read" : "booking.read")
      : link.href === "/admin/complimentary-bookings" ? actor.roleKeys.includes("super_admin")
      : true;
  return (
    <>
      <Button className="admin-nav-toggle" variant="outline" type="button" aria-expanded={isOpen} aria-controls="admin-navigation" onClick={() => setIsOpen((open) => !open)}>
        <span aria-hidden="true">{isOpen ? "×" : "☰"}</span><span>{isOpen ? "Close menu" : "Menu"}</span>
      </Button>
      <nav className={`admin-nav${isOpen ? " is-open" : ""}`} id="admin-navigation" aria-label="Admin navigation">
        {navigationGroups.map((group) => {
          const visibleLinks = group.links.filter(canSeeLink);
          if (!visibleLinks.length) return null;
          const isNonFinanceRole = actor.roleKeys.includes("accommodation_officer") || actor.roleKeys.includes("accommodation_overseer");
          const groupLabel = group.label === "Reports & finance" && isNonFinanceRole ? "Reports" : group.label;
          return <div className="admin-nav-group" role="group" aria-label={groupLabel} key={group.label}>
            <span className="admin-nav-group-label">{groupLabel}</span>
            {visibleLinks.map(({ href, label, icon }) => {
              const active = href === "/admin" ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
              return <Link key={href} href={href} aria-current={active ? "page" : undefined}><Icon name={icon} /><span>{label}</span></Link>;
            })}
          </div>;
        })}
      </nav>
    </>
  );
}
