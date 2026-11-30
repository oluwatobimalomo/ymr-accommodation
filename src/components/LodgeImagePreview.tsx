"use client";

export function LodgeImagePreview({ lodgeId, images, alt }: { lodgeId: string; images: string[]; alt: string }) {
  const photos = images.map((image, index) => image || `/api/public/lodges/${encodeURIComponent(lodgeId)}/image?index=${index}`);

  return (
    <div className="lodge-image-preview">
      {photos[0] ? <img src={photos[0]} alt={alt} loading="lazy" decoding="async" /> : <img className="lodge-image-placeholder" src="/ymr-mark.png" alt="" />}
    </div>
  );
}
