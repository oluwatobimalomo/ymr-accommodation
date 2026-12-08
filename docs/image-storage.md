# Accommodation image storage

Production image uploads are stored in a public Vercel Blob store. Neon keeps the image URLs, not base64 image contents. This setup does not require changing `ymrglobal.org` DNS or nameservers. Local development can use data URIs until the Blob token is configured.

## Vercel setup

1. Open the Vercel project for the accommodation app and select **Storage**.
2. Choose **Create Database** → **Blob**.
3. Create a **Public** store named `accommodation-images` and connect it to the accommodation project.
4. Select the environments where Vercel should provide the read-write token, at least **Production**. The project receives `BLOB_READ_WRITE_TOKEN` automatically.
5. Redeploy after the token and app changes are in place.

Apartment and lodge photos are public listing content, so they belong in a public Blob store. Do not store payment credentials or private guest documents there.

## Existing images

First estimate the image payload the migration would read from Neon:

```sh
npm run images:migrate -- --estimate
```

The estimate reads only database-computed counts and string lengths. Uploading existing image data necessarily reads those image bytes from Neon once.

After the Blob store is connected and the app has its token, migrate existing images:

```sh
npm run images:migrate -- --apply
```

The script uses `DATABASE_URL_DIRECT`, preserves image ordering, writes deterministic content-hash paths, and can be rerun if interrupted. It updates each row only after its images have uploaded. Existing data-URI images continue to display until their row is successfully migrated.
