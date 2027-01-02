"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Document, Page, pdfjs } from "react-pdf";
import "react-pdf/dist/Page/TextLayer.css";
import { locate, pageText, paint, steadySelection, type Place } from "@/lib/highlight";
import { toBlob } from "@/lib/photo";

pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();

// Character maps, fonts and image decoders that many real PDFs need. next.config.ts copies them from pdfjs-dist.
const OPTIONS = {
  cMapUrl: "/pdfjs/cmaps/",
  standardFontDataUrl: "/pdfjs/standard_fonts/",
  wasmUrl: "/pdfjs/wasm/",
  iccUrl: "/pdfjs/iccs/",
};

/** One page as a picture, sharper than the page on a small screen. */
export async function pagePicture(file: Blob, number: number): Promise<Blob> {
  const loading = pdfjs.getDocument({ data: await file.arrayBuffer(), ...OPTIONS });
  try {
    const page = await (await loading.promise).getPage(number);
    const size = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: 2000 / Math.max(size.width, size.height) });
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [Math.round(viewport.width), Math.round(viewport.height)];
    await page.render({ canvas, viewport }).promise;
    return await toBlob(canvas);
  } finally {
    await loading.destroy();
  }
}

const Status = ({ children }: { children: React.ReactNode }) => (
  <p role="status" className="p-10 text-center text-sm text-muted">
    {children}
  </p>
);

export default function PdfPage({
  file,
  page,
  width,
  target,
  highlights,
  onPageCount,
  onTargetChecked,
}: {
  file: Blob;
  page: number;
  width: number;
  /** The passage the student came to see. */
  target: Place | null;
  /** Their own saved highlights on this page. */
  highlights: Place[];
  onPageCount: (count: number) => void;
  onTargetChecked: (found: boolean) => void;
}) {
  const [text, setText] = useState<{ page: number; items: readonly unknown[] }>({ page: 0, items: [] });
  const content = useMemo(() => pageText(text.page === page ? text.items : []), [text, page]);
  const layers = useMemo(
    () => [
      { name: "target", ranges: target ? locate(content, target) : [] },
      { name: "saved", ranges: highlights.flatMap((h) => locate(content, h)) },
    ],
    [content, target, highlights],
  );
  useEffect(steadySelection, []);
  const found = layers[0]!.ranges.length > 0;
  useEffect(() => {
    if (target && text.page === page) onTargetChecked(found); // also when the target changes on an open page
  }, [target, text, page, found, onTargetChecked]);
  const render = useCallback(
    ({ str, itemIndex }: { str: string; itemIndex: number }) => paint(str, content.items.get(itemIndex) ?? 0, layers),
    [content, layers],
  );
  const shown = useRef<Place | null>(null);
  // react-pdf rebuilds the text when this function changes, which clears the selection. So it must stay the same.
  const showTarget = useCallback(() => {
    const mark = document.querySelector(".pdf-page mark.target");
    if (!mark || shown.current === target) return; // saving a highlight redraws the text, but must not scroll
    shown.current = target;
    mark.scrollIntoView({ block: "center" });
  }, [target]);
  return (
    <Document
      file={file}
      options={OPTIONS}
      suspense={false}
      onLoadSuccess={(pdf) => onPageCount(pdf.numPages)}
      loading={<Status>Opening document</Status>}
      error={<Status>This document could not be displayed.</Status>}
    >
      <Page
        key={page}
        pageNumber={page}
        width={width}
        className="pdf-page shadow-raised"
        renderAnnotationLayer={false}
        customTextRenderer={render}
        onGetTextSuccess={({ items }) => setText({ page, items })}
        onRenderTextLayerSuccess={showTarget}
        loading={<Status>Loading page {page}</Status>}
        error={<Status>Page {page} could not be displayed.</Status>}
      />
    </Document>
  );
}
