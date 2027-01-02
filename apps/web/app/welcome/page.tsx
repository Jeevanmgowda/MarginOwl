"use client";

import { useQuery } from "@tanstack/react-query";
import { CalendarClock, FlaskConical, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ProfileForm, useSaveProfile } from "@/components/profile-form";
import { SubjectDialog } from "@/components/subject-dialog";
import { Button, ErrorNotice, Margin, Owl, Skeleton } from "@/components/ui";
import type { Me } from "@/lib/api";
import { meQuery } from "@/lib/queries";
import { useSample } from "@/lib/use-sample";
import { useTitle } from "@/lib/use-title";

function Welcome({ me }: { me: Me }) {
  const router = useRouter();
  const [step, setStep] = useState(1);
  const [creating, setCreating] = useState<"materials" | "exam" | null>(null);
  const skip = useSaveProfile(() => router.push("/"));
  const sample = useSample();
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (step === 2) heading.current?.focus(); // the form that had focus is gone
  }, [step]);

  const paths = [
    {
      icon: Upload,
      title: "Upload my study materials",
      detail: "Create a subject, then add your lecture notes or textbook.",
      onClick: () => setCreating("materials"),
    },
    {
      icon: CalendarClock,
      title: "Prepare for an upcoming exam",
      detail: "Create a subject with its exam date, so Today can count down to it.",
      onClick: () => setCreating("exam"),
    },
    {
      icon: FlaskConical,
      title: "Explore with a sample subject",
      detail: "Try everything on a short set of operating systems notes.",
      onClick: () => sample.mutate(),
    },
  ];

  return (
    <Margin note={`Step ${step} of 2`}>
      <h1 ref={heading} tabIndex={-1} className="font-serif text-3xl leading-tight font-semibold outline-none sm:text-4xl">
        {step === 1 ? "How should Owl explain things?" : "Where do you want to start?"}
      </h1>
      {step === 1 ? (
        <div className="mt-6 max-w-lg">
          <ProfileForm me={me} action="Continue" onSaved={() => setStep(2)} />
        </div>
      ) : (
        <ul className="mt-6 divide-y divide-border border-y border-border">
          {paths.map(({ icon: Icon, title, detail, onClick }) => (
            <li key={title}>
              <button
                type="button"
                onClick={onClick}
                disabled={sample.isPending}
                className="flex w-full items-start gap-3 px-2 py-4 text-left hover:bg-sunken disabled:opacity-55"
              >
                <Icon aria-hidden className="mt-0.5 size-5 shrink-0 text-primary" />
                <span>
                  <span className="block font-medium">{title}</span>
                  <span className="mt-0.5 block text-sm text-muted">{detail}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <p role="status" className="mt-3 text-sm text-muted">
        {sample.isPending && "Adding the sample subject"}
      </p>
      {sample.error && <ErrorNotice>{sample.error.message}</ErrorNotice>}
      {skip.error && <ErrorNotice>{skip.error.message}</ErrorNotice>}
      <div className="mt-4 flex gap-2">
        {step === 2 && (
          <Button variant="ghost" onClick={() => setStep(1)}>
            Back
          </Button>
        )}
        <Button variant="ghost" busy={skip.isPending} onClick={() => (step === 1 ? skip.mutate(me) : router.push("/"))}>
          Skip for now
        </Button>
      </div>
      <SubjectDialog
        open={!!creating}
        examFirst={creating === "exam"}
        onClose={() => setCreating(null)}
        onSaved={(s) => router.push(`/library/${s.id}`)}
      />
    </Margin>
  );
}

export default function WelcomePage() {
  useTitle("Welcome");
  const { data: me, error, refetch } = useQuery(meQuery);
  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6 md:py-14">
      <p className="mb-8 flex items-center gap-2 font-semibold">
        <Owl /> MarginOwl
      </p>
      {error && <ErrorNotice onRetry={() => void refetch()}>{error.message}</ErrorNotice>}
      {!me && !error && <Skeleton />}
      {me && <Welcome me={me} />}
    </main>
  );
}
