import Link from "next/link";

export const metadata = {
  title: "Refund Policy",
  description: "YMR 2026 accommodation refund schedule, processing information, and how to request a refund.",
};

const whatsappContacts = [
  { label: "+234 810 162 9127", href: "https://wa.me/2348101629127" },
  { label: "+234 703 976 1261", href: "https://wa.me/2347039761261" },
];

export default function RefundPolicyPage() {
  return (
    <article className="legal-page stack">
      <header className="legal-hero">
        <span className="eyebrow">YMR Accommodation · Guest information</span>
        <h1>Refund Policy</h1>
        <p>Young Ministers Retreat (YMR) 2026 · 21st–30th December 2026 (during the retreat)</p>
        <p>We understand that plans can change. This policy explains how refunds for YMR 2026 accommodation payments are handled.</p>
      </header>

      <div className="legal-sections refund-policy-sections">
        <section className="legal-section card">
          <span className="legal-number">01</span><div><h2>Refund schedule</h2>
            <div className="refund-schedule" role="table" aria-label="Refund schedule">
              <div className="refund-schedule-row refund-schedule-heading" role="row"><strong role="columnheader">When the refund is requested</strong><strong role="columnheader">Refund</strong></div>
              <div className="refund-schedule-row" role="row"><span role="cell">On or before 20th December 2026</span><strong role="cell">Full refund</strong></div>
              <div className="refund-schedule-row" role="row"><span role="cell">21st–30th December 2026 (during the retreat)</span><strong role="cell">50% or less, depending on when refund request is made</strong></div>
              <div className="refund-schedule-row" role="row"><span role="cell">From 31st December 2026 (post YMR)</span><strong role="cell">No refund</strong></div>
            </div>
          </div>
        </section>

        <section className="legal-section card">
          <span className="legal-number">02</span><div><h2>Shared accommodation</h2>
            <p>No refund is available for shared spaces, including shared rooms and dormitories.</p>
          </div>
        </section>

        <section className="legal-section card">
          <span className="legal-number">03</span><div><h2>Processing time and bank delays</h2>
            <p>Approved refunds are initiated by the YMR Accommodation Team immediately. They typically reach the recipient within 2–3 hours. The issuing bank (the bank from which the payment was made) may affect when the money appears in the account. If the refund has not appeared after a reasonable time, contact your bank. You may also contact us to confirm that the refund has been sent.</p>
          </div>
        </section>

        <section className="legal-section card">
          <span className="legal-number">03</span><div><h2>How to request a refund</h2>
            <p>Submit a request through our <Link href="/support">guest support page</Link>, or message the YMR Accommodation Team on WhatsApp. Please have your name and proof of payment ready. These WhatsApp numbers do not accept calls.</p>
            <ul className="refund-whatsapp-list">{whatsappContacts.map((contact) => <li key={contact.href}><a href={contact.href} target="_blank" rel="noopener noreferrer">WhatsApp {contact.label}</a><span>WhatsApp messages only · no calls</span></li>)}</ul>
          </div>
        </section>
      </div>

      <aside className="legal-note"><strong>Need help with a booking?</strong><span>Include your booking reference when contacting support so we can assist you faster.</span><Link href="/support">Contact Support</Link></aside>
    </article>
  );
}
