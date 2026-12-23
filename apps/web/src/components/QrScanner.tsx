import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

// In-app scanner for the printed site QR signs: opens the phone's camera, reads the sign and continues
// to /scan?t=<token>, the same page a scan with the phone's own camera app opens.

const TOKEN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const isSiteToken = (t: string) => TOKEN.test(t);

// Site signs hold a link ending in scan?t=<token>. Any other QR code is ignored.
function tokenFromQr(text: string): string | null {
  const t = text.match(/\bscan\/?\?t=([0-9a-f-]{36})$/i)?.[1];
  return t && isSiteToken(t) ? t : null;
}

function cameraError(e: unknown) {
  const name = (e as { name?: string })?.name;
  if (name === "NotAllowedError" || name === "SecurityError")
    return "Camera access is off for this site. Allow the camera in your browser's site settings, then try again.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No camera was found on this device.";
  if (name === "NotReadableError") return "The camera is being used by another app. Close it, then try again.";
  return "The camera couldn't be opened in this browser.";
}

type Decode = (source: CanvasImageSource, w: number, h: number, maxSide: number) => string | null;
async function loadDecoder(): Promise<Decode> {
  const { default: jsQR } = await import("jsqr");
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  return (source, w, h, maxSide) => {
    const scale = Math.min(1, maxSide / Math.max(w, h));
    canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale);
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" })?.data || null;
  };
}

export function ScanButton({ checkedIn }: { checkedIn: boolean }) {
  const nav = useNavigate();
  return <button type="button" className="big-btn" onClick={() => nav("/scan")}>{checkedIn ? "Scan to check out" : "Scan to check in"}</button>;
}

export default function QrScanner({ checkedIn, home }: { checkedIn: boolean; home: string }) {
  const nav = useNavigate();
  const video = useRef<HTMLVideoElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [live, setLive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);

  // Returns true once a site sign was read.
  const accept = useCallback((text: string) => {
    const token = tokenFromQr(text);
    if (token) nav(`/scan?t=${token}`, { replace: true });
    else setHint("That isn't a 360+ site sign. Scan the QR sign at the site entrance.");
    return !!token;
  }, [nav]);

  useEffect(() => {
    let stopped = false, stream: MediaStream | null = null, timer = 0;
    const stop = () => { stopped = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
    setError(null); setHint(null); setLive(false);
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("unsupported");
        const s = await navigator.mediaDevices.getUserMedia({
          audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
        });
        if (stopped) return s.getTracks().forEach((t) => t.stop()); // left the page while the browser was asking
        stream = s;
        s.getVideoTracks()[0].addEventListener("ended", () => {
          if (!stopped) { stop(); setLive(false); setError("The camera stopped. Try again."); }
        });
        const el = video.current!;
        el.srcObject = s;
        await el.play();
        const decode = await loadDecoder();
        if (stopped) return;
        setLive(true);
        const tick = () => {
          if (stopped) return;
          const text = el.videoWidth ? decode(el, el.videoWidth, el.videoHeight, 800) : null;
          if (text && accept(text)) return stop();
          timer = window.setTimeout(tick, 150);
        };
        tick();
      } catch (e) {
        if (stopped) return;
        stop(); setError(cameraError(e));
      }
    })();
    return stop;
  }, [attempt, accept]);

  // Fallback when live camera access is blocked: photograph the sign and read the photo.
  async function fromPhoto(file: File | undefined) {
    if (!file) return;
    setHint(null);
    try {
      const [bmp, decode] = await Promise.all([createImageBitmap(file), loadDecoder()]);
      const text = decode(bmp, bmp.width, bmp.height, 1600) ?? decode(bmp, bmp.width, bmp.height, 800);
      if (text) accept(text); else setHint("No QR code found in that photo. Fill the picture with the sign and try again.");
    } catch { setHint("That photo couldn't be read. Try again."); }
  }

  return (
    <div className="narrow vendor">
      <h1>{checkedIn ? "Scan to check out" : "Scan to check in"}</h1>
      <p>Point your camera at the QR sign at the site entrance.</p>
      {error ? (
        <div className="panel"><p className="error" role="alert">{error}</p>
          <button type="button" onClick={() => setAttempt((n) => n + 1)}>Try again</button></div>
      ) : (
        <div className="scanner">
          <video ref={video} muted playsInline aria-label="Camera view" />
          {live ? <i aria-hidden="true" /> : <span>Opening the camera. Tap Allow if your browser asks.</span>}
        </div>
      )}
      {hint && <p className="error" role="status">{hint}</p>}
      <div className="panel">
        <label>Camera not working? Take a photo of the sign instead
          <input type="file" accept="image/*" capture="environment" onChange={(e) => { fromPhoto(e.target.files?.[0]); e.target.value = ""; }} /></label>
      </div>
      <p><Link to={home}>← Back to my projects</Link></p>
    </div>);
}
