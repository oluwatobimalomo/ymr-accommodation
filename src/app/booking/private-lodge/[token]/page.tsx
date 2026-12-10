import { notFound } from "next/navigation";
import { PrivateLodgeBookingAccess } from "@/components/PrivateLodgeBookingAccess";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = { title: "Private lodge invitation", robots: { index: false, follow: false } };

export default async function PrivateLodgeBookingPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!token || token.length > 100) notFound();
  return <PrivateLodgeBookingAccess token={token} />;
}
