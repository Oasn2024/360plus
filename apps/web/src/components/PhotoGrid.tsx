import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";

// Photos shown together as a grid of thumbnails. Tap one to see it large, then step through
// the rest with the arrows (or the keyboard) without leaving the page.

export type Photo = { path: string; caption?: string };

export default function PhotoGrid({ bucket, photos, empty, onRemove, compact }: {
  bucket: string; photos: Photo[]; empty?: string; onRemove?: (path: string) => void; compact?: boolean;
}) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<number | null>(null);
  const key = photos.map((p) => p.path).join("|");

  useEffect(() => {
    const missing = photos.map((p) => p.path).filter((p) => !urls[p]);
    if (!missing.length) return;
    let live = true;
    supabase.storage.from(bucket).createSignedUrls(missing, 3600).then(({ data }) => {
      if (!live || !data) return;
      setUrls((u) => {
        const next = { ...u };
        for (const d of data) if (d.path && d.signedUrl) next[d.path] = d.signedUrl;
        return next;
      });
    });
    return () => { live = false; };
  }, [bucket, key]);

  useEffect(() => {
    if (open === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
      if (e.key === "ArrowRight") setOpen((i) => (i === null ? i : (i + 1) % photos.length));
      if (e.key === "ArrowLeft") setOpen((i) => (i === null ? i : (i - 1 + photos.length) % photos.length));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, photos.length]);

  if (!photos.length) return empty ? <p className="small mute">{empty}</p> : null;
  const cur = open !== null ? photos[open] : null;

  return (
    <>
      <ul className={`photo-grid${compact ? " compact" : ""}`}>
        {photos.map((p, i) => (
          <li key={p.path}>
            <button type="button" className="thumb" onClick={() => setOpen(i)} aria-label={`Open photo ${i + 1}${p.caption ? `: ${p.caption}` : ""}`}>
              {urls[p.path] ? <img src={urls[p.path]} alt="" loading="lazy" /> : <span className="small mute">Loading…</span>}
            </button>
            {p.caption && !compact && <span className="small mute">{p.caption}</span>}
            {onRemove && <button type="button" className="link small" onClick={() => onRemove(p.path)}>Remove</button>}
          </li>))}
      </ul>
      {cur && (
        <div className="lightbox" role="dialog" aria-modal="true" aria-label="Photo viewer" onClick={() => setOpen(null)}>
          <figure onClick={(e) => e.stopPropagation()}>
            {urls[cur.path] ? <img src={urls[cur.path]} alt={cur.caption ?? `Photo ${open! + 1}`} /> : <p>Loading…</p>}
            <figcaption>
              <span>{open! + 1} of {photos.length}{cur.caption ? ` · ${cur.caption}` : ""}</span>
              <span className="row-btns tight">
                {photos.length > 1 && <button type="button" className="ghost small" onClick={() => setOpen((open! - 1 + photos.length) % photos.length)}>‹ Previous</button>}
                {photos.length > 1 && <button type="button" className="ghost small" onClick={() => setOpen((open! + 1) % photos.length)}>Next ›</button>}
                {urls[cur.path] && <a className="small" href={urls[cur.path]} target="_blank" rel="noopener">Full size</a>}
                <button type="button" className="small" onClick={() => setOpen(null)}>Close</button>
              </span>
            </figcaption>
          </figure>
        </div>)}
    </>
  );
}
