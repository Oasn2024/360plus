// Shared helpers for phone uploads and site location.

// Shrink phone photos before upload (about 200-300 KB each) to stay within free storage.
export async function compressImage(f: File): Promise<Blob> {
  if (!/^image\/(jpeg|png|webp)$/.test(f.type)) return f;
  const bmp = await createImageBitmap(f);
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  return await new Promise((r) => c.toBlob((b) => r(b ?? f), "image/jpeg", 0.7));
}

export function position(): Promise<{ lat: number; lng: number }> {
  return new Promise((ok, fail) => {
    if (!navigator.geolocation) return fail(new Error("This browser can't share your location."));
    navigator.geolocation.getCurrentPosition(
      (p) => ok({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => fail(new Error("Allow location access so we can confirm you're at the site, then try again.")),
      { enableHighAccuracy: true, timeout: 20000 });
  });
}
