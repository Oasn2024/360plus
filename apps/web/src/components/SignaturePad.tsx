import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";

export type SignaturePadHandle = { toBlob: () => Promise<Blob | null>; clear: () => void; isEmpty: () => boolean };

export default forwardRef<SignaturePadHandle>(function SignaturePad(_, ref) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const inked = useRef(false);

  function setup() {
    const c = canvas.current!, r = c.getBoundingClientRect(), d = window.devicePixelRatio || 1;
    c.width = r.width * d; c.height = r.height * d;
    const x = c.getContext("2d")!;
    x.scale(d, d); x.lineWidth = 2.4; x.lineCap = "round"; x.strokeStyle = "#161412";
    inked.current = false;
  }
  useEffect(() => {
    setup();
    const c = canvas.current!, x = c.getContext("2d")!;
    let drawing = false;
    const pt = (e: PointerEvent) => { const b = c.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top] as const; };
    const down = (e: PointerEvent) => { drawing = true; c.setPointerCapture(e.pointerId); const [a, b] = pt(e); x.beginPath(); x.moveTo(a, b); };
    const move = (e: PointerEvent) => { if (!drawing) return; const [a, b] = pt(e); x.lineTo(a, b); x.stroke(); inked.current = true; };
    const up = () => { drawing = false; };
    c.addEventListener("pointerdown", down); c.addEventListener("pointermove", move); c.addEventListener("pointerup", up);
    return () => { c.removeEventListener("pointerdown", down); c.removeEventListener("pointermove", move); c.removeEventListener("pointerup", up); };
  }, []);

  useImperativeHandle(ref, () => ({
    toBlob: () => new Promise((res) => canvas.current!.toBlob((b) => res(b), "image/png")),
    clear: setup,
    isEmpty: () => !inked.current,
  }));

  return <div className="sigwrap"><canvas ref={canvas} className="sig" aria-label="Signature pad" /></div>;
});
