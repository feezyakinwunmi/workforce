"use client";

/**
 * Make a signature or initials (Workbase Sign, 7 Dec 2026). Three ways:
 *
 *   Draw    finger or mouse on a canvas (smoothed strokes, black or blue ink)
 *   Type    your name in one of four handwriting fonts (Google Fonts, loaded when this opens)
 *   Photo   a picture of your signature on paper: the paper turns transparent (anything
 *           lighter than the "Clean up" level), the ink is kept, and the picture is cropped
 *
 * Whatever the method, the result is a trimmed, transparent PNG (at most 900 px wide) handed
 * back to the signer as a data URL, so it can be placed on a page and, if wanted, saved.
 */
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icons";

type Mode = "draw" | "type" | "photo";

const FONTS = [
  { family: "Caveat", css: "Caveat:wght@600" },
  { family: "Dancing Script", css: "Dancing+Script:wght@600" },
  { family: "Great Vibes", css: "Great+Vibes" },
  { family: "Homemade Apple", css: "Homemade+Apple" },
];
const FONT_LINK = `https://fonts.googleapis.com/css2?${FONTS.map((f) => `family=${f.css}`).join("&")}&display=swap`;

const INKS = [
  { name: "Black", value: "#111113" },
  { name: "Blue", value: "#1d3fbf" },
];

// ------------------------------------------------------------------ picture helpers

/**
 * Crop a canvas to its visible ink (plus a little margin) and return a PNG data URL,
 * shrunk to at most 900 px wide so saved signatures stay small. Returns "" when empty.
 */
function trimToPng(src: HTMLCanvasElement): string {
  const ctx = src.getContext("2d")!;
  const { width, height } = src;
  const data = ctx.getImageData(0, 0, width, height).data;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 10) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return "";
  const pad = 6;
  minX = Math.max(0, minX - pad);
  minY = Math.max(0, minY - pad);
  maxX = Math.min(width - 1, maxX + pad);
  maxY = Math.min(height - 1, maxY + pad);

  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  const k = Math.min(1, 900 / w);
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(w * k));
  out.height = Math.max(1, Math.round(h * k));
  out.getContext("2d")!.drawImage(src, minX, minY, w, h, 0, 0, out.width, out.height);
  return out.toDataURL("image/png");
}

/** Paper → transparent, ink kept (tinted with the chosen ink colour). `level` 0–100: higher removes more. */
function cleanPhoto(img: HTMLImageElement, level: number, ink: string): HTMLCanvasElement {
  const k = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement("canvas");
  c.width = Math.round(img.naturalWidth * k);
  c.height = Math.round(img.naturalHeight * k);
  const ctx = c.getContext("2d")!;
  ctx.drawImage(img, 0, 0, c.width, c.height);

  const px = ctx.getImageData(0, 0, c.width, c.height);
  const d = px.data;
  const [ir, ig, ib] = [1, 3, 5].map((i) => parseInt(ink.slice(i, i + 2), 16));
  const cut = 120 + level; // brightness above which a pixel counts as paper
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    if (lum >= cut) {
      d[i + 3] = 0;
    } else {
      // Darker = more solid; soft edges stay soft.
      d[i] = ir;
      d[i + 1] = ig;
      d[i + 2] = ib;
      d[i + 3] = Math.min(255, Math.round(((cut - lum) / cut) * 255 * 1.8));
    }
  }
  ctx.putImageData(px, 0, 0);
  return c;
}

// ================================================================== component

export function SignatureMaker({
  kind, name, signedIn, onClose, onDone,
}: {
  kind: "signature" | "initials";
  name: string;
  signedIn: boolean;
  onClose: () => void;
  onDone: (kind: "signature" | "initials", image: string, keep: boolean) => void;
}) {
  const [what, setWhat] = useState<"signature" | "initials">(kind);
  const [mode, setMode] = useState<Mode>("draw");
  const [ink, setInk] = useState(INKS[0].value);
  const [keep, setKeep] = useState(true);
  const [error, setError] = useState("");

  // Type mode
  const initialsOf = (n: string) => n.split(/\s+/).filter(Boolean).map((w) => w[0]!.toUpperCase()).join("").slice(0, 3);
  const [typed, setTyped] = useState(kind === "initials" ? initialsOf(name) : name);
  const [font, setFont] = useState(FONTS[1].family);

  // Draw mode
  const drawRef = useRef<HTMLCanvasElement>(null);
  const [hasInk, setHasInk] = useState(false);
  const last = useRef<{ x: number; y: number } | null>(null);
  const mid = useRef<{ x: number; y: number } | null>(null);

  // Photo mode
  const [photo, setPhoto] = useState<HTMLImageElement | null>(null);
  const [level, setLevel] = useState(55);
  const previewRef = useRef<HTMLCanvasElement>(null);

  // Close with Escape; keep the page behind from scrolling.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  // When switching between signature and initials, refill the typed text.
  useEffect(() => {
    setTyped(what === "initials" ? initialsOf(name) : name);
  }, [what, name]);

  // ------------------------------------------------------------ draw

  /** Size the canvas for the screen's pixel density whenever draw mode opens. */
  useEffect(() => {
    if (mode !== "draw") return;
    const c = drawRef.current;
    if (!c) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    c.width = Math.round(c.clientWidth * dpr);
    c.height = Math.round(c.clientHeight * dpr);
    const ctx = c.getContext("2d")!;
    ctx.scale(dpr, dpr);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    setHasInk(false);
  }, [mode]);

  const pos = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  function penDown(e: React.PointerEvent<HTMLCanvasElement>) {
    e.currentTarget.setPointerCapture(e.pointerId);
    last.current = pos(e);
    mid.current = pos(e);
    // A single tap still leaves a dot.
    const ctx = e.currentTarget.getContext("2d")!;
    ctx.fillStyle = ink;
    ctx.beginPath();
    ctx.arc(last.current.x, last.current.y, 1.4, 0, Math.PI * 2);
    ctx.fill();
    setHasInk(true);
  }

  function penMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!last.current || !mid.current) return;
    const p = pos(e);
    const ctx = e.currentTarget.getContext("2d")!;
    // Smooth curve through the midpoints; faster strokes are a little thinner, like real ink.
    const speed = Math.hypot(p.x - last.current.x, p.y - last.current.y);
    ctx.lineWidth = Math.max(1.6, 3.4 - speed * 0.06);
    ctx.strokeStyle = ink;
    const m = { x: (last.current.x + p.x) / 2, y: (last.current.y + p.y) / 2 };
    ctx.beginPath();
    ctx.moveTo(mid.current.x, mid.current.y);
    ctx.quadraticCurveTo(last.current.x, last.current.y, m.x, m.y);
    ctx.stroke();
    last.current = p;
    mid.current = m;
  }

  const penUp = () => {
    last.current = null;
    mid.current = null;
  };

  function clearDrawing() {
    const c = drawRef.current;
    if (!c) return;
    c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
    setHasInk(false);
  }

  // ------------------------------------------------------------ photo preview

  useEffect(() => {
    if (mode !== "photo" || !photo || !previewRef.current) return;
    const cleaned = cleanPhoto(photo, level, ink);
    const c = previewRef.current;
    c.width = cleaned.width;
    c.height = cleaned.height;
    const ctx = c.getContext("2d")!;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(cleaned, 0, 0);
  }, [mode, photo, level, ink]);

  function pickPhoto(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith("image/")) return setError("Choose a photo (JPG or PNG).");
    setError("");
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => setPhoto(img);
    img.onerror = () => setError("Couldn't read that photo.");
    img.src = url;
  }

  // ------------------------------------------------------------ finish

  async function finish() {
    setError("");
    let png = "";

    if (mode === "draw") {
      if (!hasInk || !drawRef.current) return setError("Draw your signature in the box first.");
      png = trimToPng(drawRef.current);
    }

    if (mode === "type") {
      const text = typed.trim();
      if (!text) return setError("Type your name first.");
      await document.fonts.load(`64px "${font}"`).catch(() => undefined);
      const c = document.createElement("canvas");
      const ctx = c.getContext("2d")!;
      ctx.font = `120px "${font}"`;
      c.width = Math.ceil(ctx.measureText(text).width + 80);
      c.height = 220;
      ctx.font = `120px "${font}"`; // resizing a canvas resets its settings
      ctx.fillStyle = ink;
      ctx.textBaseline = "middle";
      ctx.fillText(text, 40, 115);
      png = trimToPng(c);
    }

    if (mode === "photo") {
      if (!photo) return setError("Choose a photo of your signature first.");
      png = trimToPng(cleanPhoto(photo, level, ink));
      if (!png) return setError("Nothing was left after cleaning up. Lower the clean-up level.");
    }

    if (!png) return setError("That came out empty. Try again.");
    onDone(what, png, keep);
  }

  // ================================================================ render

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4" onClick={onClose}>
      {/* Handwriting fonts for "Type". React hoists this into <head>. */}
      <link rel="stylesheet" href={FONT_LINK} precedence="default" />

      <div
        role="dialog"
        aria-modal="true"
        aria-label={what === "initials" ? "Create your initials" : "Create your signature"}
        onClick={(e) => e.stopPropagation()}
        className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-surface p-5 shadow-2xl sm:rounded-3xl"
      >
        <div className="flex items-center justify-between">
          {/* Signature / Initials */}
          <div className="inline-flex rounded-xl bg-slate-100 p-1 text-sm">
            {(["signature", "initials"] as const).map((k) => (
              <button key={k} type="button" onClick={() => setWhat(k)} className={`rounded-lg px-3 py-1.5 font-medium transition ${what === k ? "bg-surface text-slate-900 shadow-sm" : "text-slate-600"}`}>
                {k === "signature" ? "Signature" : "Initials"}
              </button>
            ))}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900">
            <Icon name="x" className="h-5 w-5" />
          </button>
        </div>

        {/* Draw / Type / Photo */}
        <div className="mt-4 grid grid-cols-3 gap-1 border-b border-slate-200 text-sm">
          {([
            ["draw", "Draw"],
            ["type", "Type"],
            ["photo", "Photo"],
          ] as const).map(([m, label]) => (
            <button key={m} type="button" onClick={() => setMode(m)} className={`-mb-px border-b-2 pb-2 font-medium transition ${mode === m ? "border-slate-900 text-slate-900" : "border-transparent text-slate-500 hover:text-slate-800"}`}>
              {label}
            </button>
          ))}
        </div>

        <div className="mt-4">
          {mode === "draw" && (
            <div>
              <div className="relative">
                <canvas
                  ref={drawRef}
                  onPointerDown={penDown}
                  onPointerMove={penMove}
                  onPointerUp={penUp}
                  onPointerCancel={penUp}
                  className="h-48 w-full touch-none rounded-2xl border border-slate-200 bg-white"
                />
                {/* Signing line */}
                <span className="pointer-events-none absolute right-6 bottom-12 left-6 border-b border-dashed border-slate-300" aria-hidden="true" />
                {!hasInk && <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-slate-400">Sign here</span>}
              </div>
              <div className="mt-2 flex justify-end">
                <button type="button" onClick={clearDrawing} className="text-sm text-slate-500 hover:text-slate-900">Clear</button>
              </div>
            </div>
          )}

          {mode === "type" && (
            <div>
              <input value={typed} onChange={(e) => setTyped(e.target.value.slice(0, 40))} placeholder={what === "initials" ? "Your initials" : "Your full name"} className="input" />
              <div className="mt-3 grid grid-cols-2 gap-2">
                {FONTS.map((f) => (
                  <button
                    key={f.family}
                    type="button"
                    onClick={() => setFont(f.family)}
                    className={`flex h-16 items-center justify-center overflow-hidden rounded-xl border bg-white px-2 transition ${font === f.family ? "border-slate-900 ring-2 ring-slate-900/15" : "border-slate-200 hover:border-slate-400"}`}
                    style={{ fontFamily: `"${f.family}", cursive`, color: ink, fontSize: f.family === "Homemade Apple" ? 17 : 26 }}
                  >
                    <span className="truncate">{typed || "Your name"}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {mode === "photo" && (
            <div>
              {!photo ? (
                <label className="flex h-48 cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-slate-300 bg-white text-center text-sm text-slate-600 hover:border-slate-500">
                  <Icon name="camera" className="h-6 w-6 text-slate-900" />
                  <b className="text-slate-900">Choose or take a photo</b>
                  Sign on white paper, then snap it
                  <input type="file" accept="image/*" className="hidden" onChange={(e) => pickPhoto(e.target.files?.[0])} />
                </label>
              ) : (
                <>
                  {/* Checkerboard behind the preview shows what turned transparent. */}
                  <div className="flex h-48 items-center justify-center rounded-2xl border border-slate-200 bg-[length:16px_16px] p-3 [background-image:repeating-conic-gradient(#f1f1f3_0_25%,#fff_0_50%)]">
                    <canvas ref={previewRef} className="max-h-full max-w-full" />
                  </div>
                  <label className="mt-3 flex items-center gap-3 text-sm text-slate-600">
                    Clean up
                    <input type="range" min={0} max={110} value={level} onChange={(e) => setLevel(Number(e.target.value))} className="flex-1 accent-[#111113]" />
                  </label>
                  <button type="button" onClick={() => setPhoto(null)} className="mt-1 text-sm text-slate-500 hover:text-slate-900">Choose another photo</button>
                </>
              )}
            </div>
          )}
        </div>

        {/* Ink colour */}
        <div className="mt-4 flex items-center gap-2 text-sm text-slate-600">
          Ink
          {INKS.map((c) => (
            <button
              key={c.value}
              type="button"
              aria-label={c.name}
              onClick={() => setInk(c.value)}
              className={`h-7 w-7 rounded-full border-2 transition ${ink === c.value ? "border-slate-400 ring-2 ring-slate-900/20" : "border-white"}`}
              style={{ background: c.value }}
            />
          ))}
        </div>

        {signedIn ? (
          <label className="mt-4 flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} className="h-4 w-4 accent-[#111113]" />
            Save for next time
          </label>
        ) : (
          <p className="mt-4 text-sm text-slate-500">Sign in to save it for next time. For now it stays on this page.</p>
        )}

        {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="btn-secondary">Cancel</button>
          <button type="button" onClick={finish} className="btn-primary">Use it</button>
        </div>
      </div>
    </div>
  );
}
