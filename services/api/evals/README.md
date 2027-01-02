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

## Two vector indexes, 2 January 2027

Measured on one Windows 11 laptop with pgvector 0.8.7 and Qdrant 1.21.0, both on the same machine, through the app's own code. Each search asked for the closest 20 passages of one student. The vectors are made up, with topics shared between students. Real embeddings were not available, so this says nothing about how well meaning is found.

| Passages, students | Searches by | Index | Exact 20 found | p50 | p95 |
|---|---|---|---|---|---|
| 40,032, 40 students | every student equally often | pgvector | 100% | 6.2 ms | 38.9 ms |
| | | Qdrant | 100% | 7.8 ms | 11.8 ms |
| | the largest one, 8,425 passages | pgvector | 100% | 47.4 ms | 52.2 ms |
| | | Qdrant | 100% | 9.7 ms | 10.2 ms |
| 23,998, 3 students | every student equally often | pgvector | 100% | 3.1 ms | 5.9 ms |
| | | Qdrant | 100% | 8.3 ms | 19.9 ms |

Loading 40,032 passages took 189 seconds with the pgvector index (312 MB), and copying them to Qdrant 64 seconds more. pgvector needs one SQL statement for a search, Qdrant two and a request.

- **Why pgvector is exact:** for the largest student in the first run, PostgreSQL does not use its vector index. It finds the student's passages and compares all of them. That is why nothing is missed, and why the time grows with the text one student has. Most students here have little, so the middle value says little about the largest ones.
- Qdrant's time includes the check in PostgreSQL. For students with little text it compares everything as well.
- On the 102 questions above, with made-up word vectors, both indexes gave the same score on every measure.
- **Recommendation: stay with pgvector for now.** It misses nothing, and under 50 ms is little next to an answer that takes seconds. Look again when students have well over 10,000 passages each (very roughly 20 textbooks), or when `vector search` in the log often takes over 200 ms. Measure with real embeddings first.
