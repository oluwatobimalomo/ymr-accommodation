-- Keep legacy duplicate labels recognizable while making every visible name distinct.
WITH ranked AS (
  SELECT id, name, row_number() OVER (PARTITION BY event_id, lower(btrim(name)) ORDER BY created_at, id) AS position
  FROM lodges
), renamed AS (
  UPDATE lodges AS lodge
  SET name = ranked.name || ' (' || ranked.position || ')', updated_at = now()
  FROM ranked
  WHERE lodge.id = ranked.id AND ranked.position > 1
  RETURNING lodge.id
)
SELECT count(*) FROM renamed;
--> statement-breakpoint
WITH ranked AS (
  SELECT id, lodge_id, name, row_number() OVER (PARTITION BY lodge_id, lower(btrim(name)) ORDER BY created_at, id) AS position
  FROM accommodation_categories
), renamed AS (
  UPDATE accommodation_categories AS category
  SET name = ranked.name || ' (' || ranked.position || ')', updated_at = now()
  FROM ranked
  WHERE category.id = ranked.id AND ranked.position > 1
  RETURNING category.id, category.name
)
UPDATE accommodation_units AS unit
SET name = renamed.name, updated_at = now()
FROM renamed
WHERE unit.category_id = renamed.id;
--> statement-breakpoint
CREATE UNIQUE INDEX lodges_event_name_ci_uq ON lodges (event_id, lower(btrim(name)));
--> statement-breakpoint
CREATE UNIQUE INDEX accommodation_categories_lodge_name_ci_uq ON accommodation_categories (lodge_id, lower(btrim(name)));
