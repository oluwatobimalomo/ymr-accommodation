import { handleAdminAction } from "@/lib/admin-action";
import { cancelBooking, checkInBooking, checkOutBooking, confirmBookingBalanceTransfer, issueOccupantKey, markBookingRefunded, recordBookingBalancePayment, releaseVerifiedPendingCheckout, reverseGuestOperations, updateKeyCustody } from "@/lib/booking/admin-queries";
import { allocatePaidUnallocatedOccupant, reallocateOccupant, reallocatePaidBooking } from "@/lib/booking/reallocation";

import { reverseBookingCancellation } from "@/lib/booking/reverse-cancellation";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const requestedReturnTo = new URL(request.url).searchParams.get("returnTo");
  const returnTo = requestedReturnTo && (requestedReturnTo === "/admin/bookings" || requestedReturnTo.startsWith("/admin/bookings?") || requestedReturnTo === "/admin/operations" || requestedReturnTo.startsWith("/admin/operations?") || /^\/admin\/lodges\/[a-f0-9-]+$/i.test(requestedReturnTo))
    ? requestedReturnTo
    : `/admin/bookings/${id}`;
  return handleAdminAction(request, returnTo, async (form, actor) => {
    const intent = String(form.get("intent") ?? "");
    if (intent === "reverse-cancellation") await reverseBookingCancellation(actor, id, String(form.get("reason") ?? ""));
    if (intent === "cancel") {
      await cancelBooking(actor, id, String(form.get("reason") ?? ""));
    }
    if (intent === "release-verified-hold") await releaseVerifiedPendingCheckout(actor, id, String(form.get("providerNote") ?? ""));
    if (intent === "record-refund") await markBookingRefunded(actor, id);
    if (intent === "check-in") await checkInBooking(actor, id, String(form.get("reason") ?? ""));
    if (intent === "record-balance-payment") {
      const amountNaira = Number(String(form.get("amountNaira") ?? "").trim());
      if (!Number.isFinite(amountNaira) || amountNaira <= 0 || Math.round(amountNaira * 100) !== amountNaira * 100) throw new Error("Enter a valid amount in naira, up to two decimal places.");
      await recordBookingBalancePayment(actor, id, Math.round(amountNaira * 100), String(form.get("reference") ?? ""), String(form.get("note") ?? ""));
    }
    if (intent === "confirm-balance-transfer") await confirmBookingBalanceTransfer(actor, id);
    if (intent === "check-out") await checkOutBooking(actor, id);
    if (intent === "reverse-guest-operations") await reverseGuestOperations(actor, id, String(form.get("reason") ?? ""));
    if (intent === "reallocate") await reallocateOccupant(actor, id, String(form.get("occupantId") ?? ""), String(form.get("targetBedspaceId") ?? ""), String(form.get("reason") ?? ""));
    if (intent === "allocate-unallocated") await allocatePaidUnallocatedOccupant(actor, id, String(form.get("occupantId") ?? ""), String(form.get("destinationId") ?? ""), String(form.get("destinationType") ?? "") as "BEDSPACE" | "UNIT", String(form.get("reason") ?? ""));
    if (intent === "reallocate-paid-booking") await reallocatePaidBooking(actor, id, String(form.get("targetCategoryId") ?? ""), String(form.get("reason") ?? ""));
    if (intent === "issue-key") await issueOccupantKey(actor, id, String(form.get("occupantId") ?? ""), String(form.get("keyLabel") ?? ""));
    if (intent === "return-key") await updateKeyCustody(actor, String(form.get("recordId") ?? ""), "return", String(form.get("note") ?? ""));
    if (intent === "missing-key") await updateKeyCustody(actor, String(form.get("recordId") ?? ""), "missing", String(form.get("note") ?? ""));
  });
}
