"""Transport bounds and failure recovery for the ordinary Harbor Judge."""

import asyncio
import json
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime

import httpx
import pytest

from psycheval.harbor.verifier import JudgeSettings, parse_judge_config
from psycheval.harbor.verifier import _judge_transport as transport
from psycheval.harbor.verifier._judge import run_verifier_judge
from tests.fixtures.judge_server import judge_server
from tests.fixtures.judge_task import YAML, runtime


def frame(choices, **fields):
    return (
        "data: "
        + json.dumps({"choices": choices, **fields}, ensure_ascii=False)
        + "\n\n"
    )


def streamed(body):
    async def call():
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(
                lambda _: httpx.Response(
                    200,
                    content=body.encode(),
                    headers={"Content-Type": "text/event-stream"},
                )
            )
        ) as client:
            return await transport.request(
                client,
                JudgeSettings(True, "http://fixture", "fixture", stream=True),
                [],
            )

    return asyncio.run(call())


def test_reasoning_and_sse_envelopes_have_a_separate_budget_from_answer_text():
    reasoning = frame([{"delta": {"reasoning_content": "r" * 250}}]) * 4000
    answer = frame([{"delta": {"content": "成"}}]) * 4000
    end = frame([{"delta": {}, "finish_reason": "stop"}])
    response = streamed(
        reasoning + answer + end + frame([], usage=None) + "data: [DONE]\n\n"
    )
    assert response.content == response.diagnostic == "成" * 4000
    assert response.finish_reason == "stop" and response.usage is None


@pytest.mark.parametrize(
    "body, category, excerpt",
    [
        ("data: {invalid\n\n", "json", "{invalid"),
        (
            'data: {"error":{"message":"route unavailable"}}\n\n',
            "sse",
            "route unavailable",
        ),
        ("data: partial response\n", "sse", "partial response"),
    ],
)
def test_invalid_stream_retains_evidence_when_no_answer_arrived(
    body, category, excerpt
):
    with pytest.raises(transport.JudgeFailure) as caught:
        streamed(body)
    assert caught.value.category == category
    assert excerpt in caught.value.excerpt


@pytest.mark.parametrize("limit", ["answer", "events", "traffic"])
def test_stream_limits_remain_independent(monkeypatch, limit):
    if limit == "events":
        monkeypatch.setattr(transport, "_MAX_EVENTS", 4)
        body = frame([]) * 5
    elif limit == "traffic":
        monkeypatch.setattr(transport, "_STREAM_LIMIT", 4096)
        body = ": keepalive\n\n" * 500
    else:
        body = frame([{"delta": {"content": "测" * 65536}}]) * 6
    with pytest.raises(transport.JudgeFailure) as caught:
        streamed(body)
    assert caught.value.category == "response_size" and not caught.value.retryable


def test_json_gateway_fallback_preserves_redacted_answer_over_long_reasoning(tmp_path):
    key = "fixture-secret-value"
    payload = {
        "choices": [
            {
                "finish_reason": "stop",
                "message": {
                    "reasoning_content": "private reasoning " * 1000,
                    "content": json.dumps(
                        {"id": "fidelity", "passed": True, "reason": key}
                    ),
                },
            }
        ]
    }
    with judge_server() as server:
        server["behavior"]["fidelity"] = {
            "content_type": "application/json; charset=utf-8",
            "raw": json.dumps(payload),
        }
        outcome = asyncio.run(
            run_verifier_judge(
                parse_judge_config(YAML),
                runtime(tmp_path),
                JudgeSettings(True, server["url"], "fixture", key, stream=True),
            )
        )
    assert outcome["status"] == "complete"
    attempt = json.loads(
        (tmp_path / "verifier_logs/judge/rubric-0001.json").read_text(encoding="utf-8")
    )["attempts"][0]
    assert attempt["response_truncated"]
    assert json.loads(attempt["response"])["reason"] == "[REDACTED]"
    assert "private reasoning" not in attempt["response"]


def test_retry_after_waits_or_preserves_original_error_outside_budget(tmp_path):
    with judge_server() as server:
        server["behavior"]["fidelity"] = [{"status": 429, "retry_after": "1"}, {}]
        config = parse_judge_config(YAML)
        settings = JudgeSettings(True, server["url"], "fixture")
        result = asyncio.run(run_verifier_judge(config, runtime(tmp_path), settings))
        assert result["status"] == "complete" and result["elapsed_sec"] >= 1
        path = tmp_path / "verifier_logs/judge/rubric-0001.json"
        assert (
            json.loads(path.read_text(encoding="utf-8"))["attempts"][0][
                "retry_delay_sec"
            ]
            == 1
        )
        server["behavior"]["fidelity"] = {"status": 503, "retry_after": "600"}
        result = asyncio.run(run_verifier_judge(config, runtime(tmp_path), settings))
        assert result["error_categories"] == {"fidelity": "http"}
        assert "503" in result["errors"]["fidelity"]
        assert len(server["requests"]) == 3
        (attempt,) = json.loads(path.read_text(encoding="utf-8"))["attempts"]
        assert "remaining" in attempt["retry_skipped"]


def test_retry_after_http_dates_and_invalid_values(monkeypatch):
    now = datetime(2026, 1, 1, tzinfo=timezone.utc)

    class FixedClock(datetime):
        @classmethod
        def now(cls, tz):
            return now.astimezone(tz)

    monkeypatch.setattr(transport, "datetime", FixedClock)
    future = format_datetime(now + timedelta(seconds=60), usegmt=True)
    assert transport._retry_after(future) == 60
    assert transport._retry_after("invalid") is None
    assert transport._retry_after("-5") is None
