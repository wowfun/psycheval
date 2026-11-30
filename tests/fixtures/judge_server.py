"""Local Chat Completions fixture shared by unit and native Trial checks."""

import json
import threading
import time
from collections import Counter
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def _message_text(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(
            part.get("text", "")
            for part in content
            if isinstance(part, dict) and part.get("type") == "text"
        )
    return ""


@contextmanager
def judge_server(*, decode_context=None):
    state = {
        "requests": [],
        "counts": Counter(),
        "behavior": {},
        "active": 0,
        "peak": 0,
    }
    lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            context = (
                decode_context(request)
                if decode_context is not None
                else {
                    "rubric": {
                        "id": _message_text(request["messages"][-1]["content"])
                        .rsplit("\n## Rubric\nID: ", 1)[1]
                        .split("\n", 1)[0]
                    }
                }
            )
            rubric = context["rubric"]["id"]
            with lock:
                state["requests"].append(request)
                state["counts"][rubric] += 1
                attempt = state["counts"][rubric]
                state["active"] += 1
                state["peak"] = max(state["peak"], state["active"])
            behavior = state["behavior"].get(rubric, {})
            if isinstance(behavior, list):
                behavior = behavior[min(attempt, len(behavior)) - 1]
            try:
                if state.get("barrier") is not None:
                    state["barrier"].wait(timeout=5)
                delay = behavior.get("delay", 0)
                time.sleep(delay[attempt - 1] if isinstance(delay, list) else delay)
                code = behavior.get("status", 200)
                if behavior.get("retry") and attempt == 1:
                    code = behavior["retry"]
                result = {
                    "id": rubric,
                    "passed": behavior.get("passed", True),
                    "reason": "本地证据判定",
                }
                result.update(behavior.get("result", {}))
                payload = {
                    "choices": [
                        {
                            "finish_reason": behavior.get("finish_reason", "stop"),
                            "message": {
                                "content": behavior.get(
                                    "content", json.dumps(result, ensure_ascii=False)
                                )
                            },
                        }
                    ],
                    "usage": {"prompt_tokens": 12, "completion_tokens": 8},
                }
                streaming = request.get("stream") and code == 200
                if streaming:
                    choice = payload["choices"][0]
                    content = choice["message"]["content"]
                    midpoint = len(content) // 2
                    frames = [
                        {
                            "choices": [
                                {
                                    "delta": {
                                        "reasoning_content": "fixture private reasoning"
                                    }
                                }
                            ]
                        },
                        {"choices": [{"delta": {"content": content[:midpoint]}}]},
                        {
                            "choices": [
                                {
                                    "delta": {"content": content[midpoint:]},
                                    "finish_reason": choice["finish_reason"],
                                }
                            ]
                        },
                        {"choices": [], "usage": payload["usage"]},
                    ]
                    if not request.get("stream_options", {}).get(
                        "include_usage"
                    ) or behavior.get("omit_usage"):
                        frames[-1]["usage"] = None
                    events = [json.dumps(frame, ensure_ascii=False) for frame in frames]
                    body = ": keepalive\r\n\r\n" + "".join(
                        f"data: {event}\r\n\r\n" for event in [*events, "[DONE]"]
                    )
                else:
                    body = json.dumps(payload)
                data = behavior.get("raw", body).encode("utf-8")
                self.send_response(code)
                self.send_header(
                    "Content-Type",
                    behavior.get(
                        "content_type",
                        "text/event-stream" if streaming else "application/json",
                    ),
                )
                if "retry_after" in behavior:
                    self.send_header("Retry-After", behavior["retry_after"])
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass
            finally:
                with lock:
                    state["active"] -= 1

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    state["url"] = f"http://127.0.0.1:{server.server_port}/v1"
    try:
        yield state
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
