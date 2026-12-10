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
  if (digits.startsWith("234") && digits.length === 13) return digits;
  return digits;
}

function submittedAgo(createdAt: string | Date, now = Date.now()): string {
  const timestamp = new Date(createdAt).getTime();
  if (!Number.isFinite(timestamp)) return "recently";
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000));
  const units: [number, string][] = [
    [31_536_000, "year"],
    [2_592_000, "month"],
    [604_800, "week"],
    [86_400, "day"],
    [3_600, "hour"],
    [60, "minute"],
  ];
  for (const [unitSeconds, unitName] of units) {
    if (seconds >= unitSeconds) {
      const amount = Math.floor(seconds / unitSeconds);
      return `${amount} ${unitName}${amount === 1 ? "" : "s"} ago`;
    }
  }
  if (seconds < 5) return "just now";
  return `${seconds} seconds ago`;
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
  const name = input.customerName.trim();
  const message = `Hello, ${name}!\n\nI am reaching out from YMR Accommodation team with respect to your support ticket: ${input.reference} (${category}) which you submitted ${submittedAgo(input.createdAt)}.`;
  return `https://web.whatsapp.com/send?phone=${number}&text=${encodeURIComponent(message)}`;
}
