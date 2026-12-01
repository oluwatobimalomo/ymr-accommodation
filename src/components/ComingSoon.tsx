import Image from "next/image";
import Link from "next/link";

export function ComingSoon() {
  return <section className="coming-soon-card" aria-labelledby="coming-soon-title">
    <Image src="/ymr-mark.png" alt="YMR Accommodation" width={76} height={92} priority />
    <span className="eyebrow">YMR Accommodation · 2026</span>
    <h1 id="coming-soon-title">Coming Soon</h1>
    <p>We’re getting accommodation bookings ready. Please check back soon.</p>
    <div className="coming-soon-actions">
      <Link className="btn secondary" href="/check-booking">Check an existing booking</Link>
      <Link className="text-link" href="/support">Contact support</Link>
    </div>
  </section>;
}
