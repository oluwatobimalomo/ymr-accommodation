INSERT INTO "facilities" ("name", "sort_order")
VALUES ('Room and Parlour', 13)
ON CONFLICT ("name") DO NOTHING;
