const CATEGORY_LABELS: Record<string, string> = {
  PAYMENT: "Payment",
  BOOKING: "Booking",
  ACCOMMODATION: "Accommodation",
  ALLOCATION: "Allocation",
  CHECK_IN: "Check-in",
  KEY: "Key",
  REFUND: "Refund",
  GENERAL: "General",
};

export function normalizeWhatsappNumber(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.startsWith("0") && digits.length === 11) return `234${digits.slice(1)}`;
  if (digits.startsWith("234") && digits.length === 14) return digits;
  return digits;
}

function submittedAgo(createdAt: string | Date, now = Date.now()): string {
  const timestamp = new Date(createdAt).getTime();
  if (!Number.isFinite(timestamp)) return "recently";
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (seconds < 45) return "just now";
  const units: [number, Intl.RelativeTimeFormatUnit][] = [
    [60, "second"],
    [60, "minute"],
    [24, "hour"],
    [7, "day"],
    [4.345, "week"],
    [12, "month"],
    [Number.POSITIVE_INFINITY, "year"],
  ];
  let amount = seconds;
  let unit: Intl.RelativeTimeFormatUnit = "second";
  for (const [divisor, nextUnit] of units) {
    if (amount < divisor) break;
    amount /= divisor;
    unit = nextUnit;
  }
  const rounded = Math.max(1, Math.floor(amount));
  return `${rounded} ${unit}${rounded === 1 ? "" : "s"} ago`;
}

export function supportWhatsappUrl(input: {
  phone: string;
  customerName: string;
  reference: string;
  category: string;
  createdAt: string | Date;
}): string | null {
  const number = normalizeWhatsappNumber(input.phone);
  if (!number) return null;
  const category = CATEGORY_LABELS[input.category] ?? input.category.replace(/_/g, " ").toLowerCase();
  const message = `Hello, ${input.customerName}!\n\nI am reaching out from YMR Accommodation team with respect to your support ticket: ${input.reference} (${category}) which you submitted ${submittedAgo(input.createdAt)}.`;
  return `https://wa.me/${number}?text=${encodeURIComponent(message)}`;
}
