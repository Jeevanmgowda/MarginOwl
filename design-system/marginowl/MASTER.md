# MarginOwl design system

Generated with UI UX Pro Max (2026-12-23, "education study productivity SaaS", variance 3, motion 2, density 5), then
edited to match the product specification. Read this before any UI work, then the matching file in `pages/`.
The values live in `packages/design-tokens/tokens.css`. Components use tokens, never raw hex.

## Idea: the ruled margin

The name comes from notes in the margin of a book, so the layout does too. Content sits to the right of a thin teal
rule. The margin to its left holds short facts about that content: a due count, a page number, days until an exam.
On phones the margin label moves above its content. This is the one signature element, so everything else stays quiet.

## Kept from the generated system

- Style: Minimalism and Swiss style. Hierarchy comes from type and space, not from boxes.
- Spacing on a 4/8 px scale, motion of 150 to 250 ms, no layout-shifting hover effects.
- Lucide icons only, visible focus, 4.5:1 text contrast, no horizontal scrolling on phones.

## Departures from the generated system

| Generated | Used instead | Why |
|---|---|---|
| Teal primary, orange call to action | Indigo primary, teal accent | The specification sets the palette (section 5.2) |
| Plus Jakarta Sans | Geist Sans, Geist Mono, Source Serif 4, Noto for Kannada and Hindi | Set by the specification |
| Shadowed cards with a hover lift | Hairlines and the margin rule | The specification warns against cluttered dashboard cards |
| Landing-page section order | None | This is an application, not a marketing page |
| GSAP scroll reveals | CSS transitions | Reading is the main task, so content should not animate in |

## Type

- Interface: Geist Sans, 16 px base, 14 px for secondary text, never below 12 px.
- Reading (answers, flashcards) and page titles: Source Serif 4.
- Page numbers and counts use tabular figures.

## Rules

- One primary button per view. Its label says what happens ("Upload PDF"), and stays the same through the flow.
- Controls are at least 44 px tall on touch screens.
- Teal means "from your material": citations, the margin rule, evidence. Indigo means "act".
- Status is always written in words. Colour only supports it.
- An empty state says what to do next. An error says what happened and how to recover.
- Offline is said in one quiet bar at the top, with what still works. Never leave a page loading without an end.
- Dialogs trap focus, close with Escape and return focus to their opener.
