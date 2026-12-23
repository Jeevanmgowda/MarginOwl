"""Run the real SDK adapters against a local server that speaks each provider's streaming format."""

import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

from app import ai


@pytest.fixture
def provider():
    """provider.reply = (status, body); provider.requests records what the adapter sent."""

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["content-length"])))
            server.requests.append((self.path, dict(self.headers), body))
            status, text = server.reply
            self.send_response(status)
            self.send_header("content-type", "text/event-stream" if status == 200 else "application/json")
            self.end_headers()
            self.wfile.write(text.encode())

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    server.requests = []
    server.url = f"http://127.0.0.1:{server.server_port}"
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server
    server.shutdown()


def anthropic_stream(stop_reason="end_turn"):
    usage = {"input_tokens": 50, "output_tokens": 1}
    message = {"id": "m", "type": "message", "role": "assistant", "model": "x", "content": [], "usage": usage}
    events = [
        {"type": "message_start", "message": message | {"stop_reason": None, "stop_sequence": None}},
        {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}},
        {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "Hello [P1]"}},
        {"type": "content_block_stop", "index": 0},
        {
            "type": "message_delta",
            "delta": {"stop_reason": stop_reason, "stop_sequence": None},
            "usage": {"output_tokens": 9},
        },
        {"type": "message_stop"},
    ]
    return "".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in events)


def openai_stream(finish="stop"):
    chunk = {"id": "c", "object": "chat.completion.chunk", "created": 1, "model": "x"}
    events = [
        chunk | {"choices": [{"index": 0, "delta": {"content": "Hello [P1]"}, "finish_reason": None}]},
        chunk | {"choices": [{"index": 0, "delta": {}, "finish_reason": finish}]},
        chunk | {"choices": [], "usage": {"prompt_tokens": 50, "completion_tokens": 9, "total_tokens": 59}},
    ]
    return "".join(f"data: {json.dumps(e)}\n\n" for e in events) + "data: [DONE]\n\n"


CASES = [("anthropic", "", anthropic_stream), ("openai", "some-model", openai_stream)]


@pytest.mark.parametrize("name,model,stream", CASES)
def test_answer_and_usage(provider, settings, monkeypatch, name, model, stream):
    monkeypatch.setenv("ANTHROPIC_AUTH_TOKEN", "shell-secret")
    settings(ai_provider=name, ai_model=model, ai_api_key="app-key", ai_base_url=provider.url)
    provider.reply = (200, stream())
    usage = ai.Usage()
    assert "".join(ai.stream_answer("sys", [{"role": "user", "content": "q"}], usage)) == "Hello [P1]"
    assert (usage.input_tokens, usage.output_tokens) == (50, 9)
    _, headers, body = provider.requests[0]
    assert "app-key" in str(headers)
    assert "shell-secret" not in str(headers)
    assert body["model"] == (model or ai.DEFAULT_ANTHROPIC_MODEL)


@pytest.mark.parametrize("name,model,stream", CASES)
@pytest.mark.parametrize("status,message", [(401, "API key"), (400, "could not answer")])
def test_errors_are_safe_to_show(provider, settings, name, model, stream, status, message):
    settings(ai_provider=name, ai_model=model, ai_api_key="app-key", ai_base_url=provider.url)
    provider.reply = (status, json.dumps({"error": {"type": "x", "message": "internal detail"}}))
    with pytest.raises(ai.AIError, match=message) as error:
        list(ai.stream_answer("sys", [{"role": "user", "content": "q"}], ai.Usage()))
    assert "internal detail" not in str(error.value)


@pytest.mark.parametrize(
    "name,model,reply",
    [("anthropic", "", anthropic_stream("refusal")), ("openai", "m", openai_stream("content_filter"))],
)
def test_refusals_are_not_answers(provider, settings, name, model, reply):
    settings(ai_provider=name, ai_model=model, ai_api_key="app-key", ai_base_url=provider.url)
    provider.reply = (200, reply)
    with pytest.raises(ai.AIError, match="declined"):
        list(ai.stream_answer("sys", [{"role": "user", "content": "q"}], ai.Usage()))
