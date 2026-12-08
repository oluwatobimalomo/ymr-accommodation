INSERT INTO "facilities" ("name", "sort_order") VALUES
	('Kitchenette', 8),
	('Microwave', 9),
	('Electric Kettle', 10),
	('Wardrobe', 11),
	('Complimentary Breakfast', 12)
ON CONFLICT ("name") DO NOTHING;
