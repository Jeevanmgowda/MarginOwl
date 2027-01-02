"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { api, unwrap } from "@/lib/api";
import { plural } from "@/lib/format";
import { cropPhoto, shrinkPhoto, toDataUrl } from "@/lib/photo";
import { decksQuery, subjectsQuery } from "@/lib/queries";
import { place } from "./card-picture";
import { Button, Dialog, ErrorNotice, Field, IconButton } from "./ui";

type Box = { x: number; y: number; w: number; h: number; label: string };
const SMALLEST = 0.02;
const MAX = 30; // like the server
const between = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Keeps a box inside the picture, whatever moved it. */
function fit(box: Box): Box {
  const w = between(box.w, SMALLEST, 1);
  const h = between(box.h, SMALLEST, 1);
  return { ...box, w, h, x: between(box.x, 0, 1 - w), y: between(box.y, 0, 1 - h) };
}

/** Boxes on a picture. They can be drawn, moved with the arrow keys, or typed as numbers below the picture. */
function Boxes({ src, boxes, onChange, single }: { src: string; boxes: Box[]; onChange: (boxes: Box[]) => void; single?: boolean }) {
  const area = useRef<HTMLDivElement>(null);
  const drag = useRef<{ index: number; kind: "draw" | "move" | "size"; x: number; y: number; box: Box } | null>(null);
  const at = (e: PointerEvent) => {
    const r = area.current!.getBoundingClientRect();
    return { x: between((e.clientX - r.left) / r.width, 0, 1), y: between((e.clientY - r.top) / r.height, 0, 1) };
  };
  const set = (index: number, box: Box) => onChange(boxes.map((b, i) => (i === index ? fit(box) : b)));
  const start = (e: PointerEvent, index: number, kind: "move" | "size") => {
    e.stopPropagation();
    area.current!.setPointerCapture(e.pointerId);
    drag.current = { index, kind, ...at(e), box: boxes[index]! };
  };
  const onKey = (e: KeyboardEvent, i: number) => {
    const b = boxes[i]!;
    const step = { ArrowLeft: [-0.01, 0], ArrowRight: [0.01, 0], ArrowUp: [0, -0.01], ArrowDown: [0, 0.01] }[e.key];
    if (step) {
      e.preventDefault();
      const [dx, dy] = step as [number, number];
      set(i, e.shiftKey ? { ...b, w: Math.min(b.w + dx, 1 - b.x), h: Math.min(b.h + dy, 1 - b.y) } : { ...b, x: b.x + dx, y: b.y + dy });
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      onChange(boxes.filter((_, n) => n !== i));
    }
  };
  const name = (i: number) => (single ? "The part to use" : `Hidden part ${i + 1}`);
  return (
    <div
      ref={area}
      data-picture
      className="relative mx-auto w-fit max-w-full touch-none select-none"
      onPointerDown={(e) => {
        if (e.button || (!single && boxes.length >= MAX)) return;
        e.preventDefault();
        area.current!.setPointerCapture(e.pointerId);
        const point = at(e);
        const box = { ...point, w: 0, h: 0, label: "" };
        drag.current = { index: single ? 0 : boxes.length, kind: "draw", ...point, box };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const { x, y } = at(e);
        if (d.kind === "move") set(d.index, { ...d.box, x: d.box.x + x - d.x, y: d.box.y + y - d.y });
        else if (d.kind === "size") set(d.index, { ...d.box, w: Math.min(d.box.w + x - d.x, 1 - d.box.x), h: Math.min(d.box.h + y - d.y, 1 - d.box.y) });
        else {
          const drawn = { ...d.box, x: Math.min(x, d.x), y: Math.min(y, d.y), w: Math.abs(x - d.x), h: Math.abs(y - d.y) };
          // A tap is not a box.
          if (drawn.w >= SMALLEST && drawn.h >= SMALLEST) onChange([...boxes.slice(0, d.index), fit(drawn)]);
        }
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- it only exists in this tab */}
      <img src={src} alt="Your picture" draggable={false} className="max-h-[45dvh] max-w-full rounded-md border border-border" />
      {boxes.map((b, i) => (
        <div key={i} className="absolute" style={place(b)}>
          <button
            type="button"
            aria-label={`${name(i)}. Arrow keys move it, Shift and arrow keys change its size, Delete removes it.`}
            onPointerDown={(e) => {
              start(e, i, "move");
              e.currentTarget.focus();
            }}
            onKeyDown={(e) => onKey(e, i)}
            className={`grid size-full cursor-move place-items-center border-2 border-primary text-sm font-semibold ${single ? "bg-primary/10" : "bg-primary/70 text-on-primary"}`}
          >
            {!single && i + 1}
          </button>
          <span
            aria-hidden
            onPointerDown={(e) => start(e, i, "size")}
            className="absolute -right-2 -bottom-2 size-5 cursor-nwse-resize rounded-full border-2 border-surface bg-primary"
          />
        </div>
      ))}
    </div>
  );
}

const SIDES = { x: "Left", y: "Top", w: "Width", h: "Height" } as const;

/** The same box as numbers, for anyone who cannot drag. */
function Position({ box, name, onChange }: { box: Box; name: string; onChange: (box: Box) => void }) {
  return (
    <details>
      <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-medium">
        Position<span className="sr-only"> of {name}</span>
      </summary>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {(Object.keys(SIDES) as (keyof typeof SIDES)[]).map((side) => (
          <Field key={side} label={`${SIDES[side]} (%)`}>
            <input
              type="number"
              min={side === "x" || side === "y" ? 0 : SMALLEST * 100}
              max={100}
              value={Math.round(box[side] * 100)}
              onChange={(e) => onChange(fit({ ...box, [side]: Number(e.target.value) / 100 }))}
              className="control"
            />
          </Field>
        ))}
      </div>
    </details>
  );
}

export type PictureDraft = {
  subject_id?: string;
  deck_id?: string;
  /** A page of a document. Without it the student chooses a file. */
  page?: { picture: Blob; resource_id: string; title: string; number: number };
};

export function PictureDialog({ draft, onClose, onSaved }: { draft: PictureDraft | null; onClose: () => void; onSaved?: (cards: number) => void }) {
  return (
    <Dialog open={!!draft} onClose={onClose} title="New picture cards" description="Cover parts of a diagram. Each covered part becomes a flashcard.">
      {draft && <PictureForm draft={draft} onClose={onClose} onSaved={onSaved} />}
    </Dialog>
  );
}

type Shown = { blob: Blob; url: string };

function PictureForm({ draft, onClose, onSaved }: { draft: PictureDraft; onClose: () => void; onSaved?: (cards: number) => void }) {
  const { data: subjects } = useQuery(subjectsQuery);
  const { data: decks } = useQuery(decksQuery);
  const [chosenSubject, setSubject] = useState(draft.subject_id);
  const subject = chosenSubject ?? subjects?.[0]?.id ?? "";
  const ofSubject = decks?.filter((d) => d.subject_id === subject) ?? [];
  const [picture, setPicture] = useState<Shown | null>(null);
  const [cropping, setCropping] = useState(false);
  const [boxes, setBoxes] = useState<Box[]>([]);
  const centre = { x: 0.35, y: 0.4, w: 0.3, h: 0.15, label: "" };

  const show = async (blob: Blob) => {
    setPicture({ blob, url: await toDataUrl(blob) });
    setBoxes([]);
  };
  const page = useQuery({
    queryKey: ["page-picture", draft.page?.resource_id, draft.page?.number],
    queryFn: async () => ({ blob: draft.page!.picture, url: await toDataUrl(draft.page!.picture) }),
    enabled: !!draft.page,
    gcTime: 0,
  });
  const current = picture ?? page.data;
  // A whole page is mostly text around the diagram, so the first step cuts that off.
  const cut = cropping || (!!draft.page && !picture);

  const choose = useMutation({ meta: { quiet: true }, mutationFn: async (file: File) => show(await shrinkPhoto(file)) });
  const crop = useMutation({
    meta: { quiet: true },
    mutationFn: async () => {
      await show(boxes[0] ? await cropPhoto(current!.blob, boxes[0]) : current!.blob);
      setCropping(false);
    },
  });
  const save = useMutation({
    mutationFn: (fields: FormData) => {
      const form = new FormData();
      form.set("subject_id", subject);
      form.set("file", current!.blob, "picture.jpg");
      form.set("front", String(fields.get("front")));
      form.set("boxes", JSON.stringify(boxes));
      if (fields.get("deck_id")) form.set("deck_id", String(fields.get("deck_id")));
      if (draft.page) {
        form.set("source_resource_id", draft.page.resource_id);
        form.set("source_page", String(draft.page.number));
      }
      return unwrap(api.POST("/api/v1/cards/image", { body: form as never, bodySerializer: (body) => body }));
    },
    onSuccess: (cards) => {
      onClose();
      onSaved?.(cards.length);
    },
  });
  const change = (i: number, box: Box) => setBoxes(boxes.map((b, n) => (n === i ? box : b)));
  const error = choose.error ?? page.error ?? crop.error ?? save.error;

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(new FormData(e.currentTarget));
      }}
    >
      {!draft.page && (
        <Field label="Picture" hint="A photo, a screenshot or a drawing. JPEG, PNG or WebP.">
          <input
            type="file"
            accept="image/*"
            required={!current}
            disabled={choose.isPending || crop.isPending}
            onChange={(e) => e.target.files?.[0] && choose.mutate(e.target.files[0])}
            className="control"
          />
        </Field>
      )}
      {current && cut && (
        <>
          <p className="text-sm">Draw a box around the diagram, or add one and move it with the arrow keys.</p>
          <Boxes single src={current.url} boxes={boxes} onChange={setBoxes} />
          {boxes[0] && <Position box={boxes[0]} name="the part to use" onChange={(box) => setBoxes([box])} />}
          <div className="flex flex-wrap justify-end gap-2">
            {!boxes.length && <Button onClick={() => setBoxes([{ x: 0.1, y: 0.1, w: 0.8, h: 0.8, label: "" }])}>Add a box</Button>}
            <Button variant="primary" busy={crop.isPending} disabled={choose.isPending} onClick={() => crop.mutate()}>
              {boxes.length ? "Use this part" : "Use the whole picture"}
            </Button>
          </div>
        </>
      )}
      {current && !cut && (
        <>
          <p className="text-sm">Draw a box over each part to hide, such as a label. Reviews ask for one part at a time.</p>
          <Boxes src={current.url} boxes={boxes} onChange={setBoxes} />
          <div className="flex flex-wrap items-center gap-2">
            <Button disabled={boxes.length >= MAX} onClick={() => setBoxes([...boxes, centre])}>
              <Plus aria-hidden className="size-4" /> Add a box
            </Button>
            <Button
              onClick={() => {
                setBoxes([]);
                setCropping(true);
              }}
            >
              Cut the picture
            </Button>
            <p role="status" className="text-sm text-muted">
              {boxes.length ? plural(boxes.length, "hidden part") : "Nothing is hidden yet."}
            </p>
          </div>
          {!!boxes.length && (
            <ol className="divide-y divide-border border-y border-border">
              {boxes.map((b, i) => (
                <li key={i} className="py-3">
                  <div className="flex items-end gap-2">
                    <div className="min-w-0 flex-1">
                      <Field label={`Part ${i + 1}: answer (optional)`}>
                        <input maxLength={500} value={b.label} onChange={(e) => change(i, { ...b, label: e.target.value })} className="control" />
                      </Field>
                    </div>
                    <IconButton label={`Remove part ${i + 1}`} onClick={() => setBoxes(boxes.filter((_, n) => n !== i))}>
                      <X aria-hidden className="size-4" />
                    </IconButton>
                  </div>
                  <Position box={b} name={`part ${i + 1}`} onChange={(box) => change(i, box)} />
                </li>
              ))}
            </ol>
          )}
          {!draft.subject_id && (
            <Field label="Subject">
              <select value={subject} onChange={(e) => setSubject(e.target.value)} required className="control">
                {subjects?.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {!!ofSubject.length && (
            <Field label="Deck">
              <select key={subject} name="deck_id" defaultValue={draft.deck_id ?? ""} className="control">
                <option value="">No deck</option>
                {ofSubject.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="Question">
            <input name="front" required maxLength={2000} pattern=".*\S.*" defaultValue="What is hidden here?" className="control" />
          </Field>
          {draft.page && (
            <p className="border-l-2 border-rule pl-3 text-sm text-muted">
              Source: {draft.page.title}, page {draft.page.number}
            </p>
          )}
        </>
      )}
      {error && <ErrorNotice>{error.message}</ErrorNotice>}
      {current && !cut && (
        <div className="flex justify-end">
          <Button type="submit" variant="primary" busy={save.isPending} disabled={!boxes.length || !subject}>
            {boxes.length ? `Save ${plural(boxes.length, "flashcard")}` : "Save flashcards"}
          </Button>
        </div>
      )}
    </form>
  );
}
