export const PUBLIC_BOOKING_PAUSED_MESSAGE = "Bookings are not open yet. Please check back soon.";

/** Production bookings stay closed until the live payment setup is ready. */
export function isPublicBookingEnabled() {
  return process.env.NODE_ENV !== "production" || process.env.PUBLIC_BOOKING_ENABLED?.trim().toLowerCase() === "true";
}
