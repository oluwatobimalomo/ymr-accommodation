import "./load-env";
import { createHash } from "node:crypto";
import { Pool } from "pg";
import { isImageStorageConfigured, putPublicImage } from "@/lib/object-storage";

const tables = [
  { name: "lodges", sql: "lodges" },
  { name: "apartments", sql: "accommodation_units" },
] as const;
const estimateOnly = process.argv.includes("--estimate");
const apply = process.argv.includes("--apply");

async function main() {
  if (estimateOnly === apply) {
    throw new Error("Choose exactly one mode: --estimate (safe size check) or --apply (upload existing images and update image URLs).");
  }
  if (!estimateOnly && !isImageStorageConfigured()) throw new Error("Configure Vercel Blob before running with --apply.");
  const connectionString = process.env.DATABASE_URL_DIRECT;
  if (!connectionString) throw new Error("DATABASE_URL_DIRECT is required so this migration does not use the app's pooled connection.");
  const pool = new Pool({ connectionString, max: 1 });
  try {
    const sizes = await pool.query<{ table_name: string; image_count: string; bytes: string }>(`
      SELECT table_name, count(*)::text AS image_count, coalesce(sum(octet_length(image_value)), 0)::text AS bytes
      FROM (
        SELECT 'lodges' AS table_name, image_value FROM lodges, unnest(images) AS image_value
        UNION ALL
        SELECT 'apartments' AS table_name, image_value FROM accommodation_units, unnest(images) AS image_value
      ) AS stored_images
      WHERE image_value LIKE 'data:image/%'
      GROUP BY table_name
      ORDER BY table_name
    `);
    const totalBytes = sizes.rows.reduce((total, row) => total + Number(row.bytes), 0);
    console.log("Existing image data still stored in Neon:");
    for (const table of tables) {
      const row = sizes.rows.find((entry) => entry.table_name === table.name);
      const count = Number(row?.image_count ?? 0);
      const bytes = Number(row?.bytes ?? 0);
      console.log(`- ${table.name}: ${count} images, ${(bytes / 1024 / 1024).toFixed(1)} MiB of base64 text`);
    }
    console.log(`- Total database payload to read if migrated: ${(totalBytes / 1024 / 1024).toFixed(1)} MiB`);
    if (estimateOnly) return;

    let migrated = 0;
    for (const table of tables) {
      while (true) {
        const result = await pool.query<{ id: string; images: string[] }>(
          `SELECT id::text, images FROM ${table.sql}
           WHERE EXISTS (SELECT 1 FROM unnest(images) AS image_value WHERE image_value LIKE 'data:image/%')
           ORDER BY id LIMIT 1`,
        );
        const row = result.rows[0];
        if (!row) break;
        const converted: string[] = [];
        for (const image of row.images) {
          const match = image.match(/^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/);
          if (!match) {
            converted.push(image);
            continue;
          }
          const bytes = Buffer.from(match[2]!, "base64");
          const digest = createHash("sha256").update(bytes).digest("hex");
          const extension = match[1] === "image/jpeg" ? "jpg" : match[1]!.split("/")[1]!;
          converted.push(await putPublicImage(`legacy/${digest}.${extension}`, bytes, match[1]!, true));
        }
        await pool.query(
          `UPDATE ${table.sql} SET images = $2::text[], updated_at = now()
           WHERE id = $1::uuid AND images = $3::text[]`,
          [row.id, converted, row.images],
        );
        migrated += row.images.filter((image) => image.startsWith("data:image/")).length;
        if (migrated % 10 === 0) console.log(`Migrated ${migrated} image entries; safe to rerun if interrupted.`);
      }
    }
    console.log(`Migration complete. Migrated ${migrated} image entries.`);
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error("Image migration failed:", error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
