"""Bounded Chat Completions transport and binary rubric response decoding."""

from __future__ import annotations

import asyncio
import codecs
import io
import json
import math
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime

import httpx

from ._judge_settings import JudgeSettings

_JSON_LIMIT = 1024 * 1024
_STREAM_LIMIT = 64 * _JSON_LIMIT
_EVENT_CHARS = 2 * _JSON_LIMIT
_MAX_EVENTS = 65536
EXCERPT_CHARS = 4096


@dataclass(frozen=True)
class Completion:
    content: str
    finish_reason: object
    usage: object
    diagnostic: str
    abbreviated: bool = False


class JudgeFailure(Exception):
    def __init__(
        self,
        category: str,
        message: str,
        *,
        retryable: bool = False,
        status: int | None = None,
        excerpt: str | None = None,
        retry_after: float | None = None,
    ):
        super().__init__(message)
        self.category = category
        self.retryable = retryable
        self.status = status
        self.excerpt = excerpt
        self.retry_after = retry_after


def _strict_json(text: str):
    def mapping(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("duplicate response key")
            result[key] = value
        return result

    def invalid(value):
        raise ValueError("nonfinite JSON number")

    def finite(value):
        number = float(value)
        if not math.isfinite(number):
            invalid(value)
        return number

    try:
        return json.loads(
            text, object_pairs_hook=mapping, parse_constant=invalid, parse_float=finite
        )
    except (ValueError, RecursionError) as exc:
        raise JudgeFailure(
            "json", "invalid model response JSON", retryable=True
        ) from exc


def _extract_response_text(content: object) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        pieces = [
            part["text"]
            for part in content
            if isinstance(part, dict)
            and part.get("type") == "text"
            and isinstance(part.get("text"), str)
        ]
        if pieces:
            return "".join(pieces)
    raise ValueError("unsupported response content")


def _finish(reason):
    if reason != "stop":
        label = (
            reason
            if reason in ("length", "content_filter", "tool_calls", "function_call")
            else "missing or invalid"
        )
        raise JudgeFailure(
            "finish_reason", f"model finish_reason={label}", retryable=True
        )


def _completion(body: str) -> Completion:
    try:
        payload = _strict_json(body)
        choices = payload["choices"]
        if not isinstance(choices, list) or len(choices) != 1:
            raise ValueError
        choice = choices[0]
        message = choice["message"]
        content = _extract_response_text(message["content"])
    except (AttributeError, KeyError, TypeError, ValueError, JudgeFailure) as exc:
        category = "json" if isinstance(exc, JudgeFailure) else "response_schema"
        raise JudgeFailure(
            category,
            "invalid model response " + ("JSON" if category == "json" else "envelope"),
            retryable=True,
            status=200,
            excerpt=body,
        ) from exc
    abbreviated = len(body) > EXCERPT_CHARS or "reasoning_content" in message
    return Completion(
        content,
        choice.get("finish_reason"),
        payload.get("usage"),
        content if abbreviated else body,
        abbreviated,
    )


def assess_response(completion: Completion, rubric_id: str) -> dict:
    _finish(completion.finish_reason)
    result = _strict_json(completion.content)
    if not (
        isinstance(result, dict)
        and result.get("id") == rubric_id
        and type(result.get("passed")) is bool
        and isinstance(result.get("reason"), str)
        and result["reason"].strip()
    ):
        raise JudgeFailure("rubric_schema", "invalid rubric result", retryable=True)
    return {key: result[key] for key in ("id", "passed", "reason")}


async def _bounded_bytes(response, limit):
    size = 0
    async for chunk in response.aiter_bytes():
        size += len(chunk)
        if size > limit:
            raise JudgeFailure(
                "response_size",
                f"model response exceeds {limit // _JSON_LIMIT} MiB",
                status=response.status_code,
            )
        for offset in range(0, len(chunk), 65536):
            yield chunk[offset : offset + 65536]


async def _events(chunks):
    # Normalize CR, CRLF and LF even when a newline or UTF-8 code point spans reads.
    decoder = io.IncrementalNewlineDecoder(
        codecs.getincrementaldecoder("utf-8-sig")(), True
    )
    partial = []
    partial_chars = event_chars = 0
    data = []
    async for chunk in chunks:
        lines = decoder.decode(chunk).split("\n")
        partial_chars += len(lines[0])
        if partial_chars > _EVENT_CHARS:
            raise JudgeFailure("response_size", "SSE line exceeds size limit")
        partial.append(lines[0])
        if len(lines) == 1:
            continue
        lines[0] = "".join(partial)
        partial = [lines.pop()]
        partial_chars = len(partial[0])
        if partial_chars > _EVENT_CHARS:
            raise JudgeFailure("response_size", "SSE line exceeds size limit")
        for line in lines:
            event_chars += len(line) + 1
            if event_chars > _EVENT_CHARS:
                raise JudgeFailure("response_size", "SSE event exceeds size limit")
            if not line:
                event_chars = 0
            if not line and data:
                yield "\n".join(data)
                data.clear()
            elif line == "data" or line.startswith("data:"):
                data.append(line[5:].removeprefix(" "))
    tail = "".join(partial) + decoder.decode(b"", final=True)
    if tail == "\n" and data:
        yield "\n".join(data)
    elif tail or data:
        raise JudgeFailure(
            "sse",
            "incomplete SSE event",
            retryable=True,
            excerpt="\n".join([*data, tail]) if data else tail,
        )


async def _stream_response(chunks):
    parts = []
    finish = usage = None
    size = count = 0
    event = ""
    try:
        async for event in _events(chunks):
            count += 1
            if count > _MAX_EVENTS:
                raise JudgeFailure("response_size", "SSE event count exceeds limit")
            if event == "[DONE]":
                break
            frame = _strict_json(event)
            if frame.get("error") is not None:
                raise JudgeFailure(
                    "sse",
                    "gateway returned an SSE error",
                    retryable=True,
                    excerpt=event,
                )
            choices = frame["choices"]
            if frame.get("usage") is not None:
                usage = frame["usage"]
            if choices == []:
                continue
            if not isinstance(choices, list) or len(choices) != 1 or finish is not None:
                raise ValueError("unexpected choice")
            choice = choices[0]
            if choice.get("index", 0) != 0:
                raise ValueError("unexpected choice index")
            delta = choice["delta"]
            if delta.get("content") is not None:
                text = _extract_response_text(delta["content"])
                size += len(text.encode("utf-8"))
                if size > _JSON_LIMIT:
                    raise JudgeFailure("response_size", "model answer exceeds 1 MiB")
                parts.append(text)
            finish = choice.get("finish_reason")
    except JudgeFailure as exc:
        exc.status = 200
        if exc.excerpt is None:
            exc.excerpt = "".join(parts) or (event if exc.category == "json" else "")
        raise
    except (ValueError, KeyError, TypeError, AttributeError) as exc:
        raise JudgeFailure(
            "sse",
            "invalid SSE event",
            retryable=True,
            status=200,
            excerpt="".join(parts) or event,
        ) from exc
    content = "".join(parts)
    return Completion(content, finish, usage, content)


def _retry_after(value: str | None) -> float | None:
    if not value:
        return None
    value = value.strip()
    if value.isascii() and value.isdecimal():
        return float(value)
    try:
        when = parsedate_to_datetime(value)
        if when.tzinfo is None:
            return None
        return max(0.0, (when - datetime.now(timezone.utc)).total_seconds())
    except (TypeError, ValueError, OverflowError):
        return None


def _http_failure(response, body, messages, settings):
    status = response.status_code
    hint = ""
    if status in {406, 415} and any(
        part.get("type") == "image_url"
        for message in messages
        if isinstance(message["content"], list)
        for part in message["content"]
    ):
        hint = " for image evidence; check the model and route support multimodal input"
    elif (
        400 <= status < 500
        and not settings.stream
        and re.search(
            r"\bstream(?:ing)?[ -]only|requires? stream|only supports? stream|\bstream(?:ing)?\b.{0,32}\b(required|true)\b|route missed for model",
            body,
            re.IGNORECASE,
        )
    ):
        hint = "; check the model route and enable Stream responses in the Judge profile or PEVAL_JUDGE_STREAM=true for verifier.env"
    return JudgeFailure(
        "http",
        f"model HTTP status {status}{hint}",
        retryable=status == 429 or 500 <= status < 600,
        status=status,
        excerpt=body,
        retry_after=_retry_after(response.headers.get("Retry-After")),
    )


async def request(
    client: httpx.AsyncClient, settings: JudgeSettings, messages: list[dict]
) -> Completion:
    payload = {
        "model": settings.model,
        "messages": messages,
        "response_format": {"type": "json_object"},
        "stream": settings.stream,
    }
    if settings.stream:
        payload["stream_options"] = {"include_usage": True}
    if settings.reasoning_effort is not None:
        payload["reasoning_effort"] = settings.reasoning_effort
    status = None
    try:
        async with asyncio.timeout(settings.request_timeout):
            async with client.stream(
                "POST", settings.base_url + "/chat/completions", json=payload
            ) as response:
                status = response.status_code
                media_type = (
                    response.headers.get("Content-Type", "")
                    .partition(";")[0]
                    .strip()
                    .lower()
                )
                json_response = media_type == "application/json" or media_type.endswith(
                    "+json"
                )
                if settings.stream and status == 200 and not json_response:
                    return await _stream_response(
                        _bounded_bytes(response, _STREAM_LIMIT)
                    )
                body = bytearray()
                try:
                    async for chunk in _bounded_bytes(response, _JSON_LIMIT):
                        body.extend(chunk)
                except JudgeFailure:
                    if status != 200:
                        raise _http_failure(response, "", messages, settings) from None
                    raise
                if status != 200:
                    raise _http_failure(
                        response,
                        body.decode("utf-8", errors="replace"),
                        messages,
                        settings,
                    )
                try:
                    return _completion(body.decode("utf-8"))
                except UnicodeDecodeError as exc:
                    raise JudgeFailure(
                        "encoding",
                        "invalid model response UTF-8",
                        retryable=True,
                        status=response.status_code,
                    ) from exc
    except (httpx.RequestError, TimeoutError) as exc:
        if isinstance(exc, (TimeoutError, httpx.TimeoutException)):
            category = "timeout"
        elif isinstance(exc, httpx.DecodingError):
            category = "encoding"
        else:
            category = "transport"
        stage = (
            "reading the model response"
            if status is not None
            else "waiting for model response headers"
        )
        raise JudgeFailure(
            category,
            f"{type(exc).__name__} while {stage}",
            retryable=True,
            status=status,
        ) from exc
