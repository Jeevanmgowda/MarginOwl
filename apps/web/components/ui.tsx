"use client";

import { AlertCircle, Loader2, X } from "lucide-react";
import Link from "next/link";
import { Dialog as RadixDialog } from "radix-ui";
import type { ComponentProps, ReactNode } from "react";

const variants = {
  primary: "bg-primary text-on-primary hover:bg-primary-hover",
  secondary: "border border-strong bg-surface text-text hover:bg-sunken",
  ghost: "text-text hover:bg-sunken",
  danger: "border border-error text-error hover:bg-sunken",
};

export const buttonClass = (variant: keyof typeof variants = "secondary", extra = "") =>
  `inline-flex min-h-11 items-center justify-center gap-2 rounded-md px-4 text-sm font-medium transition-colors duration-150 disabled:opacity-55 ${variants[variant]} ${extra}`;

export function Button({
  variant,
  busy,
  className,
  children,
  ...props
}: ComponentProps<"button"> & { variant?: keyof typeof variants; busy?: boolean }) {
  return (
    <button type="button" {...props} disabled={busy || props.disabled} aria-busy={busy} className={buttonClass(variant, className)}>
      {busy && <Loader2 aria-hidden className="size-4 animate-spin" />}
      {children}
    </button>
  );
}

export function IconButton({ label, className = "", ...props }: ComponentProps<"button"> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...props}
      className={`inline-flex size-11 shrink-0 items-center justify-center rounded-md transition-colors duration-150 hover:bg-sunken disabled:opacity-45 ${className}`}
    />
  );
}

export function LinkButton({ variant, className, ...props }: ComponentProps<typeof Link> & { variant?: keyof typeof variants }) {
  return <Link {...props} className={buttonClass(variant, className)} />;
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-sm text-muted">{hint}</span>}
    </label>
  );
}

export function ErrorNotice({ children, onRetry }: { children: ReactNode; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex items-start gap-2 rounded-md border border-error bg-surface p-3 text-sm">
      <AlertCircle aria-hidden className="mt-0.5 size-4 shrink-0 text-error" />
      <div className="flex-1">{children}</div>
      {onRetry && (
        <button type="button" onClick={onRetry} className="-my-2 min-h-9 px-2 font-medium text-primary underline-offset-4 hover:underline">
          Try again
        </button>
      )}
    </div>
  );
}

export function Skeleton({ label = "Loading", rows = 3 }: { label?: string; rows?: number }) {
  return (
    <div role="status" className="space-y-3">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-14 animate-pulse rounded-md bg-sunken" />
      ))}
    </div>
  );
}

export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <RadixDialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <RadixDialog.Content
          {...(description ? {} : { "aria-describedby": undefined })}
          className="fixed inset-x-0 bottom-0 z-50 max-h-[92dvh] overflow-y-auto rounded-t-xl bg-surface p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-raised sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:w-full sm:max-w-lg sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl"
        >
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <RadixDialog.Title className="text-lg font-semibold">{title}</RadixDialog.Title>
              {description && (
                <RadixDialog.Description className="mt-1 text-sm text-muted">{description}</RadixDialog.Description>
              )}
            </div>
            <RadixDialog.Close asChild>
              <IconButton label="Close" className="-mt-2 -mr-2">
                <X aria-hidden className="size-5" />
              </IconButton>
            </RadixDialog.Close>
          </div>
          {children}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

/** Ask before deleting something that cannot be brought back. */
export function ConfirmDelete({
  open,
  onClose,
  title,
  description,
  action,
  mutation,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description: string;
  action: string;
  mutation: { mutate: () => void; isPending: boolean; error: Error | null };
}) {
  return (
    <Dialog open={open} onClose={onClose} title={title} description={description}>
      {mutation.error && <ErrorNotice>{mutation.error.message}</ErrorNotice>}
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={onClose}>Keep it</Button>
        <Button variant="danger" busy={mutation.isPending} onClick={() => mutation.mutate()}>
          {action}
        </Button>
      </div>
    </Dialog>
  );
}

/** The signature layout: a fact in the margin, a teal rule, then the content. */
export function Margin({ note, children }: { note: ReactNode; children: ReactNode }) {
  return (
    <section className="grid gap-x-6 md:grid-cols-[8rem_1fr]">
      <div className="pb-2 text-sm text-muted tabular-nums md:pt-1 md:text-right">{note}</div>
      <div className="min-w-0 border-l-2 border-rule pl-4 md:pl-6">{children}</div>
    </section>
  );
}

export function Owl({ className = "size-7" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={className} fill="none" stroke="currentColor" strokeWidth="2.2">
      <path d="M5 4v24" className="text-rule" stroke="var(--margin-rule)" />
      <circle cx="14" cy="14" r="5" />
      <circle cx="24" cy="14" r="5" />
      <circle cx="14" cy="14" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="24" cy="14" r="1.4" fill="currentColor" stroke="none" />
      <path d="m17.4 19.5 1.6 3 1.6-3M9.6 7.6 12 9.3M28.4 7.6 26 9.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
