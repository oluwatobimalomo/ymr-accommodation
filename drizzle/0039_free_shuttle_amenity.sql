INSERT INTO facilities (name, icon, sort_order)
VALUES ('Free shuttle to Old Auditorium', 'bus', 0)
ON CONFLICT (name) DO NOTHING;
