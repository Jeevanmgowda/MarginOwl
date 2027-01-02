"use client";

import { useMutation } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Camera, Images, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, unwrap } from "@/lib/api";
import { plural } from "@/lib/format";
import { shrinkPhoto } from "@/lib/photo";
import { useMediaQuery } from "@/lib/use-media-query";
import { Button, Dialog, ErrorNotice, Field, IconButton } from "./ui";

const MAX = 30; // like the server
type Photo = { id: string; blob: Blob; url: string };

/** Photos of pages become one document, in the order shown here. */
export function PhotoDialog({ subjectId, open, onClose }: { subjectId: string; open: boolean; onClose: () => void }) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add photos of pages"
      description="They become one document. Printed text is recognised, and handwriting often is not. Good light and a flat page help."
    >
      <PhotoForm subjectId={subjectId} onDone={onClose} />
    </Dialog>
  );
}

function PhotoForm({ subjectId, onDone }: { subjectId: string; onDone: () => void }) {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const touch = useMediaQuery("(pointer: coarse)");
  const mounted = useRef(true);
  const urls = useRef<string[]>([]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      urls.current.forEach((url) => URL.revokeObjectURL(url));
      urls.current = [];
    };
  }, []);

  const add = useMutation({
    meta: { quiet: true },
    mutationFn: async (files: File[]) => {
      if (photos.length + files.length > MAX) throw new Error(`One document can have up to ${MAX} photos.`);
      // One after the other, because several large photos at once can be too much for a phone.
      for (const file of files) {
        const blob = await shrinkPhoto(file);
        if (!mounted.current) return;
        const url = URL.createObjectURL(blob);
        urls.current.push(url);
        setPhotos((before) => [...before, { id: crypto.randomUUID(), blob, url }]);
      }
    },
  });
  const send = useMutation({
    mutationFn: (name: string) => {
      const form = new FormData();
      form.set("subject_id", subjectId);
      for (const { blob } of photos) form.append("file", blob, name);
      return unwrap(api.POST("/api/v1/resources", { body: form as never, bodySerializer: (body) => body }));
    },
    onSuccess: onDone,
  });
  const move = (from: number, to: number) =>
    setPhotos((before) => {
      const after = [...before];
      after.splice(to, 0, ...after.splice(from, 1));
      return after;
    });
  const pick = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files?.length) add.mutate([...e.target.files]);
    e.target.value = "";
  };
  const busy = add.isPending || send.isPending;

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        send.mutate(String(new FormData(e.currentTarget).get("name")).trim());
      }}
    >
      <input ref={camera} type="file" accept="image/*" capture="environment" hidden aria-label="Take a photo" onChange={pick} />
      <input ref={gallery} type="file" accept="image/*" multiple hidden aria-label="Choose photos" onChange={pick} />
      <div className="flex flex-wrap gap-2">
        {touch && (
          <Button disabled={busy} onClick={() => camera.current?.click()}>
            <Camera aria-hidden className="size-4" /> Take a photo
          </Button>
        )}
        <Button busy={add.isPending} disabled={busy} onClick={() => gallery.current?.click()}>
          {!add.isPending && <Images aria-hidden className="size-4" />} Choose photos
        </Button>
      </div>
      <p role="status" className="text-sm text-muted">
        {photos.length ? plural(photos.length, "page") : "No photos yet."}
      </p>
      {!!photos.length && (
        <ol className="max-h-72 divide-y divide-border overflow-y-auto">
          {photos.map((photo, i) => (
            <li key={photo.id} className="flex items-center gap-2 py-2">
              {/* eslint-disable-next-line @next/next/no-img-element -- it only exists in this tab */}
              <img src={photo.url} alt={`Photo of page ${i + 1}`} className="h-16 w-12 shrink-0 rounded-sm border border-border object-cover" />
              <span className="flex-1 text-sm">Page {i + 1}</span>
              <IconButton label={`Move page ${i + 1} up`} disabled={busy || i === 0} onClick={() => move(i, i - 1)}>
                <ArrowUp aria-hidden className="size-4" />
              </IconButton>
              <IconButton label={`Move page ${i + 1} down`} disabled={busy || i === photos.length - 1} onClick={() => move(i, i + 1)}>
                <ArrowDown aria-hidden className="size-4" />
              </IconButton>
              <IconButton
                label={`Remove page ${i + 1}`}
                disabled={busy}
                onClick={() => {
                  URL.revokeObjectURL(photo.url);
                  urls.current = urls.current.filter((url) => url !== photo.url);
                  setPhotos((p) => p.filter((x) => x.id !== photo.id));
                }}
              >
                <X aria-hidden className="size-4" />
              </IconButton>
            </li>
          ))}
        </ol>
      )}
      <Field label="Name">
        <input
          name="name"
          required
          maxLength={200}
          pattern=".*\S.*"
          defaultValue={`Photos ${new Date().toLocaleDateString(undefined, { day: "numeric", month: "short" })}`}
          className="control"
        />
      </Field>
      {add.error && <ErrorNotice>{add.error.message}</ErrorNotice>}
      {send.error && <ErrorNotice>{send.error.message}</ErrorNotice>}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" busy={send.isPending} disabled={busy || !photos.length}>
          Add to subject
        </Button>
      </div>
    </form>
  );
}
