# Product

MarginOwl helps university students prepare for exams from their own material. The full specification is [PRODUCT_SPEC.md](PRODUCT_SPEC.md). This page describes what exists today.

## What a student can do

1. Answer two short welcome steps, or skip them, and start with their own files, an exam date or a sample subject.
2. Create a subject with an optional exam date.
3. Upload text PDFs. A failed or partly readable file says why.
4. Read with page navigation, zoom and a saved position.
5. Ask about any topic. Nothing needs to be selected and the page does not need to be known. The search can cover the document, chapter, page or subject.
6. Select text and ask about it, or turn it into a card.
7. Choose from nine explanation styles, in English, Kannada or Hindi (needs an AI provider).
8. Open a citation, see the passage highlighted, and return to where they were.
9. Highlight text and bookmark pages. Both stay on the page and are listed with the document.
10. Search for words inside a document.
11. Edit and save a flashcard from an answer. Nothing is saved without approval.
12. Group cards into decks inside a subject, and choose from nine card types. Fill-in-the-blank and multiple choice behave differently in review. The others share a front and a back.
13. Ask Owl to suggest cards from a whole document, a chapter, a page or a topic (needs an AI provider). Each one waits, with its source, until the student adds, edits or discards it.
14. Take a multiple-choice quiz that Owl writes from the same choices of material (needs an AI provider). The answers, explanations and sources appear only after finishing. A mistake can become a flashcard.
15. Review due cards with FSRS scheduling, all together or by deck, by touch or keyboard.
16. See counts of real reviews, and recall after a delay once there are ten such reviews.
17. See what quiz answers show about each concept: an estimate with its range, results after a day or more, and every answer behind them. A button makes a new quiz on that concept.
18. Change their preferences, reset their password (Supabase sign-in only), download their data, and delete their account.

## Rules behind it

- Every answer is labelled: from your material, partial match, not covered, general knowledge, or matching passages only.
- General knowledge is used only when the student asks for it.
- "Today" recommends one step and gives the reason.
- MarginOwl never claims mastery. It says when there is not enough evidence.
- A concept estimate needs three answers to different questions. Only the first try at a question counts. Skipped questions and repeats are listed but not counted.
- An answer counts as a later check when at least a day has passed since the student last finished a quiz on that concept.
- A quiz result counts right, wrong and unanswered questions. A second attempt is labelled, because the student had already seen the answers.
