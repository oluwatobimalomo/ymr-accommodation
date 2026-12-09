import { notFound } from "next/navigation";
import { getPrivateBookingInvite } from "@/lib/booking/private-invites";
import { PrivateBookingCheckout } from "@/components/PrivateBookingCheckout";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export const metadata = { title: "Private accommodation booking", robots: { index: false, follow: false } };

export default async function PrivateBookingPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const invite = await getPrivateBookingInvite(token);
  if (!invite) notFound();
  const { category, lodge } = invite;
  return <main className="container stack private-booking-page">
    <header className="card stack"><span className="eyebrow">Private booking invitation</span><h1>Hello, {invite.recipientName}</h1>
      <p>You have been invited to book reserved accommodation at {lodge.name}.</p>
      <div><strong>{category.name}</strong><p>{invite.remaining} reserved {invite.remaining === 1 ? "space is" : "spaces are"} available for you.{invite.recipientGender ? ` Reserved for ${invite.recipientGender.toLowerCase()} guests.` : ""}</p>
      <p>{new Intl.NumberFormat("en-NG", { style: "currency", currency: invite.currency, maximumFractionDigits: 0 }).format(category.defaultPriceMinor / 100)} per {category.pricingModel === "PER_PERSON" ? "occupant" : "apartment"}</p></div>
      <p className="listing-meta">This invitation expires {invite.expiresAt.toLocaleString("en-NG")} and can only be used with {invite.recipientEmail}.</p>
    </header>
    <section className="card"><PrivateBookingCheckout token={token} categoryId={category.id} email={invite.recipientEmail} recipientName={invite.recipientName} mode={category.mode} recipientGender={invite.recipientGender} pricePerOccupant={category.pricingModel === "PER_PERSON"} maxQuantity={Math.min(12, invite.remaining)} unitPriceMinor={category.defaultPriceMinor} currency={invite.currency} /></section>
  </main>;
}
