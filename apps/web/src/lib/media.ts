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

// Where the phone is right now, for site check-in and check-out. A browser's first answer is often a rough
// guess from the network, so keep reading for a few seconds and use the most exact one. Never a saved position.
const GOOD_M = 30, TOO_ROUGH_M = 500, SETTLE_MS = 12000;
export function phoneLocation(): Promise<{ lat: number; lng: number }> {
  return new Promise((ok, fail) => {
    if (!navigator.geolocation) return fail(new Error("This browser can't share your location. Open 360+ in Safari or Chrome on your phone."));
    let best: GeolocationCoordinates | null = null, settle = 0, watch = 0;
    const finish = (error?: string) => {
      navigator.geolocation.clearWatch(watch); clearTimeout(settle);
      if (best && best.accuracy <= TOO_ROUGH_M) return ok({ lat: best.latitude, lng: best.longitude });
      fail(new Error(best
        ? `Your phone only gave a rough location (within about ${best.accuracy >= 1000 ? `${Math.round(best.accuracy / 1000)} km` : `${Math.round(best.accuracy)} m`}). In your phone's settings, turn on Precise Location for this browser, then try again.`
        : error));
    };
    watch = navigator.geolocation.watchPosition((p) => {
      if (!best || p.coords.accuracy < best.accuracy) best = p.coords;
      if (best.accuracy <= GOOD_M) finish();
      else if (!settle) settle = window.setTimeout(finish, SETTLE_MS);
    }, (e) => {
      if (e.code === e.PERMISSION_DENIED) { best = null; finish("Location is off for this site. Allow location access in your browser, then try again."); }
      else if (!best) finish("Your phone couldn't find its location. Turn on Location in your phone's settings, move into the open, then try again.");
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  });
}
