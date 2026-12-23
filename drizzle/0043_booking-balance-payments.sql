CREATE TABLE "booking_balance_payments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "booking_id" uuid NOT NULL REFERENCES "bookings"("id") ON DELETE restrict,
  "amount_minor" integer NOT NULL CHECK ("amount_minor" > 0),
  "provider" text DEFAULT 'PAYSTACK_TERMINAL' NOT NULL,
  "reference" text NOT NULL UNIQUE,
  "note" text DEFAULT '' NOT NULL,
  "recorded_by" uuid REFERENCES "users"("id") ON DELETE set null,
  "recorded_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX "booking_balance_payments_booking_idx" ON "booking_balance_payments" USING btree ("booking_id", "recorded_at");
