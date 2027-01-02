# AI pipeline

1. **Find the topic.** Instruction words ("explain", "in simple terms", "from this PDF") are removed. A follow-up such as "simpler please" uses the previous question's topic.
2. **Search.** PostgreSQL full-text search on headings and text, plus vector search when an embedding model is set (in PostgreSQL, or with suggestions from [Qdrant](DATABASE.md)). Results are merged by reciprocal rank fusion, up to 8 passages.
3. **Judge the evidence.** Rare topic words count more than common ones. The result is strong, weak or none. With none, no AI call is made and the student is told.
4. **Answer.** Passages are sent as evidence, not instructions. The model cites `[P1]`, or starts with `[INSUFFICIENT]` when the passages do not cover the question.
5. **Check citations.** Labels that were not supplied are removed. Quotes and page numbers come from the database, never from the model.
6. **Record usage.** Daily answers and monthly tokens are limited per student.

## Suggested flashcards

1. **Choose passages.** A topic uses the search above. A whole document or chapter uses up to 8 passages spread across it, first from pages that have no card or suggestion yet.
2. **Write.** The model returns one JSON object per card, so a reply that is cut off still gives its complete cards.
3. **Check.** A card is dropped when it names a passage that was not supplied, breaks the rules of its type, or repeats a question the student already has in that subject. The page and quote come from the database.
4. **Wait.** Nothing enters a deck until the student adds it.

A valid source shows where a card came from. It does not prove that the card is right, so the student is told to check. The daily limit is 100 suggested cards, separate from answers.

## Quizzes

1. **Choose passages** as for cards, first from pages that no earlier quiz used.
2. **Write.** Every question has one right option and one to five wrong ones, plus a concept and an explanation.
3. **Check** as for cards, against every question in the subject's earlier quizzes. The server shuffles the options.
4. **Hide.** Until the student finishes, the API sends only the questions and options.
5. **Grade** by comparing the chosen option with the stored one. No AI is used, so the same answers always get the same result.

**Written quizzes** store a good answer and two to four points for each question. After finishing, one AI call marks every answer point by point, and the student's text is sent as untrusted content. The answers are saved first, so a failed call loses nothing and can be tried again. These marks never change concept estimates or mix-ups.

A wrong answer key would mark a right answer as wrong. The results say so, and each question links to its source. **Mixed exams** ask the model twice, once for each kind, and count as one quiz. Only the questions with options count as evidence.

The daily limit is 5 quizzes. An attempt that makes no quiz counts as one answer instead, while answers are left that day.

## Past papers

1. **Read** whole pages up to 40,000 characters. The topics of other papers and concepts of the subject are listed, so that names are reused.
2. **Check.** A question is dropped when its quoted words are not on the page it names. Marks are dropped when that number is not printed there. Both are counted or shown.
3. **Match.** Each topic is searched in the other documents of the subject. Only strong evidence becomes a link. This happens once, so read a paper again after adding documents.

Reading a paper uses one AI answer. How well a real model finds and names questions has not been tried.

## Concepts

1. **Name.** The quiz prompt lists the subject's existing concepts and asks the model to reuse a name exactly when it fits. Names that differ only in capitals or spacing are joined. The student can rename a concept or join two, and the old name then leads to the concept that was kept.
2. **Weigh.** A question counts only the first time it is finished, and only if it was answered. After that its answer has been shown, so even one that was skipped no longer counts.
3. **Estimate.** With `r` right out of `n`, the estimate is `(r + 1) / (n + 2)`, and its range holds the middle 80% of the matching beta distribution. Nothing is shown below three answers. No AI is used.

The rules are in `services/api/app/mastery.py` and carry a version name. They do not allow for lucky guesses, for how hard a question is, or for forgetting. No student data has tested them.

## Providers

| `MARGINOWL_AI_PROVIDER` | Behaviour |
|---|---|
| `none` (default) | Shows matching passages. Does not use the daily limit. No suggested cards or quizzes |
| `anthropic` | Default model `claude-opus-5-6` |
| `openai` | Any OpenAI-compatible API. Set the model, and the base URL if needed |
| `demo` | Quotes passages, and turns their sentences into cards and quiz questions, without a model. Development only |

Claude Opus 5.6 requires 30-day data retention at Anthropic. Under zero data retention, set `MARGINOWL_AI_MODEL=claude-opus-5-5`. For models that support it, a refused request is retried on Anthropic's default fallback model.

## Known limits

- The [evaluation set](../services/api/evals/README.md) is small, written by an AI and not reviewed by a person. The similarity cut-off (0.35) and the strong-evidence threshold (0.5) are untuned.
- Without embeddings, questions in other words than the document are often ranked below the first place, and some uncovered questions get a partial match instead of "not covered".
- Keyword search uses English word forms. Kannada or Hindi documents match exact words only, unless embeddings are on.
- Pages after a chapter heading inherit that heading, so a later page of the chapter can be sent to the model for its title. Without a model, those pages are left out.
- Text on scans is recognised with Tesseract, not with AI, when OCR is available (it is optional and may be unavailable on some deployments; otherwise affected pages cannot be read and say why). It is weak on handwriting, formulas and tables, and citations quote its mistakes.

## Misconceptions

1. **Write.** With each quiz, the model writes the wrong idea behind each wrong option, or leaves it empty. A list that does not match the options is dropped and the question is kept.
2. **Reuse.** The prompt lists up to 30 open mix-ups of the subject as `M1`, `M2` and so on. A label counts only when the question is about the same concept.
3. **Hide.** An idea is shown only after the student chooses it on a first try. Until then, only the student's own data export contains it.
4. **Check.** A follow-up quiz uses the page of the latest mistake. A question is kept only when exactly one option holds the idea.

5. **Ask.** After a wrong answer the student can say why they chose it. The model names the idea behind it, or calls it a slip. Nothing changes until the student confirms. Then it replaces the idea that was written with the question, and a slip removes it. Reading a reason uses one AI answer. Marking a slip uses none.

Quizzes made before this feature have no ideas stored, so they cannot show mix-ups.

## Study tools

The guide retrieves up to two excerpts per selected document and assigns labels before calling the model. The server supplies links from those excerpts. A comparison needs evidence in at least two different documents before generating commentary. With no model it shows only the excerpts. Teach-back asks one clarifying question, then returns ungraded feedback on accuracy, completeness, clarity, application, gaps and revision. The formula workspace sends the steps of a derivation and asks for the first wrong step and one hint. Standard algebra is allowed there besides the excerpts. Each model call reserves one answer. Responses are transient and never affect mastery. Demo responses illustrate the workflow without evaluating the student.

The prerequisite prompt uses existing concepts in the same subject. Only a returned candidate ID from that set can be confirmed. Confirmation uses the normal cycle and ownership checks. A practice exam uses one quiz reservation. The syllabus and difficulty guide the quiz writer, with up to four excerpts from a second same-subject PDF for style only. Question generation and grading still use the original source and rubric checks.
