"use client";

import { useMutation } from "@tanstack/react-query";
import { api, unwrap, type Subject } from "@/lib/api";
import { Button, Dialog, ErrorNotice, Field } from "./ui";

export function SubjectDialog({
  open,
  onClose,
  subject,
  examFirst,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  subject?: Subject;
  /** The student said they are preparing for an exam, so its date is needed. */
  examFirst?: boolean;
  onSaved?: (subject: Subject) => void;
}) {
  const save = useMutation({
    mutationFn: (body: { name: string; exam_date: string | null }) =>
      subject
        ? unwrap(api.PUT("/api/v1/subjects/{subject_id}", { params: { path: { subject_id: subject.id } }, body }))
        : unwrap(api.POST("/api/v1/subjects", { body })),
    onSuccess: (saved) => {
      onClose();
      onSaved?.(saved);
    },
  });
  const close = () => {
    save.reset();
    onClose();
  };
  return (
    <Dialog open={open} onClose={close} title={subject ? "Edit subject" : "New subject"}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          save.mutate({ name: String(form.get("name")), exam_date: String(form.get("exam_date")) || null });
        }}
      >
        <Field label="Name">
          <input name="name" required maxLength={120} pattern=".*\S.*" defaultValue={subject?.name} className="control" />
        </Field>
        <Field label={examFirst ? "Exam date" : "Exam date (optional)"}>
          <input name="exam_date" type="date" required={examFirst} defaultValue={subject?.exam_date ?? ""} className="control" />
        </Field>
        {save.error && <ErrorNotice>{save.error.message}</ErrorNotice>}
        <div className="flex justify-end">
          <Button type="submit" variant="primary" busy={save.isPending}>
            {subject ? "Save changes" : "Create subject"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
