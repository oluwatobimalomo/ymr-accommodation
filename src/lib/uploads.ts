import sharp from "sharp";
import { isImageStorageConfigured, putPublicImage } from "@/lib/object-storage";

/**
 * Images are optimized before upload and stored in Vercel Blob. The
 * database keeps only the public URL. Local development can still use
 * data-URIs when the Vercel Blob token is not configured.
 */
const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024; // 1.5MB after client-side preparation; keeps request size bounded
const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const MAX_IMAGE_DIMENSION = 1600;

export class InvalidImageError extends Error {}

export async function filesToDataUris(files: File[], folder = "accommodation"): Promise<string[]> {
  const images: string[] = [];
  for (const file of files) {
    if (file.size === 0) continue; // an empty <input type="file"> still submits one empty File
    if (!ALLOWED_TYPES.has(file.type)) {
      throw new InvalidImageError(`"${file.name}" isn't a supported image type. Use JPEG, PNG, WEBP or GIF.`);
    }
    if (file.size > MAX_IMAGE_BYTES) {
      throw new InvalidImageError(`"${file.name}" is too large. Please use images under 1.5MB.`);
    }
    const source = Buffer.from(await file.arrayBuffer());
    let image: Buffer;
    let contentType = file.type;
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
      image = useWebp ? optimized : source;
      contentType = useWebp ? "image/webp" : file.type;
    } catch {
      throw new InvalidImageError(`"${file.name}" could not be processed as an image. Please choose a valid JPEG, PNG, WEBP or GIF.`);
    }
    if (isImageStorageConfigured()) {
      const extension = contentType === "image/jpeg" ? "jpg" : contentType.split("/")[1] ?? "img";
      const pathname = `${folder}/${crypto.randomUUID()}.${extension}`;
      images.push(await putPublicImage(pathname, image, contentType));
    } else {
      if (process.env.NODE_ENV === "production") {
        throw new Error("Image storage is not configured. Ask an administrator to configure Vercel Blob.");
      }
      images.push(`data:${contentType};base64,${image.toString("base64")}`);
    }
  }
  return images;
}
