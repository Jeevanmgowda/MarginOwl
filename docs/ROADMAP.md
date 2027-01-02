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

Built, not proven with a real AI provider:

- Decks, nine card types, AI card suggestions, hints, CSV import, review history, a forecast of due cards, and a choice of target recall
- Multiple-choice quizzes with grading and flashcards from mistakes, written answers marked point by point, a time limit, and answers that survive a reload
- Concept estimates with their evidence and later checks, renaming and joining concepts, what has to come first, and a suggestion on Today to check a concept again
- Misconceptions with follow-up questions, reasons in the student's own words, and joining two wordings of the same idea
- A study plan with minutes that repeat every week, the student's own pace, and weak concepts before the ones that build on them

The plan is worked out on every request, so the `/plans/generate` and `/recalculate` routes of the specification are not needed. The emergency plan is in Phase 4.

Left out on purpose: reading time is the same guess for everyone, because the reader does not measure it. The student sets what has to come first, and AI does not suggest it. Marks for written answers never change concept estimates, because AI gives them.

## Phase 3: Mobile and external study

Built: a Chrome extension that explains selected text, finds it in your own documents, saves flashcards or passages, and sends PDFs from their tab or by right-clicking a link, an installable app, and offline flashcard reviews that are sent when the connection returns. Reviews go through `POST /reviews` with their age, so the `/sync/reviews` route of the specification is not needed.

Offline reading, page position, bookmark changes, a dated copy of the study plan and repeat practice are implemented. The server calculates due dates after reconnection. Editing a plan, creating highlights and using AI still require a connection.

## Phase 4: Advanced academic features

Built the first Knowledge Map under Progress. It uses student-confirmed prerequisites and submitted quiz evidence. Students can add definitions and study the passages and cards behind a concept. AI prerequisite suggestions wait for confirmation before appearing on the map.

Study tools now includes text teach-back, practice exams, emergency revision, forgetting forecasts, Markdown notes with backlinks and revisions, search and document comparison. Teach-back and comparison support English, Kannada and Hindi. Live provider quality still needs evaluation. Past papers can guide exam style. Historical paper analysis and voice input remain in Phase 5.

## Phase 5: Product maturity

Built: Word files, presentations and photos of pages as documents, and text recognition for scans. Handwriting in page photos is often not recognized; charts in slides and the layout of the original are not kept.

Next, in this order: image occlusion and Anki import, voice, past-paper analysis and exams with mixed question types, weekly replay and measured reading pace, admin usage controls, then checks for a launch.
