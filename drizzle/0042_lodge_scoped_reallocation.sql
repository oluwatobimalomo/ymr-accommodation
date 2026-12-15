-- Paid unallocated guests may be assigned to another active apartment in
-- the same lodge and event, while keeping the booking's original category
-- for its payment/accounting record.
CREATE OR REPLACE FUNCTION check_private_unit_allocation_matches_booking() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  unit_lodge_id uuid;
  unit_event_id uuid;
  unit_mode accommodation_mode;
  booking_lodge_id uuid;
  booking_event_id uuid;
BEGIN
  SELECT ac.lodge_id, l.event_id, ac.mode INTO unit_lodge_id, unit_event_id, unit_mode
  FROM accommodation_units au
  JOIN accommodation_categories ac ON ac.id = au.category_id
  JOIN lodges l ON l.id = ac.lodge_id
  WHERE au.id = NEW.unit_id;
  SELECT ac.lodge_id, b.event_id INTO booking_lodge_id, booking_event_id
  FROM bookings b JOIN accommodation_categories ac ON ac.id = b.category_id
  WHERE b.id = NEW.booking_id;

  IF unit_mode <> 'PRIVATE' OR unit_lodge_id <> booking_lodge_id OR unit_event_id <> booking_event_id THEN
    RAISE EXCEPTION 'private unit allocation must match a private unit in the booking lodge and event';
  END IF;
  RETURN NEW;
END;
$$;
