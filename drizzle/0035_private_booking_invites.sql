CREATE TABLE IF NOT EXISTS "private_booking_invites" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "category_id" uuid NOT NULL REFERENCES "accommodation_categories"("id") ON DELETE RESTRICT,
  "token_hash" char(64) NOT NULL UNIQUE,
  "recipient_name" text NOT NULL,
  "recipient_email" text NOT NULL,
  "recipient_gender" occupant_gender,
  "reserved_quantity" integer NOT NULL CHECK ("reserved_quantity" > 0),
  "used_quantity" integer NOT NULL DEFAULT 0 CHECK ("used_quantity" >= 0),
  "status" text NOT NULL DEFAULT 'ACTIVE',
  "expires_at" timestamptz NOT NULL,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "private_booking_invites_category_created_idx" ON "private_booking_invites" ("category_id", "created_at");
ALTER TABLE "inventory_holds" ADD COLUMN IF NOT EXISTS "booking_invite_id" uuid REFERENCES "private_booking_invites"("id") ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS "inventory_holds_invite_idx" ON "inventory_holds" ("booking_invite_id");
