# Roadmap

Phases follow [PRODUCT_SPEC.md](PRODUCT_SPEC.md), section 14.

## Phase 0: Foundation. Built

The CI workflow and `compose.yaml` are written but have never run.

## Phase 1: First complete study experience. Built, not proven

Left to do, and all need you:

- A trial with a real AI provider and real textbooks
- Measuring answers, not only search, which needs that provider
- A person's review of the [evaluation questions](../services/api/evals/README.md), and questions on real documents

## Phase 2: Learning intelligence

Built, not proven with a real AI provider: decks, nine card types, AI card suggestions, multiple-choice quizzes with grading and flashcards from mistakes, concept estimates with their evidence and later checks, misconceptions with follow-up questions, and a study plan.

The plan is worked out on every request, so the `/plans/generate` and `/recalculate` routes of the specification are not needed. Still to build: prerequisites, commitments that repeat every week, and session times measured for each student. The emergency plan is in Phase 4.

Flashcard features still to build: hints, CSV import, review history, a forecast of due cards, and a choice of target recall.

Concept features still to build: renaming and joining concepts, prerequisites, and a suggestion on Today to check a concept again.

Misconceptions are built on quizzes only. Still to build: asking students to explain an answer in their own words, and joining two wordings of the same wrong idea.

Quiz features still to build: written answers graded against a rubric, a time limit, and keeping answers when the page is reloaded. The exam simulator in Phase 4 needs all three.

## Phase 3: Mobile and external study

Built: a Chrome extension that explains selected text, saves flashcards and sends PDFs, an installable app, and offline flashcard reviews that are sent when the connection returns. Reviews go through `POST /reviews` with their age, so the `/sync/reviews` route of the specification is not needed.

Next:

1. Extension: search your own documents for a selection, save a passage without making a card, and send a PDF by right-clicking its link

Offline features still to build: reading documents, bookmarks, the study plan, and reviewing a card more than once before the next connection.

## Phase 4: Advanced academic features

Knowledge map, teach-back mode, exam simulator, emergency plan, forgetting forecast, notes, comparing resources.

## Phase 5: Product maturity

OCR and camera, DOCX and PPTX, image occlusion, voice, past papers, weekly replay, Anki import, admin usage controls.
