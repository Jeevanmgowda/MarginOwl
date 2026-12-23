# Evaluation set

Three short original documents (operating systems, databases, cell biology) and 102 questions with known answers. An AI wrote both the documents and the questions. **No person has reviewed them yet.**

```sh
uv run pytest -q -s tests/test_evaluation.py
```

It uploads each document through the API, so real extraction and search are measured, and it prints every miss.

## Result on 23 December 2026, keyword search only

| Questions | Measure | Result |
|---|---|---|
| Direct (51) | The right page is in the top 8 | 51 (100%) |
| | The right page is first | 48 (94%) |
| Paraphrased, in other words than the document (24) | The right page is in the top 8 | 20 (83%) |
| | The right page is first | 9 (38%) |
| Not covered by the document (27) | Nothing is offered | 17 (63%) |
| | Never labelled as strong evidence | 27 (100%) |

Read these with care:

- The specification asks for 90% on both retrieval and abstention, on reviewed questions. This set does not show that. The documents have ten pages each, so finding a page is much easier than in a textbook.
- In 10 of 27 uncovered questions, search offered loosely related pages as a weak match. With an AI provider, the model then decides whether they answer the question. That step is not measured here.
- Paraphrases are where embeddings should help. They have not been tried.
- Nothing was tuned on these questions. If you tune on them, measure on new ones.

## Your own documents

Keep them outside the repository. In a folder, put each PDF beside a JSON file:

```json
{
  "pdf": "lecture-3.pdf",
  "direct": [["Explain paging", [12, 13]]],
  "paraphrase": [["How is memory split into equal parts?", [12]]],
  "unsupported": ["Explain photosynthesis"]
}
```

The numbers are PDF page numbers. Set `EVAL_DIR` to the folder and run the same command.

`operating-systems.json` is also the source of the sample subject in the app. After changing it, run the tests once with `UPDATE_SAMPLE=1`.
