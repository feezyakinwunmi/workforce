"use client";

/**
 * Workbase Sign: the whole signing tool (7 Dec 2026).
 *
 * How it works, all inside the browser (the document is never uploaded):
 *
 *   1. Open      a PDF, or a photo of a document (turned into a one-page PDF with pdf-lib).
 *   2. Show      every page is drawn to a picture with pdf.js (worker file: /pdf.worker.min.mjs).
 *   3. Place     pick Signature / Initials / Date / Name / Text, then tap the page where it goes.
 *                Items can be dragged, resized (corner handle) and removed.
 *   4. Download  pdf-lib writes each item into the original PDF at the same spot and the browser
 *                saves "<name>-signed.pdf".
 *
 * Positions are kept in PDF points of the page AS SHOWN (pdf.js viewport at scale 1, which
 * already includes the page's rotation and crop box). At download, viewport.convertToPdfPoint()
 * turns the item's bottom-left corner back into real PDF coordinates, and the item is drawn
 * rotated by the page rotation so it still looks upright. That makes rotated scans work too.
 *
 * Signatures are made in <SignatureMaker> (draw / type / upload a photo). Signed-in people can
 * save them (server action saveSignature → table sign_signatures, owner only); others keep them
 * for this visit only.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { PDFPageProxy, PageViewport } from "pdfjs-dist";
import { Icon } from "@/components/icons";
import { deleteSignature, saveSignature, type SavedSignature } from "./actions";
import { SignatureMaker } from "./maker";

// ------------------------------------------------------------------ types

/** One rendered page: the picture, its size in points, and the viewport for converting back. */
type PageInfo = { url: string; w: number; h: number; rotation: number; viewport: PageViewport };

/** Something placed on a page. x, y, w, h are in points of the page as shown (top-left origin). */
type Item = {
  id: string;
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
} & ({ type: "image"; src: string; ratio: number } | { type: "text"; text: string });

/** What tapping a page will place next. */
type Armed = { kind: "image"; src: string; ratio: number; width: number } | { kind: "text"; text: string } | null;

/** A signature or initials available in this visit (saved ones carry their database id). */
type Pen = { id: string; kind: "signature" | "initials"; image: string; saved: boolean };

const uid = () => Math.random().toString(36).slice(2, 10);
const today = () => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(new Date());

/** Size of a picture from its data URL, so placed signatures keep their shape. */
function imageRatio(src: string) {
  return new Promise<number>((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img.naturalWidth / Math.max(1, img.naturalHeight));
    img.onerror = () => resolve(3);
    img.src = src;
  });
}

// ------------------------------------------------------------------ PDF helpers (loaded on demand)

/** pdf.js, loaded only when a document is opened (it is large). */
async function loadPdfJs() {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
  return pdfjs;
}

/** A photo of a document becomes a one-page PDF, the photo filling an A4-wide page. */
async function imageToPdf(file: File): Promise<Uint8Array> {
  const { PDFDocument } = await import("pdf-lib");
  // Draw through a canvas so any picture type (WebP, HEIC where supported) becomes a JPEG,
  // shrunk to at most 2200 px so huge phone photos stay quick.
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 2200 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const jpeg = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), "image/jpeg", 0.9));

  const doc = await PDFDocument.create();
  const img = await doc.embedJpg(await jpeg.arrayBuffer());
  const pageW = 595.28; // A4 width in points
  const pageH = (img.height / img.width) * pageW;
  doc.addPage([pageW, pageH]).drawImage(img, { x: 0, y: 0, width: pageW, height: pageH });
  return doc.save();
}

// ================================================================== component

export function Signer({ signedIn, name, initialSaved, loginHref }: { signedIn: boolean; name: string; initialSaved: SavedSignature[]; loginHref: string }) {
  // ---- document
  const [fileName, setFileName] = useState("");
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [pages, setPages] = useState<PageInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // ---- placing
  const [items, setItems] = useState<Item[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [armed, setArmed] = useState<Armed>(null);
  const [pens, setPens] = useState<Pen[]>(initialSaved.map((s) => ({ ...s, saved: true })));
  const [maker, setMaker] = useState<null | "signature" | "initials">(null);
  const [saving, setSaving] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);

  // ------------------------------------------------------------ open a document

  const open = useCallback(async (file: File) => {
    setError("");
    const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
    const isImage = file.type.startsWith("image/");
    if (!isPdf && !isImage) return setError("Open a PDF, or a photo of the document.");
    if (file.size > 40 * 1024 * 1024) return setError("That file is over 40 MB. Try a smaller one.");

    setLoading(true);
    try {
      const data = isPdf ? new Uint8Array(await file.arrayBuffer()) : await imageToPdf(file);
      const pdfjs = await loadPdfJs();
      // pdf.js takes ownership of the buffer it is given, so hand it a copy and keep ours.
      const doc = await pdfjs.getDocument({ data: data.slice() }).promise;
      if (doc.numPages > 60) throw new Error("That document has more than 60 pages. Split it and sign the part you need.");

      // Draw each page at about 1200 px wide (sharp on phones, light on memory).
      const out: PageInfo[] = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const page: PDFPageProxy = await doc.getPage(i);
        const viewport = page.getViewport({ scale: 1 });
        const scale = Math.min(2.2, 1200 / viewport.width);
        const view = page.getViewport({ scale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.floor(view.width);
        canvas.height = Math.floor(view.height);
        await page.render({ canvasContext: canvas.getContext("2d")!, viewport: view }).promise;
        const blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), "image/jpeg", 0.85));
        out.push({ url: URL.createObjectURL(blob), w: viewport.width, h: viewport.height, rotation: viewport.rotation, viewport });
      }

      pages.forEach((p) => URL.revokeObjectURL(p.url));
      setBytes(data);
      setPages(out);
      setItems([]);
      setSelected(null);
      setFileName(file.name.replace(/\.[^.]+$/, "") || "document");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      setError(/password/i.test(msg) ? "This PDF is locked with a password. Unlock it first, then open it here." : msg || "Couldn't open that file.");
    } finally {
      setLoading(false);
    }
  }, [pages]);

  // ------------------------------------------------------------ toolbar actions

  /** Pick a signature/initials to place (or open the maker when there is none yet). */
  async function arm(kind: "signature" | "initials", pen?: Pen) {
    const chosen = pen ?? pens.find((p) => p.kind === kind);
    if (!chosen) return setMaker(kind);
    const ratio = await imageRatio(chosen.image);
    setArmed({ kind: "image", src: chosen.image, ratio, width: kind === "initials" ? 70 : 150 });
    setSelected(null);
  }

  function armText(text: string) {
    setArmed({ kind: "text", text });
    setSelected(null);
  }

  /** A new signature from the maker: keep it (and save it when signed in and asked), then arm it. */
  async function onMade(kind: "signature" | "initials", image: string, keep: boolean) {
    setMaker(null);
    let pen: Pen = { id: uid(), kind, image, saved: false };
    if (keep && signedIn) {
      setSaving(true);
      const res = await saveSignature(kind, image);
      setSaving(false);
      if (res.ok) pen = { ...res.saved, saved: true };
      else setError(res.error);
    }
    setPens((p) => [pen, ...p]);
    void arm(kind, pen);
  }

  async function forget(pen: Pen) {
    setPens((p) => p.filter((x) => x.id !== pen.id));
    if (pen.saved) await deleteSignature(pen.id);
  }

  /** Tap on a page while something is armed → place it centred on the tap. */
  function placeAt(pageIndex: number, e: React.MouseEvent<HTMLDivElement>) {
    if (!armed) {
      setSelected(null);
      return;
    }
    const box = e.currentTarget.getBoundingClientRect();
    const page = pages[pageIndex];
    const k = page.w / box.width; // points per screen pixel
    const px = (e.clientX - box.left) * k;
    const py = (e.clientY - box.top) * k;

    const item: Item =
      armed.kind === "image"
        ? { id: uid(), page: pageIndex, type: "image", src: armed.src, ratio: armed.ratio, w: armed.width, h: armed.width / armed.ratio, x: 0, y: 0 }
        : { id: uid(), page: pageIndex, type: "text", text: armed.text, w: Math.max(60, armed.text.length * 6.4 + 12), h: 18, x: 0, y: 0 };
    item.x = Math.min(Math.max(0, px - item.w / 2), page.w - item.w);
    item.y = Math.min(Math.max(0, py - item.h / 2), page.h - item.h);

    setItems((list) => [...list, item]);
    setSelected(item.id);
    setArmed(null);
  }

  const update = (id: string, patch: Partial<Item>) => setItems((list) => list.map((it) => (it.id === id ? ({ ...it, ...patch } as Item) : it)));
  const remove = (id: string) => setItems((list) => list.filter((it) => it.id !== id));

  // Delete / Backspace removes the selected item (unless typing in a text box).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!selected) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key === "Delete" || e.key === "Backspace") {
        remove(selected);
        setSelected(null);
      }
      if (e.key === "Escape") setSelected(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected]);

  // ------------------------------------------------------------ download

  async function download() {
    if (!bytes) return;
    setSaving(true);
    setError("");
    try {
      const { PDFDocument, StandardFonts, degrees, rgb } = await import("pdf-lib");
      const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const docPages = doc.getPages();
      const embedded = new Map<string, Awaited<ReturnType<typeof doc.embedPng>>>();

      for (const it of items) {
        const info = pages[it.page];
        const page = docPages[it.page];
        if (!info || !page) continue;
        const rotate = degrees(info.rotation);

        if (it.type === "image") {
          // Same signature placed many times → embedded once.
          let png = embedded.get(it.src);
          if (!png) {
            png = await doc.embedPng(it.src);
            embedded.set(it.src, png);
          }
          // The item's bottom-left corner (as shown) in real PDF coordinates.
          const [x, y] = info.viewport.convertToPdfPoint(it.x, it.y + it.h);
          page.drawImage(png, { x, y, width: it.w, height: it.h, rotate });
        } else {
          const size = it.h * 0.72;
          const text = it.text.replace(/[^\x20-\x7e -ÿ]/g, ""); // Helvetica covers Latin-1 only
          const [x, y] = info.viewport.convertToPdfPoint(it.x + 2, it.y + it.h - it.h * 0.24);
          page.drawText(text, { x, y, size, font, color: rgb(0.07, 0.07, 0.09), rotate });
        }
      }

      const out = await doc.save();
      const blob = new Blob([out as BlobPart], { type: "application/pdf" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${fileName}-signed.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch (e) {
      setError(e instanceof Error && /encrypt/i.test(e.message) ? "This PDF is protected against changes, so it can't be signed here." : "Couldn't create the signed PDF. Try again.");
    } finally {
      setSaving(false);
    }
  }

  function reset() {
    pages.forEach((p) => URL.revokeObjectURL(p.url));
    setPages([]);
    setBytes(null);
    setItems([]);
    setArmed(null);
    setSelected(null);
  }

  // ================================================================ render

  const fileInput = (
    <input
      ref={inputRef}
      type="file"
      accept="application/pdf,.pdf,image/*"
      className="hidden"
      onChange={(e) => {
        const f = e.target.files?.[0];
        if (f) void open(f);
        e.target.value = "";
      }}
    />
  );

  // ---------------------------------------------------------------- start screen
  if (!pages.length) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
        {fileInput}
        <h1 className="text-center font-display text-3xl font-bold tracking-tight text-slate-900 sm:text-5xl">Sign any document in seconds</h1>
        <p className="mx-auto mt-3 max-w-xl text-center text-slate-600">Add your signature, initials or the date, then download. Free, and your document never leaves your device.</p>

        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const f = e.dataTransfer.files?.[0];
            if (f) void open(f);
          }}
          disabled={loading}
          className="group mt-8 flex w-full flex-col items-center gap-3 rounded-3xl border-2 border-dashed border-slate-300 bg-surface px-6 py-14 text-center transition hover:border-slate-500 hover:bg-slate-50"
        >
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#111113] text-white transition group-hover:-translate-y-0.5 dark:bg-white dark:text-[#111113]">
            <Icon name={loading ? "refresh" : "pencil"} className={`h-6 w-6 ${loading ? "animate-spin" : ""}`} />
          </span>
          <b className="text-lg text-slate-900">{loading ? "Opening…" : "Choose a PDF or a photo"}</b>
          <span className="text-sm text-slate-500">or drop it here</span>
        </button>
        {error && <p className="mt-4 text-center text-sm text-red-600">{error}</p>}

        <div className="mt-10 grid gap-3 sm:grid-cols-3">
          {[
            ["lock", "Private", "Signed on your phone or computer. Nothing is uploaded."],
            ["pencil", "Your way", "Draw, type, or snap a photo of your signature on paper."],
            ["download", "Instant", "Download the signed PDF straight away."],
          ].map(([icon, title, line]) => (
            <div key={title} className="rounded-2xl border border-slate-200 bg-surface p-4 transition hover:-translate-y-0.5 hover:shadow-md">
              <Icon name={icon as "lock"} className="h-5 w-5 text-slate-900" />
              <b className="mt-2 block text-slate-900">{title}</b>
              <span className="text-sm text-slate-600">{line}</span>
            </div>
          ))}
        </div>
        {!signedIn && (
          <p className="mt-6 text-center text-sm text-slate-500">
            <a href={loginHref} className="font-medium text-slate-900 underline-offset-2 hover:underline">Sign in</a> to save your signature for next time.
          </p>
        )}
        {maker && <SignatureMaker kind={maker} name={name} signedIn={signedIn} onClose={() => setMaker(null)} onDone={onMade} />}
      </div>
    );
  }

  // ---------------------------------------------------------------- editor
  const sigs = pens.filter((p) => p.kind === "signature");
  const inits = pens.filter((p) => p.kind === "initials");

  return (
    <div className="pb-24">
      {fileInput}

      {/* Toolbar: sticks to the top while scrolling through pages. */}
      <div className="sticky top-0 z-30 border-b border-slate-200 bg-surface/95 backdrop-blur">
        {/* One row: the tools scroll sideways on small phones; New + Download stay put on the right. */}
        <div className="mx-auto flex max-w-5xl items-center gap-2 px-4 py-2.5 sm:px-6">
          <div className="flex min-w-0 flex-1 gap-2 overflow-x-auto [scrollbar-width:none]">
            <ToolButton active={armed?.kind === "image" && sigs.some((p) => p.image === (armed as { src: string }).src)} onClick={() => arm("signature")} icon="pencil" label="Signature" />
            <ToolButton active={armed?.kind === "image" && inits.some((p) => p.image === (armed as { src: string }).src)} onClick={() => arm("initials")} icon="pencil" label="Initials" />
            <ToolButton active={armed?.kind === "text" && armed.text === today()} onClick={() => armText(today())} icon="calendar" label="Date" />
            {name && <ToolButton active={armed?.kind === "text" && armed.text === name} onClick={() => armText(name)} icon="user" label="Name" />}
            <ToolButton active={armed?.kind === "text" && armed.text === "Text"} onClick={() => armText("Text")} icon="note" label="Text" />
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button type="button" onClick={reset} aria-label="Start a new document" title="New document" className="btn-secondary btn-sm">
              <Icon name="refresh" className="h-4 w-4 sm:hidden" />
              <span className="hidden sm:inline">New</span>
            </button>
            <button type="button" onClick={download} disabled={saving || !items.length} className="btn-primary btn-sm inline-flex items-center gap-1.5">
              <Icon name="download" className="h-4 w-4" /> {saving ? "Working…" : "Download"}
            </button>
          </div>
        </div>

        {/* Saved signatures to switch between, plus "new". */}
        {(sigs.length > 0 || inits.length > 0) && (
          <div className="mx-auto flex max-w-5xl items-center gap-2 overflow-x-auto px-4 pb-2.5 sm:px-6">
            {pens.map((p) => (
              <span key={p.id} className="group relative shrink-0">
                <button
                  type="button"
                  onClick={() => arm(p.kind, p)}
                  title={p.kind === "initials" ? "Initials" : "Signature"}
                  className={`flex h-11 items-center rounded-xl border bg-white px-2 transition hover:border-slate-500 ${armed?.kind === "image" && armed.src === p.image ? "border-slate-900 ring-2 ring-slate-900/15" : "border-slate-200"}`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={p.image} alt={p.kind} className="h-8 w-auto max-w-[7rem] object-contain" />
                </button>
                <button
                  type="button"
                  aria-label="Remove this signature"
                  onClick={() => forget(p)}
                  className="absolute -top-1.5 -right-1.5 hidden h-5 w-5 items-center justify-center rounded-full bg-slate-900 text-white group-hover:flex"
                >
                  <Icon name="x" className="h-3 w-3" />
                </button>
              </span>
            ))}
            <button type="button" onClick={() => setMaker("signature")} className="flex h-11 shrink-0 items-center gap-1 rounded-xl border border-dashed border-slate-300 px-3 text-sm text-slate-600 hover:border-slate-500 hover:text-slate-900">
              <Icon name="plus" className="h-4 w-4" /> New
            </button>
          </div>
        )}
      </div>

      {/* Hint while something is waiting to be placed. */}
      {armed && (
        <div className="sticky top-[4.25rem] z-20 mx-auto mt-3 flex w-fit items-center gap-3 rounded-full bg-[#111113] px-4 py-2 text-sm text-white shadow-lg dark:bg-white dark:text-[#111113]">
          Tap where it should go
          <button type="button" onClick={() => setArmed(null)} className="opacity-70 hover:opacity-100">Cancel</button>
        </div>
      )}
      {error && <p className="mx-auto mt-3 max-w-3xl px-4 text-center text-sm text-red-600">{error}</p>}

      {/* Pages */}
      <div className="mx-auto mt-4 flex max-w-3xl flex-col gap-5 px-3 sm:px-6">
        {pages.map((p, i) => (
          <PageView
            key={p.url}
            page={p}
            index={i}
            count={pages.length}
            armed={Boolean(armed)}
            items={items.filter((it) => it.page === i)}
            selected={selected}
            onTap={(e) => placeAt(i, e)}
            onSelect={setSelected}
            onChange={update}
            onRemove={(id) => {
              remove(id);
              setSelected(null);
            }}
          />
        ))}
      </div>

      {maker && <SignatureMaker kind={maker} name={name} signedIn={signedIn} onClose={() => setMaker(null)} onDone={onMade} />}
    </div>
  );
}

// ================================================================== small pieces

function ToolButton({ active, onClick, icon, label }: { active: boolean; onClick: () => void; icon: "pencil" | "calendar" | "user" | "note"; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-3 py-2 text-sm font-medium transition ${
        active ? "border-slate-900 bg-slate-900 text-white dark:border-white dark:bg-white dark:text-[#111113]" : "border-slate-200 bg-surface text-slate-700 hover:border-slate-400 hover:text-slate-900"
      }`}
    >
      <Icon name={icon} className="h-4 w-4" /> {label}
    </button>
  );
}

/**
 * One page: the picture, with its items laid on top. Sizes follow the page's width on screen
 * (ResizeObserver), so a point on paper is always the same spot on screen.
 */
function PageView({
  page, index, count, armed, items, selected, onTap, onSelect, onChange, onRemove,
}: {
  page: PageInfo;
  index: number;
  count: number;
  armed: boolean;
  items: Item[];
  selected: string | null;
  onTap: (e: React.MouseEvent<HTMLDivElement>) => void;
  onSelect: (id: string | null) => void;
  onChange: (id: string, patch: Partial<Item>) => void;
  onRemove: (id: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1); // screen pixels per point

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setScale(el.clientWidth / page.w));
    ro.observe(el);
    return () => ro.disconnect();
  }, [page.w]);

  return (
    <div>
      <div
        ref={ref}
        onClick={onTap}
        className={`relative w-full overflow-hidden rounded-lg bg-white shadow-[0_2px_14px_-4px_rgba(0,0,0,0.25)] ring-1 ring-slate-200 ${armed ? "cursor-crosshair ring-2 ring-slate-900/40" : ""}`}
        style={{ aspectRatio: `${page.w} / ${page.h}` }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={page.url} alt={`Page ${index + 1}`} draggable={false} className="pointer-events-none absolute inset-0 h-full w-full select-none" />
        {items.map((it) => (
          <Placed key={it.id} item={it} scale={scale} page={page} selected={selected === it.id} onSelect={onSelect} onChange={onChange} onRemove={onRemove} />
        ))}
      </div>
      <p className="mt-1.5 text-center text-xs text-slate-500">Page {index + 1} of {count}</p>
    </div>
  );
}

/** A placed signature or text box: drag to move, corner handle to resize, × to remove. */
function Placed({
  item, scale, page, selected, onSelect, onChange, onRemove,
}: {
  item: Item;
  scale: number;
  page: PageInfo;
  selected: boolean;
  onSelect: (id: string) => void;
  onChange: (id: string, patch: Partial<Item>) => void;
  onRemove: (id: string) => void;
}) {
  const drag = useRef<null | { mode: "move" | "size"; sx: number; sy: number; x: number; y: number; w: number; h: number }>(null);

  function down(e: React.PointerEvent, mode: "move" | "size") {
    // Let the text box take clicks normally once it is selected (to type).
    if (mode === "move" && item.type === "text" && selected && (e.target as HTMLElement).tagName === "INPUT") return;
    e.stopPropagation();
    e.preventDefault();
    onSelect(item.id);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { mode, sx: e.clientX, sy: e.clientY, x: item.x, y: item.y, w: item.w, h: item.h };
  }

  function move(e: React.PointerEvent) {
    const d = drag.current;
    if (!d) return;
    const dx = (e.clientX - d.sx) / scale;
    const dy = (e.clientY - d.sy) / scale;
    if (d.mode === "move") {
      onChange(item.id, {
        x: Math.min(Math.max(0, d.x + dx), page.w - item.w),
        y: Math.min(Math.max(0, d.y + dy), page.h - item.h),
      });
    } else if (item.type === "image") {
      // Signatures keep their shape while resizing.
      const w = Math.min(Math.max(24, d.w + dx), page.w - item.x);
      onChange(item.id, { w, h: w / item.ratio });
    } else {
      onChange(item.id, {
        w: Math.min(Math.max(30, d.w + dx), page.w - item.x),
        h: Math.min(Math.max(10, d.h + dy), 80),
      });
    }
  }

  const up = () => (drag.current = null);

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => down(e, "move")}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      className={`absolute touch-none select-none ${selected ? "outline outline-2 outline-offset-2 outline-[#6a4cf5]" : "hover:outline hover:outline-1 hover:outline-slate-400"} cursor-move`}
      style={{ left: item.x * scale, top: item.y * scale, width: item.w * scale, height: item.h * scale }}
    >
      {item.type === "image" ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={item.src} alt="Signature" draggable={false} className="pointer-events-none h-full w-full object-contain" />
      ) : (
        <input
          value={item.text}
          onChange={(e) => onChange(item.id, { text: e.target.value.slice(0, 120) })}
          onFocus={() => onSelect(item.id)}
          readOnly={!selected}
          className="h-full w-full cursor-move bg-transparent px-[2px] text-[#111113] outline-none read-only:pointer-events-none focus:cursor-text"
          style={{ fontSize: item.h * 0.72 * scale, lineHeight: 1, fontFamily: "Helvetica, Arial, sans-serif" }}
        />
      )}

      {selected && (
        <>
          <button
            type="button"
            aria-label="Remove"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onRemove(item.id);
            }}
            className="absolute -top-3 -right-3 flex h-6 w-6 items-center justify-center rounded-full bg-[#111113] text-white shadow"
          >
            <Icon name="x" className="h-3.5 w-3.5" />
          </button>
          <span
            onPointerDown={(e) => down(e, "size")}
            className="absolute -right-2 -bottom-2 h-4 w-4 cursor-nwse-resize rounded-full border-2 border-white bg-[#6a4cf5] shadow"
            aria-hidden="true"
          />
        </>
      )}
    </div>
  );
}
