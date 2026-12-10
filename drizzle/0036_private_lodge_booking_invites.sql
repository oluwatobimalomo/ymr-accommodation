ALTER TABLE "lodges"
  ADD COLUMN IF NOT EXISTS "private_booking_only" boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "private_lodge_booking_invites" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "lodge_id" uuid NOT NULL REFERENCES "lodges"("id") ON DELETE RESTRICT,
  "token_hash" char(64) NOT NULL UNIQUE,
  "recipient_name" text NOT NULL,
  "recipient_email" text NOT NULL,
  "status" text NOT NULL DEFAULT 'ACTIVE',
  "expires_at" timestamptz NOT NULL,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "private_lodge_booking_invites_lodge_created_idx"
  ON "private_lodge_booking_invites" ("lodge_id", "created_at");
