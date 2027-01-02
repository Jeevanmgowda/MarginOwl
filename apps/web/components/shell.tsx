"use client";

import { useQuery } from "@tanstack/react-query";
import { BarChart3, BookOpen, Brain, CalendarDays, Check, ChevronsUpDown, Folder, Gauge, Search, Layers, ListChecks, LogOut, Settings, Sun, UserRound, type LucideIcon } from "lucide-react";
import { useTheme } from "next-themes";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { DropdownMenu } from "radix-ui";
import { api } from "@/lib/api";
import { dueQuery, meQuery, subjectsQuery } from "@/lib/queries";
import { sync } from "@/lib/offline";
import { Offline, useOnline } from "./offline";
import { Reminder } from "./reminder";
import { Owl } from "./ui";

// The phone bar has room for five, so there the plan is reached from Today.
const NAV: { href: string; label: string; icon: LucideIcon; wideOnly?: boolean }[] = [
  { href: "/", label: "Today", icon: Sun },
  { href: "/library", label: "Library", icon: BookOpen },
  { href: "/study", label: "Study tools", icon: Brain, wideOnly: true },
  { href: "/plan", label: "Study plan", icon: CalendarDays, wideOnly: true },
  { href: "/cards", label: "Flashcards", icon: Layers },
  { href: "/quizzes", label: "Quizzes", icon: ListChecks },
  { href: "/progress", label: "Progress", icon: BarChart3 },
];

async function signOut() {
  await Promise.race([sync().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 8000))]); // anything unsent waits for the same student
  await api.POST("/api/v1/auth/signout");
  // A full page load drops every cached document and answer from memory before the next person signs in.
  window.location.assign("/signin");
}

function AccountMenu({ compact }: { compact?: boolean }) {
  const { data: me } = useQuery(meQuery);
  const { theme, setTheme } = useTheme();
  const online = useOnline();
  const item = "flex min-h-11 cursor-pointer items-center gap-2 rounded px-3 text-sm outline-none data-highlighted:bg-sunken";
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        className={`flex min-h-11 items-center gap-2 rounded-md px-3 text-sm hover:bg-sunken ${compact ? "" : "w-full"}`}
      >
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary-soft text-primary">
          <UserRound aria-hidden className="size-4" />
        </span>
        <span className="sr-only">Account and settings</span>
        {!compact && <span className="truncate text-muted">{me?.email}</span>}
        {!compact && <ChevronsUpDown aria-hidden className="ml-auto size-4 shrink-0 text-muted" />}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align={compact ? "end" : "start"}
          sideOffset={6}
          className="owl-menu z-50 w-60 rounded-md border border-border bg-surface p-1 shadow-raised"
        >
          {compact && <DropdownMenu.Label className="truncate px-3 py-2 text-sm text-muted">{me?.email}</DropdownMenu.Label>}
          <DropdownMenu.RadioGroup value={theme} onValueChange={setTheme} aria-label="Theme">
            {["light", "dark", "system"].map((value) => (
              <DropdownMenu.RadioItem key={value} value={value} className={item}>
                <span className="size-4">
                  <DropdownMenu.ItemIndicator>
                    <Check aria-hidden className="size-4" />
                  </DropdownMenu.ItemIndicator>
                </span>
                {value === "system" ? "Match my device" : value === "light" ? "Light theme" : "Dark theme"}
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
          <DropdownMenu.Separator className="my-1 h-px bg-border" />
          <DropdownMenu.Item className={item} asChild>
            <Link href="/settings">
              <Settings aria-hidden className="size-4" /> Settings
            </Link>
          </DropdownMenu.Item>
          {me?.is_admin && (
            <DropdownMenu.Item className={item} asChild>
              <Link href="/admin">
                <Gauge aria-hidden className="size-4" /> Usage of everyone
              </Link>
            </DropdownMenu.Item>
          )}
          <DropdownMenu.Item className={`${item} data-disabled:text-muted`} disabled={!online} onSelect={() => void signOut()}>
            <LogOut aria-hidden className="size-4" /> {online ? "Sign out" : "Sign out (needs a connection)"}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function Shell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { data: subjects } = useQuery(subjectsQuery);
  const { data: due } = useQuery(dueQuery);
  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));
  return (
    <div data-shell className="min-h-dvh md:grid md:grid-cols-[15rem_minmax(0,1fr)]">
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-primary px-4 py-3 text-on-primary focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>

      <header className="flex flex-wrap items-center justify-between bg-surface border-b border-border px-4 pt-[env(safe-area-inset-top)] md:hidden">
        <Link href="/" className="flex min-h-14 items-center gap-2 font-semibold">
          <Owl className="size-8 text-primary" /> MarginOwl
        </Link>
        <div className="flex items-center">
          <Link href="/study?tool=search" aria-label="Find study material" className="grid size-11 place-items-center rounded-md hover:bg-sunken">
            <Search aria-hidden className="size-5" />
          </Link>
          <AccountMenu compact />
        </div>
      </header>

      <aside className="sticky top-0 hidden h-dvh flex-col overflow-y-auto bg-surface border-r border-border p-3 md:flex">
        <Link href="/" className="mb-4 flex min-h-14 items-center gap-2 px-3 text-xl font-semibold tracking-tight">
          <Owl className="size-8 text-primary" /> MarginOwl
        </Link>
        <Link href="/study?tool=search" className="mb-4 flex min-h-11 shrink-0 items-center gap-3 rounded-md border border-border bg-background px-3 text-sm text-muted hover:border-strong hover:text-text">
          <Search aria-hidden className="size-4" /> Find study material
        </Link>
        <nav aria-label="Main">
          <ul className="space-y-1">
            {NAV.map(({ href, label, icon: Icon }) => (
              <li key={href}>
                <Link
                  href={href}
                  aria-current={isActive(href) ? "page" : undefined}
                  className="flex min-h-11 items-center gap-3 rounded-md px-3 text-sm transition-colors hover:bg-sunken aria-[current=page]:bg-primary-soft aria-[current=page]:font-semibold aria-[current=page]:text-primary"
                >
                  <Icon aria-hidden className="size-5" /> {label}
                  {href === "/cards" && !!due?.total && (
                    <span className="ml-auto rounded-full bg-background px-2 py-1 text-xs text-muted tabular-nums">{due.total} due</span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        {!!subjects?.length && (
          <nav aria-labelledby="subjects-heading" className="mt-5 min-h-32 flex-1 overflow-y-auto border-t border-border pt-4">
            <h2 id="subjects-heading" className="px-3 pb-2 text-xs font-semibold tracking-widest text-muted uppercase">
              Subjects
            </h2>
            <ul>
              {subjects.map((s) => (
                <li key={s.id}>
                  <Link
                    href={`/library/${s.id}`}
                    aria-current={pathname === `/library/${s.id}` ? "page" : undefined}
                    className="flex min-h-11 items-center gap-3 rounded-md px-3 text-sm hover:bg-sunken aria-[current=page]:bg-sunken aria-[current=page]:font-medium"
                  >
                    <Folder aria-hidden className="size-4 shrink-0 text-muted" />
                    <span className="truncate">{s.name}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        )}
        <div className="mt-auto border-t border-border pt-2">
          <AccountMenu />
        </div>
      </aside>

      <main
        id="main"
        tabIndex={-1}
        className="mx-auto w-full max-w-4xl px-4 pt-6 pb-[calc(6rem+env(safe-area-inset-bottom))] outline-none sm:px-6 md:py-10"
      >
        <Offline />
        <Reminder />
        {children}
      </main>

      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        <ul className="grid grid-cols-5">
          {NAV.filter((n) => !n.wideOnly).map(({ href, label, icon: Icon }) => (
            <li key={href} className="min-w-0">
              <Link
                href={href}
                aria-current={isActive(href) ? "page" : undefined}
                className="flex min-h-14 flex-col text-center wrap-anywhere border-t-2 border-transparent aria-[current=page]:border-primary aria-[current=page]:bg-primary-soft items-center justify-center gap-1 text-xs tracking-tight text-muted aria-[current=page]:font-medium aria-[current=page]:text-primary"
              >
                <Icon aria-hidden className="size-5" /> {label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
