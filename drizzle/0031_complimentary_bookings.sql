ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "is_complimentary" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "booking_orders" ADD COLUMN IF NOT EXISTS "is_complimentary" boolean DEFAULT false NOT NULL;
