"""AI provider adapters. Keys are passed explicitly so the SDKs cannot pick up unrelated shell credentials."""

import json
import logging
import re
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any, Literal

from app.config import get_settings
from app.models import EMBEDDING_DIMENSIONS
from app.prompts import CARDS, FOLLOW_UP, MARK, PAPER, QUIZ, REASON, WRITTEN_QUIZ

log = logging.getLogger(__name__)

DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-6"
# Models that accept Anthropic's server-side fallback when a safety classifier declines a request.
FALLBACK_MODELS = ("claude-opus-5", "claude-fable-5", "claude-sonnet-5-5", "claude-sonnet-5-6")
TIMEOUT_SECONDS = 90


class AIError(Exception):
    """The message is shown to the student."""


@dataclass
class Usage:
    input_tokens: int = 0
    output_tokens: int = 0


def configured() -> bool:
    return get_settings().ai_provider != "none"


def mode() -> Literal["none", "demo", "live"]:
    provider = get_settings().ai_provider
    return provider if provider in ("none", "demo") else "live"


def model_name() -> str:
    s = get_settings()
    return s.ai_model or (DEFAULT_ANTHROPIC_MODEL if s.ai_provider == "anthropic" else s.ai_provider)


def stream_answer(system: str, messages: list[Any], usage: Usage) -> Iterator[str]:
    """Yield answer text and fill in `usage`. Raises AIError with a message that is safe to show."""
    provider = get_settings().ai_provider
    if provider == "anthropic":
        yield from _anthropic(system, messages, usage)
    elif provider == "openai":
        yield from _openai(system, messages, usage)
    elif provider == "demo":
        if system == CARDS:
            yield from _demo_cards(messages, ("cloze", "multiple_choice", "basic"))
        elif system == QUIZ:
            follow_up = FOLLOW_UP in messages[-1]["content"]
            yield from _demo_follow_up(messages) if follow_up else _demo_cards(messages, ("multiple_choice",))
        elif system == WRITTEN_QUIZ:
            yield from _demo_written(messages)
        elif system == MARK:
            yield from _demo_mark(messages)
        elif system == PAPER:
            yield from _demo_paper(messages)
        elif system == REASON:
            yield from _demo_reason(messages)
        else:
            yield from _demo(messages)
    else:
        raise AIError("No AI provider is configured.")


def _anthropic(system: str, messages: list[Any], usage: Usage) -> Iterator[str]:
    import anthropic  # here, because it is slow to load and each document is read in a new process

    s = get_settings()
    model = model_name()
    client = anthropic.Anthropic(
        api_key=s.ai_api_key,
        base_url=s.ai_base_url or "https://api.anthropic.com",
        timeout=TIMEOUT_SECONDS,
        max_retries=1,
    )
    extra: dict = {}
    if s.ai_effort:
        extra["output_config"] = {"effort": s.ai_effort}
    if model.startswith(FALLBACK_MODELS):
        extra |= {"betas": ["server-side-fallback-2026-07-01"], "fallbacks": "default"}
    try:
        with client.beta.messages.stream(
            model=model, max_tokens=s.ai_max_output_tokens, system=system, messages=messages, **extra
        ) as stream:
            yield from stream.text_stream
            final = stream.get_final_message()
    except anthropic.AuthenticationError as e:
        raise AIError("The AI provider rejected this server's API key.") from e
    except anthropic.RateLimitError as e:
        raise AIError("The AI provider is busy. Try again in a minute.") from e
    except anthropic.APIStatusError as e:
        log.error("Anthropic request failed: status=%s id=%s", e.status_code, e.request_id)
        raise AIError("The AI provider could not answer this request.") from e
    except anthropic.APIConnectionError as e:
        raise AIError("The AI provider could not be reached.") from e
    u = final.usage
    usage.input_tokens = u.input_tokens + (u.cache_read_input_tokens or 0) + (u.cache_creation_input_tokens or 0)
    usage.output_tokens = u.output_tokens
    if final.stop_reason == "refusal":
        raise AIError("The AI provider declined to answer this question. Try rephrasing it.")
    if final.stop_reason == "max_tokens":
        yield "\n\n*This answer was cut off at the length limit.*"


def _openai(system: str, messages: list[Any], usage: Usage) -> Iterator[str]:
    import openai

    s = get_settings()
    client = openai.OpenAI(
        api_key=s.ai_api_key,
        base_url=s.ai_base_url or "https://api.openai.com/v1",
        timeout=TIMEOUT_SECONDS,
        max_retries=1,
    )
    finish = None
    try:
        stream = client.chat.completions.create(
            model=model_name(),
            messages=[{"role": "system", "content": system}, *messages],
            max_completion_tokens=s.ai_max_output_tokens,
            stream=True,
            stream_options={"include_usage": True},
        )
        for event in stream:
            if event.usage:
                usage.input_tokens = event.usage.prompt_tokens
                usage.output_tokens = event.usage.completion_tokens
            if event.choices:
                finish = event.choices[0].finish_reason or finish
                if text := event.choices[0].delta.content:
                    yield text
    except openai.AuthenticationError as e:
        raise AIError("The AI provider rejected this server's API key.") from e
    except openai.RateLimitError as e:
        raise AIError("The AI provider is busy. Try again in a minute.") from e
    except openai.APIStatusError as e:
        log.error("OpenAI-compatible request failed: status=%s id=%s", e.status_code, e.request_id)
        raise AIError("The AI provider could not answer this request.") from e
    except openai.APIConnectionError as e:
        raise AIError("The AI provider could not be reached.") from e
    if finish == "content_filter":
        raise AIError("The AI provider declined to answer this question. Try rephrasing it.")
    if finish == "length":
        yield "\n\n*This answer was cut off at the length limit.*"


def _demo(messages: list[Any]) -> Iterator[str]:
    """Deterministic, for tests and a labelled local demo. It only quotes the retrieved passages."""
    yield "**Demo answer.** No AI model was used. "
    passages = re.findall(r'<passage id="(P\d+)"[^>]*>\n(.*?)\n</passage>', messages[-1]["content"], re.S)
    if not passages:
        yield "General-knowledge answers need a real AI provider."
        return
    yield "The closest passages in your material say:\n\n"
    for label, text in passages[:2]:
        sentence = re.split(r"(?<=[.!?])\s", " ".join(text.split()))[0]
        for word in f"{sentence} [{label}]\n\n".split(" "):
            yield word + " "


DEMO_PASSAGE = re.compile(r'<passage id="(P\d+)"[^>]*page="(\d+)" section="([^"]*)">\n(.*?)\n</passage>', re.S)


def _demo_follow_up(messages: list[Any]) -> Iterator[str]:
    """Every sentence with each of its longer words hidden in turn. Questions asked before are dropped later."""
    for label, page, section, text in DEMO_PASSAGE.findall(messages[-1]["content"]):
        for sentence in re.split(r"(?<=[.!?])\s", " ".join(text.split())):
            words = sorted(set(re.findall(r"[^\W\d_]{4,}", sentence)), key=lambda w: (-len(w), w))
            for i, word in enumerate(words[1:], start=1):
                front = f"Which word is missing on page {page}? {sentence.replace(word, '…')}"
                item = {"source": label, "kind": "multiple_choice", "concept": section, "front": front, "back": word}
                yield (
                    json.dumps({**item, "choices": [words[i - 1]], "mistakes": ["M1"], "explanation": sentence}) + "\n"
                )


def _long_words(text: str) -> list[str]:
    return sorted(set(re.findall(r"[^\W\d_]{4,}", text)), key=lambda w: (-len(w), w))


def _demo_written(messages: list[Any]) -> Iterator[str]:
    """Asks for the first sentence of each passage. Its longest words are the points to mention."""
    for label, page, section, text in DEMO_PASSAGE.findall(messages[-1]["content"]):
        sentence = re.split(r"(?<=[.!?])\s", " ".join(text.split()))[0]
        words = _long_words(sentence)[:2]
        if len(words) == 2:
            item = {"source": label, "concept": section, "front": f"What does page {page} say first?", "back": sentence}
            yield json.dumps(item | {"points": [f"Mentions {word}" for word in words]}) + "\n"


def _demo_mark(messages: list[Any]) -> Iterator[str]:
    """A point is met when the answer has its last word."""
    answers = r'<answer id="(Q\d+)">.*?<points>\n(.*?)\n</points>\n<student>\n(.*?)\n</student>'
    for label, points, text in re.findall(answers, messages[-1]["content"], re.S):
        marks = []
        for point in points.splitlines():
            word = point.split()[-1]
            met = word.casefold() in text.casefold()
            marks.append({"met": met, "comment": f"“{word}” is {'there' if met else 'missing'}."})
        yield json.dumps({"question": label, "points": marks, "feedback": "Demo marks. No AI model was used."}) + "\n"


def _demo_paper(messages: list[Any]) -> Iterator[str]:
    """The first sentence of each page stands for a question. Its longest word is the topic."""
    pages = re.findall(r'<page number="(\d+)">\n(.*?)\n</page>', messages[-1]["content"], re.S)
    for number, (page, text) in enumerate(pages[:10], start=1):
        sentence = re.split(r"(?<=[.!?])\s", " ".join(text.split()))[0][:200]
        if words := _long_words(sentence):
            item = {"page": int(page), "number": str(number), "quote": sentence, "marks": None, "kind": "short"}
            yield json.dumps(item | {"topic": words[0]}) + "\n"


def _demo_reason(messages: list[Any]) -> Iterator[str]:
    """The student's first sentence is taken as the idea. The word "slip" makes it a slip."""
    said = re.findall(r"<student>\n(.*?)\n</student>", messages[-1]["content"], re.S)[-1]
    slip = "slip" in said.casefold()
    sentence = re.split(r"(?<=[.!?])\s", " ".join(said.split()))[0]
    yield json.dumps({"slip": slip, "belief": "" if slip else sentence[:300]})


def _demo_cards(messages: list[Any], kinds: tuple[str, ...]) -> Iterator[str]:
    """Turns one sentence of each passage into a card or a quiz question."""
    passages = DEMO_PASSAGE.findall(messages[-1]["content"])
    for i, (label, page, section, text) in enumerate(passages):
        sentence = re.split(r"(?<=[.!?])\s", " ".join(text.split()))[0]
        words = sorted(set(re.findall(r"[^\W\d_]{4,}", sentence)), key=lambda w: (-len(w), w))
        if len(words) < 3:
            continue
        kind = kinds[i % len(kinds)]
        card: dict[str, Any] = {"source": label, "kind": kind, "back": words[0]}
        card |= {"concept": section, "explanation": sentence, "hint": f"It has {len(words[0])} letters"}
        if kind == "cloze":
            card |= {"front": sentence.replace(words[0], f"[[{words[0]}]]", 1), "back": ""}
        elif kind == "multiple_choice":
            blank = sentence.replace(words[0], "…")
            card |= {"front": f"Which word is missing on page {page}? {blank}", "choices": words[1:3]}
            card |= {"mistakes": [f"“{words[1]}” and “{words[0]}” mean the same here", ""]}
        else:
            card |= {"front": f"What does page {page} say about {words[0]}?", "back": sentence}
        yield json.dumps(card) + "\n"


def _embed(texts: list[str]) -> list[list[float]]:
    import openai

    s = get_settings()
    client = openai.OpenAI(api_key=s.embedding_api_key, base_url=s.embedding_base_url, timeout=60, max_retries=2)
    vectors: list[list[float]] = []
    for i in range(0, len(texts), 64):
        batch = client.embeddings.create(
            model=s.embedding_model, input=texts[i : i + 64], dimensions=EMBEDDING_DIMENSIONS
        )
        vectors += [item.embedding for item in batch.data]
    return vectors


def embed_chunks(texts: list[str]) -> tuple[list[list[float]] | None, bool]:
    """Return (vectors, failed). Keyword search still works without vectors, so failure is not fatal."""
    s = get_settings()
    if not (s.embedding_model and s.embedding_api_key) or not texts:
        return None, False
    import openai

    try:
        return _embed(texts), False
    except openai.OpenAIError:
        log.exception("Embedding failed")
        return None, True
