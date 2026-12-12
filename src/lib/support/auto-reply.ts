export type SupportAutoReplyTopic = "refund" | "availability" | "price" | "shared" | "complimentary" | "payment" | "general";

export function getSupportAutoReplyTopic(message: string): SupportAutoReplyTopic {
  const text = message.toLowerCase();
  if (/\b(refund|refunded|refunds|money back|cancel(?:lation|led|ing)?)\b/.test(text)) return "refund";
  if (/\b(general accommodation|free accommodation|free accomodation|free)\b/.test(text)) return "complimentary";
  if (/\b(complimentary|without payment|no payment|pay nothing)\b/.test(text)) return "complimentary";
  if (/\b(shared|share (a )?(room|space|bed)|roommate|bedspace)\b/.test(text)) return "shared";
  if (/\b(cheaper|cheap|lower price|lower cost|price|pricing|cost|afford)\b/.test(text)) return "price";
  if (/\b(payment|pay|checkout|transaction)\b/.test(text)) return "payment";
  if (/\b(accommodation|hostel|room|space|fully booked|sold out|available|availability|where to stay|lodge)\b/.test(text)) return "availability";
  return "general";
}

export function getSupportAutoReply(topic: string | undefined) {
  switch (topic) {
    case "refund":
      return "Please review our refund policy for information about eligibility, deadlines, and refund amounts.";
    case "availability":
      return "You can see current accommodation listings and availability on the Accommodation page. Availability can change as bookings are completed, so please check the listing again if a space is currently unavailable. This request is still with our team if you need help finding an option.";
    case "price":
      return "The current prices are shown on each accommodation listing. Please review the available options on the Accommodation page; we can’t promise a lower rate or an unlisted discount. Our team will follow up if you need help choosing.";
    case "shared":
      return "For a shared apartment, choose an available bedspace on its listing. Each guest needs an available space, and availability can change while booking. Our team will follow up if you need help with a shared booking.";
    case "complimentary":
      return "For information about Free Accommodation, please contact: Matthew on +2347046030991 (WhatsApp only).";
    case "payment":
      return "To make a booking, choose an available accommodation, add it to your bag, and continue to the secure checkout. If you were charged but did not receive confirmation, please don’t pay again; our team will review your request and follow up.";
    default:
      return "We’ve received your message. You can also browse the Frequently Asked Questions for quick guidance. Our team will review your request and follow up if it needs personal assistance.";
  }
}
