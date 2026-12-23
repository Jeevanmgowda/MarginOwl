"use client";

import { useCallback, useMemo, useState } from "react";
import { Document, Page, pdfjs } from "react-pdf";
import "react-pdf/dist/Page/TextLayer.css";
import { escapeHtml, matchQuote } from "@/lib/highlight";

pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();

// Character maps, fonts and image decoders that many real PDFs need. next.config.ts copies them from pdfjs-dist.
const OPTIONS = {
  cMapUrl: "/pdfjs/cmaps/",
  standardFontDataUrl: "/pdfjs/standard_fonts/",
  wasmUrl: "/pdfjs/wasm/",
  iccUrl: "/pdfjs/iccs/",
};

const Status = ({ children }: { children: React.ReactNode }) => (
  <p role="status" className="p-10 text-center text-sm text-muted">
    {children}
  </p>
);

export default function PdfPage({
  file,
  page,
  width,
  quote,
  onPageCount,
  onQuoteChecked,
}: {
  file: Blob;
  page: number;
  width: number;
  quote: string | null;
  onPageCount: (count: number) => void;
  onQuoteChecked: (found: boolean) => void;
}) {
  const [text, setText] = useState<{ page: number; items: readonly unknown[] }>({ page: 0, items: [] });
  const marked = useMemo(
    () => (quote && text.page === page ? matchQuote(text.items, quote) : new Set<number>()),
    [text, page, quote],
  );
  const render = useCallback(
    ({ str, itemIndex }: { str: string; itemIndex: number }) =>
      marked.has(itemIndex) ? `<mark>${escapeHtml(str)}</mark>` : escapeHtml(str),
    [marked],
  );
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
        onGetTextSuccess={({ items }) => {
          setText({ page, items });
          if (quote) onQuoteChecked(matchQuote(items, quote).size > 0);
        }}
        onRenderTextLayerSuccess={() => {
          if (marked.size) document.querySelector(".pdf-page mark")?.scrollIntoView({ block: "center" });
        }}
        loading={<Status>Loading page {page}</Status>}
        error={<Status>Page {page} could not be displayed.</Status>}
      />
    </Document>
  );
}
