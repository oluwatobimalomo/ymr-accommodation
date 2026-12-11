ALTER TABLE "private_lodge_booking_invites"
  ADD COLUMN IF NOT EXISTS "category_id" uuid REFERENCES "accommodation_categories"("id") ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS "private_lodge_booking_invites_category_idx"
  ON "private_lodge_booking_invites" ("category_id");

-- Existing lodge-wide links cannot be safely narrowed to one apartment.
UPDATE "private_lodge_booking_invites"
SET "status" = 'CANCELLED'
WHERE "status" = 'ACTIVE' AND "category_id" IS NULL;
