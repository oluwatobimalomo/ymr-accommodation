import { put } from "@vercel/blob";

export function isImageStorageConfigured() {
  const hasReadWriteToken = Boolean(process.env.BLOB_READ_WRITE_TOKEN);
  const hasVercelOidcStore = Boolean(process.env.BLOB_STORE_ID && (process.env.VERCEL_OIDC_TOKEN || process.env.VERCEL === "1"));
  return hasReadWriteToken || hasVercelOidcStore;
}

export function isStoredImageUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.endsWith(".public.blob.vercel-storage.com");
  } catch {
    return false;
  }
}

export async function putPublicImage(pathname: string, body: Buffer, contentType: string, allowOverwrite = false) {
  const result = await put(pathname, body, {
    access: "public",
    contentType,
    addRandomSuffix: false,
    allowOverwrite,
    cacheControlMaxAge: 60 * 60 * 24 * 30,
  });
  return result.url;
}
