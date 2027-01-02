# Product

MarginOwl helps university students prepare for exams from their own material. The full specification is [PRODUCT_SPEC.md](PRODUCT_SPEC.md). This page describes what exists today.

## What a student can do

1. Answer two short welcome steps, or skip them, and start with their own files, an exam date or a sample subject.
2. Create a subject with an optional exam date.
3. Upload PDFs, Word files (.docx) and presentations (.pptx), or add photos of pages as one document. Where OCR is available (it is optional and may be turned off on some deployments), text on scans and photos is recognised, up to 30 pages a day. A failed or partly readable file says why.
4. Read with page navigation, zoom and a saved position.
5. Ask about any topic. Nothing needs to be selected and the page does not need to be known. The search can cover the document, chapter, page or subject.
6. Select text and ask about it, or turn it into a card.
7. Choose from nine explanation styles, in English, Kannada or Hindi (needs an AI provider).
8. Open a citation, see the passage highlighted, and return to where they were.
9. Highlight text and bookmark pages. Both stay on the page and are listed with the document.
10. Search for words inside a document.
11. Edit and save a flashcard from an answer. Nothing is saved without approval.
12. Group cards into decks inside a subject, and choose from nine card types, or cover parts of a picture. Fill-in-the-blank and multiple choice behave differently in review. The others share a front and a back. A card can have a hint, and cards can be imported from a CSV file or an Anki package after a preview.
13. Ask Owl to suggest cards from a whole document, a chapter, a page or a topic (needs an AI provider). Each one waits, with its source, until the student adds, edits or discards it.
14. Take a multiple-choice or written quiz that Owl writes from the same choices of material (needs an AI provider), with a time limit if they want one. Answers are kept when the page is closed. The right answers, explanations and sources appear only after finishing. A mistake can become a flashcard.
15. Review due cards with FSRS scheduling, all together or by deck, by touch or keyboard. They choose how much they want to remember, and see the history of each card and how many come due in the next days.
16. See counts of real reviews, and recall after a delay once there are ten such reviews.
17. See what quiz answers show about each concept: an estimate with its range, results after a day or more, and every answer behind them. A button makes a new quiz on that concept, and Today suggests one once a day has passed. Concepts can be renamed, joined, and put in order.
18. See which wrong ideas their answers fit, called mix-ups. Each one can be checked with new questions, or dismissed while it is not cleared up, and Today suggests a check once a day has passed. Students can say in their own words what they were thinking, mark a slip, and join two wordings of one idea.
19. Get a study plan for the next seven days from exam dates, minutes a day, quiz answers, mix-ups and due flashcards. Today recommends its first task. Minutes can differ for one day or for a weekday in every week.
20. Install MarginOwl like an app and review saved flashcards without a connection. The reviews are sent once it is back.
21. With the browser extension, select text on any web page, have it explained, find it in your own documents, and save it as a flashcard or a passage that links back to the page. Saved passages are listed with the subject. Or open a PDF, or right-click a link to one, and send it to a subject, also from a course site that needs a login.
22. See which topics past exam papers asked about, and where their own documents cover them.
23. Look back at any week: reading time, reviews, first tries, missed questions, and what is still open.
24. Dictate to Owl and in Reverse Classroom, and have answers read aloud, where the browser can do it.
25. Read one document in a focus session with breaks, get a reminder while MarginOwl is open, and write a derivation with hints for the next step.
26. Change their preferences, reset their password (Supabase sign-in only), download their data, and delete their account.

## Rules behind it

- Every document is shown as a PDF. A Word file keeps its words, headings, lists, tables as lines, and pictures, but not its layout, so its page numbers differ from Word. A slide is always one page. What was lost, such as a chart, is said with the document.
- Recognised text can contain mistakes, and the document says so. Pages over the daily limit wait, and "Read more pages" goes on with them.
- Every answer is labelled: from your material, partial match, not covered, general knowledge, or matching passages only.
- General knowledge is used only when the student asks for it.
- "Today" recommends one step and gives the reason.
- MarginOwl never claims mastery. It says when there is not enough evidence.
- A concept estimate needs three answers to different questions. Only the first try at a question counts. Skipped questions and repeats are listed but not counted.
- An answer counts as a later check when at least a day has passed since the student last finished a quiz on that concept.
- A mix-up is possible after one answer that fits it, and repeated after two different questions. It is cleared up after two passed checks in separate quizzes, one of them a later check. Choosing it again reopens it.
- Only a question that offers the wrong idea as an option can check it. The check never says which idea it is about.
- A dismissed mix-up stays dismissed until the student undoes it.
- A topic in the plan is a chapter, or a whole document without chapters. The plan never goes over the minutes of a day, counts what was already done today, and names what will not fit before an exam.
- Topics are ordered by knowledge gap (30%), exam (25%), time since the last answer (20%), importance set by the student (15%) and open mix-ups (10%).
- A topic with weak concepts comes just before the topics that build on them. This changes the order only, and never holds a topic back.
- The plan uses the student's own time for a card after 30 timed reviews, and for a question after 5 quizzes. For reading it uses the middle time per page after 20 pages that were open for at least 5 seconds. Until then the times are rough guesses.
- Open Knowledge Map from Progress. Search by concept or subject and follow prerequisite arrows. The list shows the same relationships in words and is the default on narrow screens.
- A concept workspace joins personal definitions, quiz evidence, practice, mix-ups, chapters and linked source passages. Cards are grouped by matching document and page, so they may cover another idea on the same page. Students can make a new card from a passage.
- Reviews that used the hint do not count towards recall after a delay.
- AI gives the points for a written answer, so they never change an estimate.
- When the time limit is over, the answers saved until then are marked, and later changes are not. The result says so.
- Without AI, topics are for reading and the student marks them as done. That is never counted as knowing them.
- After finishing the due cards offline, a student can practise pending cards again. Each rating is a separate review. The server calculates the schedule when the device reconnects.
- Download a PDF from its subject for offline reading. The reader saves the page and bookmark changes locally. Reconnecting sends the final choice for each changed page and preserves unrelated bookmarks.
- Open the study plan online to save a dated, read-only copy. Offline, use Saved study plan to open downloaded readings or review cards. Quizzes and changes to the plan need a connection.
- Finding a selection in your documents uses no AI answer. Up to five places are shown.
- Explanations in the extension come from general knowledge and say so. They are not stored, and count towards the AI answers of the day.
- A quiz result counts right, wrong and unanswered questions. A second attempt is labelled, because the student had already seen the answers.

## Study tools

Open Study tools from Today. Reverse Classroom accepts an explanation, asks a follow-up and gives separate feedback on reasoning and application. Compare resources puts excerpts from two to four documents side by side. Feedback language choices are English, Kannada and Hindi.

A practice exam uses multiple choice, written responses or both. Each question has equal weight. A blank earns zero. A wrong choice deducts the configured absolute marks and can make the final score negative. Written credit is proportional to rubric points met and is labelled as AI feedback. The quiz clock keeps running on reload, including when a student leaves. After expiry and the existing submission grace period only saved responses count. Review the recovery steps in the result.

**Past papers.** AI lists the questions of a paper that the student uploaded. Only questions whose words are really on the page are kept, and marks only when that number is printed there. Topics are counted over all papers of a subject and linked to the page that covers them best. Papers over about 40,000 characters are read in part, and the page says so. What came up before does not predict the next exam.

**Picture cards.** A picture comes from a file or from a page of a document, and can be cut. Each covered box becomes its own card with its own schedule. All boxes stay covered during a review, and the answer uncovers one. They are saved for offline reviews.

**Anki packages.** Text, blanks with their hints, formulas and reversed cards are taken over. Pictures, sounds, review dates, tags and decks are not, and the preview says what is lost. Each numbered blank becomes one card. The file is never run or changed.

**Weekly replay** counts from Monday to Sunday in the student's time zone and uses no AI. Mix-ups, weak concepts and due cards are shown as they are now, not as they were at the end of that week.

**Reading time** counts seconds while a page is visible and the student did something in the last two minutes. Less than three seconds are not counted, and neither is time read offline.

**Voice** uses what the browser has. Dictation asks before the first use, because many browsers send the sound to their maker. Reading aloud only uses voices on the device, and the button is missing when there is none for the language.

**Reminders** are kept on the device and work only while MarginOwl is open in a tab or as an app.

Emergency revision is a preview for the next 14 days. It ranks topics using the planner, respects moved topics, skips exclusions, and schedules a maximum of one block per topic. Enter remaining minutes per day. Shorter weekday or date overrides cap them. No block crosses sleep, midnight or the deadline. The plan reports topics left out. It does not change the regular plan.

The forecast uses each card's next due date and measured pace or the default 30 seconds. It excludes same-day exam workload from the count before that exam. Recall flags require at least three unaided reviews and FSRS recall below the profile target. Page overlap links these cards to tested concepts, so a page with several concepts can flag more than one. This is a revision aid, not a predicted exam score.

Notes support Markdown and math, one PDF page citation per revision, links to other notes, backlinks, preview and revision history. Save before navigating away. Open notes online to refresh a read-only local copy when storage is available. Search matches note titles and text, document chunks, flashcards and conversation messages.
