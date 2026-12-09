"use client";

import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from "pdfjs-dist";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";

if (typeof window !== "undefined") {
  GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
}

// One loaded document per URL, shared by every page, thumbnail and text lookup on screen,
// so showing all pages of a document downloads and parses it once.
const documentCache = new Map<string, { promise: Promise<PDFDocumentProxy>; users: number; doc?: PDFDocumentProxy }>();

function acquireDocument(src: string) {
  let entry = documentCache.get(src);
  if (!entry) {
    const task = getDocument({ url: src, withCredentials: true });
    const created: { promise: Promise<PDFDocumentProxy>; users: number; doc?: PDFDocumentProxy } = {
      promise: task.promise.then((doc) => {
        created.doc = doc;
        return doc;
      }),
      users: 0,
    };
    created.promise.catch(() => documentCache.delete(src));
    documentCache.set(src, created);
    entry = created;
  }
  entry.users += 1;
  return entry.promise;
}

function releaseDocument(src: string) {
  const entry = documentCache.get(src);
  if (!entry) return;
  entry.users -= 1;
  if (entry.users <= 0) {
    documentCache.delete(src);
    void entry.doc?.cleanup();
    void entry.doc?.loadingTask?.destroy();
  }
}

export type PdfPageSize = { width: number; height: number };

/** Loads a PDF once and reports every page's size in points. */
export function usePdfDocument(src: string) {
  const [state, setState] = useState<{ src: string; doc: PDFDocumentProxy | null; sizes: PdfPageSize[]; error: string | null }>({
    src,
    doc: null,
    sizes: [],
    error: null,
  });

  useEffect(() => {
    let cancelled = false;
    acquireDocument(src)
      .then(async (doc) => {
        const sizes: PdfPageSize[] = [];
        for (let index = 1; index <= doc.numPages; index += 1) {
          const viewport = (await doc.getPage(index)).getViewport({ scale: 1 });
          sizes.push({ width: viewport.width, height: viewport.height });
        }
        if (!cancelled) setState({ src, doc, sizes, error: null });
      })
      .catch((caught) => {
        if (!cancelled) setState({ src, doc: null, sizes: [], error: caught instanceof Error ? caught.message : "Unable to load PDF" });
      });
    return () => {
      cancelled = true;
      releaseDocument(src);
    };
  }, [src]);

  const current = state.src === src ? state : { src, doc: null, sizes: [], error: null };
  return { doc: current.doc, pageCount: current.doc?.numPages ?? 0, sizes: current.sizes, error: current.error, loading: !current.doc && !current.error };
}

/** Draws one page onto a canvas at the given CSS width. */
function PageCanvas({ doc, page, width, className }: { doc: PDFDocumentProxy; page: number; width: number; className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    let task: RenderTask | null = null;
    void doc
      .getPage(page)
      .then(async (pdfPage) => {
        if (cancelled) return;
        const base = pdfPage.getViewport({ scale: 1 });
        const scale = width / base.width;
        const viewport = pdfPage.getViewport({ scale: scale * (window.devicePixelRatio || 1) });
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const context = canvas.getContext("2d");
        if (!context) return;
        task = pdfPage.render({ canvasContext: context, canvas, viewport });
        await task.promise;
      })
      .catch((caught) => {
        if (!cancelled && !(caught instanceof Error && caught.name === "RenderingCancelledException")) setFailed(true);
      });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, page, width]);

  return (
    <>
      <canvas ref={canvasRef} className={cn("absolute inset-0 block h-full w-full", className)} />
      {failed ? <div className="absolute inset-0 grid place-items-center text-xs text-destructive">Unable to render page</div> : null}
    </>
  );
}

export type PdfPagesHandle = {
  /** Scrolls a page (and optionally a point on it, in % of the page) into view. */
  scrollToPage: (page: number, options?: { yPercent?: number; behavior?: ScrollBehavior }) => void;
};

/**
 * Every page of a document stacked vertically, like DocuSign. Pages render only when near
 * the viewport, so long documents stay fast. `renderOverlay` draws fields on top of a page
 * using percentage coordinates; `onPageInView` reports the page most visible in the scroller.
 */
export const PdfPages = forwardRef<
  PdfPagesHandle,
  {
    src: string;
    width: number;
    scrollRoot?: HTMLElement | null;
    gap?: number;
    renderOverlay?: (page: number) => ReactNode;
    onPageInView?: (page: number) => void;
    onDocumentLoad?: (info: { pageCount: number }) => void;
    className?: string;
  }
>(function PdfPages({ src, width, scrollRoot, gap = 24, renderOverlay, onPageInView, onDocumentLoad, className }, ref) {
  const { doc, sizes, error, loading } = usePdfDocument(src);
  const pageRefs = useRef(new Map<number, HTMLDivElement>());
  const [nearPages, setNearPages] = useState<Set<number>>(() => new Set([1]));
  const onLoadRef = useRef(onDocumentLoad);
  const onInViewRef = useRef(onPageInView);
  useEffect(() => {
    onLoadRef.current = onDocumentLoad;
    onInViewRef.current = onPageInView;
  });

  useEffect(() => {
    if (doc) onLoadRef.current?.({ pageCount: doc.numPages });
  }, [doc]);

  useEffect(() => {
    if (!doc) return;
    const observer = new IntersectionObserver(
      (entries) => {
        setNearPages((current) => {
          const next = new Set(current);
          for (const entry of entries) {
            const page = Number((entry.target as HTMLElement).dataset.pdfPage);
            if (entry.isIntersecting) next.add(page);
          }
          return next.size === current.size ? current : next;
        });
      },
      { root: scrollRoot ?? null, rootMargin: "600px 0px", threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    for (const element of pageRefs.current.values()) observer.observe(element);
    return () => observer.disconnect();
  }, [doc, scrollRoot, sizes.length]);

  // The page "in view" is the one crossing a line a third of the way down the scroller.
  // (Intersection ratios can't decide this: with the pre-render margin several pages read as fully visible.)
  useEffect(() => {
    if (!doc) return;
    const target: HTMLElement | Window = scrollRoot ?? window;
    let frame = 0;
    let last = 0;
    const measure = () => {
      frame = 0;
      const rootTop = scrollRoot ? scrollRoot.getBoundingClientRect().top : 0;
      const rootHeight = scrollRoot ? scrollRoot.clientHeight : window.innerHeight;
      const line = rootTop + rootHeight / 3;
      let current = 0;
      for (const [page, element] of pageRefs.current) {
        const rect = element.getBoundingClientRect();
        if (rect.top <= line && (current === 0 || page > current)) current = page;
      }
      current = current || 1;
      if (current !== last) {
        last = current;
        onInViewRef.current?.(current);
      }
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(measure);
    };
    measure();
    target.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      target.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [doc, scrollRoot, sizes.length, width]);

  useImperativeHandle(ref, () => ({
    scrollToPage: (page, options) => {
      const element = pageRefs.current.get(page);
      if (!element) return;
      const root = scrollRoot ?? null;
      const offset = options?.yPercent !== undefined ? (element.offsetHeight * options.yPercent) / 100 : 0;
      if (root) {
        const top = element.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop + offset - (offset ? root.clientHeight / 3 : 16);
        root.scrollTo({ top: Math.max(0, top), behavior: options?.behavior ?? "smooth" });
      } else {
        element.scrollIntoView({ behavior: options?.behavior ?? "smooth", block: "start" });
      }
    },
  }));

  if (error) {
    return <div className="grid min-h-60 place-items-center rounded-lg border bg-white p-6 text-sm text-destructive">{error}</div>;
  }
  if (loading || !doc) {
    return <div className="animate-pulse rounded-lg border bg-white shadow-xl" style={{ width, height: Math.round(width * 1.294) }} />;
  }

  return (
    <div className={cn("flex flex-col items-center", className)} style={{ gap }}>
      {sizes.map((size, index) => {
        const page = index + 1;
        const height = (size.height / size.width) * width;
        return (
          <div
            key={page}
            data-pdf-page={page}
            ref={(element) => {
              if (element) pageRefs.current.set(page, element);
              else pageRefs.current.delete(page);
            }}
            className="relative shrink-0 overflow-hidden rounded-lg border bg-white shadow-xl"
            style={{ width, height }}
          >
            {nearPages.has(page) ? <PageCanvas doc={doc} page={page} width={width} /> : null}
            <div className="absolute inset-0">{renderOverlay?.(page)}</div>
            <span className="pointer-events-none absolute bottom-1.5 right-2 rounded bg-black/40 px-1.5 py-0.5 text-[10px] font-medium text-white">
              {page} / {sizes.length}
            </span>
          </div>
        );
      })}
    </div>
  );
});

/** A rail of small page previews; `badge` can show e.g. how many fields a page has. */
export function PdfThumbnails({
  src,
  currentPage,
  onSelect,
  badge,
  width = 92,
  className,
}: {
  src: string;
  currentPage: number;
  onSelect: (page: number) => void;
  badge?: (page: number) => ReactNode;
  width?: number;
  className?: string;
}) {
  const { doc, sizes } = usePdfDocument(src);
  if (!doc) {
    return <div className={cn("space-y-3", className)}>{[0, 1, 2].map((key) => <div key={key} className="animate-pulse rounded border bg-muted" style={{ width, height: width * 1.3 }} />)}</div>;
  }
  return (
    <div className={cn("flex flex-col items-center gap-3", className)}>
      {sizes.map((size, index) => {
        const page = index + 1;
        const active = page === currentPage;
        return (
          <button
            key={page}
            type="button"
            onClick={() => onSelect(page)}
            aria-label={`Go to page ${page}`}
            aria-current={active ? "page" : undefined}
            className="group flex flex-col items-center gap-1"
          >
            <span
              className={cn(
                "relative block overflow-hidden rounded border bg-white shadow-sm transition",
                active ? "ring-2 ring-primary ring-offset-1" : "opacity-80 group-hover:opacity-100",
              )}
              style={{ width, height: (size.height / size.width) * width }}
            >
              <PageCanvas doc={doc} page={page} width={width} />
              {badge ? <span className="absolute right-1 top-1">{badge(page)}</span> : null}
            </span>
            <span className={cn("text-[10px] tabular-nums", active ? "font-semibold text-foreground" : "text-muted-foreground")}>{page}</span>
          </button>
        );
      })}
    </div>
  );
}

export type PdfTextItem = { text: string; x: number; y: number; width: number; height: number };

/**
 * The text on a page with positions in % of the page (top-left origin), for things like
 * naming a field after the label printed next to it ("Home address:").
 */
export async function getPdfPageText(src: string, page: number): Promise<PdfTextItem[]> {
  const doc = await acquireDocument(src);
  try {
    const pdfPage = await doc.getPage(page);
    const viewport = pdfPage.getViewport({ scale: 1 });
    const content = await pdfPage.getTextContent();
    const items: PdfTextItem[] = [];
    for (const raw of content.items) {
      if (!("str" in raw) || !raw.str.trim()) continue;
      const [, , , , e, f] = raw.transform as number[];
      const height = raw.height || Math.abs((raw.transform as number[])[3]) || 10;
      const [x, yBaseline] = viewport.convertToViewportPoint(e, f);
      items.push({
        text: raw.str,
        x: (x / viewport.width) * 100,
        y: ((yBaseline - height) / viewport.height) * 100,
        width: (raw.width / viewport.width) * 100,
        height: (height / viewport.height) * 100,
      });
    }
    return items;
  } finally {
    releaseDocument(src);
  }
}

/**
 * Best label for a field from nearby printed text: the closest text ending to the left on the
 * same line ("Home address: ____"), else the closest text just above it. Trailing colons and
 * underscores are dropped. Returns null when nothing sensible is near.
 */
export function suggestFieldLabel(items: PdfTextItem[], field: { x: number; y: number; width: number; height: number }): string | null {
  const clean = (text: string) => text.replace(/[_.…]{2,}/g, " ").replace(/\s+/g, " ").replace(/[:*\s]+$/, "").trim();
  const midY = field.y + field.height / 2;
  let best: { label: string; score: number } | null = null;
  for (const item of items) {
    const label = clean(item.text);
    if (label.length < 2 || label.length > 60 || !/[a-z]/i.test(label)) continue;
    const itemMid = item.y + item.height / 2;
    const right = item.x + item.width;
    // Same line, to the left of the field.
    if (Math.abs(itemMid - midY) <= Math.max(item.height, field.height) * 0.9 && right <= field.x + 2 && field.x - right < 35) {
      const score = field.x - right + Math.abs(itemMid - midY) * 2;
      if (!best || score < best.score) best = { label, score };
      continue;
    }
    // Directly above, overlapping horizontally.
    const gapAbove = field.y - (item.y + item.height);
    if (gapAbove >= -0.5 && gapAbove < 3 && item.x < field.x + field.width && right > field.x) {
      const score = 20 + gapAbove * 4 + Math.abs(item.x - field.x) * 0.2;
      if (!best || score < best.score) best = { label, score };
    }
  }
  return best ? best.label.charAt(0).toUpperCase() + best.label.slice(1) : null;
}
