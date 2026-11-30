import sharp from "sharp";

/**
 * Images are stored as base64 data URIs directly in the database (the
 * `images` text[] column already on lodges/units) rather than in object
 * storage. This is a deliberate MVP shortcut so uploads work identically in
 * local dev and on Vercel with zero extra infrastructure (no S3/R2 bucket,
 * no env vars) — but it does not scale well to many large images, since
 * every image round-trips through the database and every page load. Before
 * a real production launch with a meaningful photo library, this should
 * move to real object storage (S3/Cloudflare R2) per the brief's section 41.
 */
const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024; // 1.5MB after client-side preparation; keeps request size bounded
const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const MAX_IMAGE_DIMENSION = 1600;

export class InvalidImageError extends Error {}

export async function filesToDataUris(files: File[]): Promise<string[]> {
  const uris: string[] = [];
  for (const file of files) {
    if (file.size === 0) continue; // an empty <input type="file"> still submits one empty File
    if (!ALLOWED_TYPES.has(file.type)) {
      throw new InvalidImageError(`"${file.name}" isn't a supported image type. Use JPEG, PNG, WEBP or GIF.`);
    }
    if (file.size > MAX_IMAGE_BYTES) {
      throw new InvalidImageError(`"${file.name}" is too large. Please use images under 1.5MB.`);
    }
    const source = Buffer.from(await file.arrayBuffer());
    try {
      // Browser resizing keeps normal uploads quick, while this server-side
      // pass guarantees direct/API uploads receive the same size and format.
      const metadata = await sharp(source, { animated: true, limitInputPixels: 40_000_000 }).metadata();
      const optimized = await sharp(source, { animated: true, limitInputPixels: 40_000_000 })
        .rotate()
        .resize({ width: MAX_IMAGE_DIMENSION, height: MAX_IMAGE_DIMENSION, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 80, effort: 4 })
        .toBuffer();
      const exceedsDimensions = (metadata.width ?? 0) > MAX_IMAGE_DIMENSION || (metadata.height ?? 0) > MAX_IMAGE_DIMENSION;
      const useWebp = optimized.length < source.length || exceedsDimensions;
      const image = useWebp ? optimized : source;
      const contentType = useWebp ? "image/webp" : file.type;
      uris.push(`data:${contentType};base64,${image.toString("base64")}`);
    } catch {
      throw new InvalidImageError(`"${file.name}" could not be processed as an image. Please choose a valid JPEG, PNG, WEBP or GIF.`);
    }
  }
  return uris;
}
