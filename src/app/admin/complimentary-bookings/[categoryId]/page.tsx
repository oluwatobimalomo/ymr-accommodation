import Link from "next/link";
import { notFound } from "next/navigation";
import { BookingForm } from "@/components/BookingForm";
import { requireActor } from "@/lib/auth/require";
import { getCategoryForBooking } from "@/lib/booking/queries";
import { isComplimentaryCategoryOpen } from "@/lib/admin/complimentary-bookings";
import { formatNaira } from "@/lib/format-currency";
import { ErrorBanner } from "@/components/AdminChrome";

export const dynamic = "force-dynamic";

export default async function ComplimentaryCategoryPage({ params, searchParams }: { params: Promise<{ categoryId: string }>; searchParams: Promise<{ error?: string }> }) {
  const actor = await requireActor();
  if (!actor.roleKeys.includes("super_admin")) notFound();
  const [{ categoryId }, { error }] = await Promise.all([params, searchParams]);
  const [data, isOpen] = await Promise.all([getCategoryForBooking(categoryId, { includePrivateLodge: true }), isComplimentaryCategoryOpen(categoryId)]);
  if (!data || !isOpen) notFound();
  const { category, lodge, rooms } = data;
  return <div className="admin-page stack">
    <p><Link className="text-button" href="/admin/complimentary-bookings">&larr; Complimentary bookings</Link></p>
    <header className="admin-page-heading"><div><span className="eyebrow">{lodge.name} · Complimentary reservation</span><h1>{category.name}</h1><p>Regular value: {formatNaira(category.defaultPriceMinor)} {category.pricingModel === "PER_PERSON" ? "per guest" : "per apartment"}. No payment will be collected.</p></div></header>
    {error && <ErrorBanner error={error} />}
    <BookingForm categoryId={category.id} mode={category.mode} pricingModel={category.pricingModel} priceMinor={category.defaultPriceMinor} customerSelectsBedspace={category.customerSelectsBedspace} customerSelectsRoom={category.customerSelectsRoom} allowEntireRoomBooking={category.allowEntireRoomBooking} rooms={rooms.map((room) => ({ id: room.id, name: room.name, genderRestriction: room.genderRestriction, bedspaces: room.bedspaces.map((bedspace) => ({ id: bedspace.id, letter: bedspace.letter, status: bedspace.status })) }))} action="/api/admin/complimentary-bookings" complimentary />
  </div>;
}
