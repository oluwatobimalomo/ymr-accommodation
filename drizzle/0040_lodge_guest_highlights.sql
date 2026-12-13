ALTER TABLE lodges
  ADD COLUMN IF NOT EXISTS family_group_friendly boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS personal_transport_recommended boolean NOT NULL DEFAULT false;
