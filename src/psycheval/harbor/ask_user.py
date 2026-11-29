"""Deterministic ask-user policy validation, resolution, CLI dispatch, and evidence."""

from __future__ import annotations

import argparse
import json
import os
import re
import stat
import sys
import tomllib
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

ASK_USER_EVENTS_FILENAME = "ask_user_events.jsonl"
MAX_ASK_USER_CONFIG_BYTES = 256 * 1024
MAX_ASK_USER_RULES = 128
MAX_ASK_USER_KEYWORDS = 64
MAX_ASK_USER_PATTERNS = 32
DEFAULT_MAX_QUESTIONS = 32
MAX_ALLOWED_QUESTIONS = 128
MAX_EVENT_LOG_BYTES = 4 * 1024 * 1024
MAX_EVENTS_READ = 2048

VALID_DEFAULTS = frozenset(("first", "recommended", "fail"))
VALID_RECOMMENDED_FALLBACKS = frozenset(("first", "fail"))
VALID_ACTIONS = frozenset(("select_option", "custom_answer"))
VALID_MATCH_MODES = frozenset(("any", "all"))
VALID_OPTION_FIELDS = frozenset(("label", "description"))
VALID_MULTI_SELECT_MODES = frozenset(("first", "all_matching"))

_RULE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")

_NEGATED_RECOMMENDED_RE = re.compile(
    r"(?:"
    r"\b(?:not|never|un|non[-\s]?|do\s+not|don't)\s*recommended\b"
    r"|\brecommended\s+against\b"
    r"|\bunrecommended\b"
    r"|(?:不|非|勿|暂不|不建议)\s*推荐"
    r")",
    re.IGNORECASE,
)

_DEFAULT_RECOMMENDED_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("bracketed_en", re.compile(r"[\(\[【]\s*recommended\s*[\)\]】]", re.IGNORECASE)),
    (
        "bracketed_zh",
        re.compile(r"[\(（\[【]\s*(?:默认|官方|首选|强烈)?推荐\s*[\)）\]】]"),
    ),
    (
        "badge_en",
        re.compile(r"(?:^|[\s\-—–:|,/])recommended(?:$|[\s\-—–:|,/!.])", re.IGNORECASE),
    ),
    (
        "badge_zh",
        re.compile(
            r"(?:^|[\s\-—–:|,/])(?:默认推荐|官方推荐|首选推荐|强烈推荐|推荐使用|推荐选择|推荐选项|推荐)(?:$|[\s\-—–:|,/：!！。])"
        ),
    ),
)

_TOP_LEVEL_FIELDS = frozenset(
    (
        "default",
        "recommended_fallback",
        "recommended_patterns",
        "default_custom_answer",
        "max_questions",
        "rules",
    )
)
_RULE_FIELDS = frozenset(
    (
        "id",
        "action",
        "question_keywords",
        "option_keywords",
        "answer",
        "question_match",
        "option_match",
        "option_fields",
        "case_sensitive",
        "regex",
        "multi_select",
    )
)


@dataclass(frozen=True)
class AskUserRule:
    id: str
    action: Literal["select_option", "custom_answer"]
    question_keywords: tuple[str, ...] = ()
    option_keywords: tuple[str, ...] = ()
    answer: str | None = None
    question_match: Literal["any", "all"] = "any"
    option_match: Literal["any", "all"] = "any"
    option_fields: tuple[str, ...] = ("label", "description")
    case_sensitive: bool = False
    regex: bool = False
    multi_select: Literal["first", "all_matching"] = "first"

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "id": self.id,
            "action": self.action,
            "question_match": self.question_match,
            "option_match": self.option_match,
            "option_fields": list(self.option_fields),
            "case_sensitive": self.case_sensitive,
            "regex": self.regex,
        }
        if self.question_keywords:
            payload["question_keywords"] = list(self.question_keywords)
        if self.option_keywords:
            payload["option_keywords"] = list(self.option_keywords)
        if self.action == "select_option":
            payload["multi_select"] = self.multi_select
        if self.answer is not None:
            payload["answer"] = self.answer
        return payload


@dataclass(frozen=True)
class AskUserConfig:
    default: Literal["first", "recommended", "fail"] = "first"
    recommended_fallback: Literal["first", "fail"] = "first"
    recommended_patterns: tuple[str, ...] = ()
    default_custom_answer: str | None = None
    max_questions: int = DEFAULT_MAX_QUESTIONS
    rules: tuple[AskUserRule, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "default": self.default,
            "recommended_fallback": self.recommended_fallback,
            "max_questions": self.max_questions,
        }
        if self.recommended_patterns:
            payload["recommended_patterns"] = list(self.recommended_patterns)
        if self.default_custom_answer is not None:
            payload["default_custom_answer"] = self.default_custom_answer
        if self.rules:
            payload["rules"] = [rule.to_dict() for rule in self.rules]
        return payload


@dataclass(frozen=True)
class AskUserOption:
    label: str
    description: str = ""
    value: str | None = None
    recommended: bool | None = None

    @property
    def effective_value(self) -> str:
        return self.value if self.value is not None else self.label

    def to_dict(self) -> dict[str, Any]:
        data: dict[str, Any] = {"label": self.label}
        if self.description:
            data["description"] = self.description
        if self.value is not None and self.value != self.label:
            data["value"] = self.value
        if self.recommended is not None:
            data["recommended"] = self.recommended
        return data


@dataclass(frozen=True)
class AskUserQuestion:
    id: str
    question: str
    header: str = ""
    detail: str = ""
    options: tuple[AskUserOption, ...] = ()
    multi_select: bool = False

    def to_dict(self) -> dict[str, Any]:
        data: dict[str, Any] = {
            "id": self.id,
            "question": self.question,
            "multi_select": self.multi_select,
            "options": [opt.to_dict() for opt in self.options],
        }
        if self.header:
            data["header"] = self.header
        if self.detail:
            data["detail"] = self.detail
        return data


@dataclass(frozen=True)
class QuestionDecision:
    question_id: str
    outcome: Literal["answered", "declined"]
    action: str
    matched_rule_id: str | None = None
    matched_keywords: tuple[str, ...] = ()
    selected_options: tuple[str, ...] = ()
    selected_values: tuple[str, ...] = ()
    custom_answer: str | None = None
    fallback_used: bool = False
    reason: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "question_id": self.question_id,
            "outcome": self.outcome,
            "action": self.action,
            "matched_rule_id": self.matched_rule_id,
            "matched_keywords": list(self.matched_keywords),
            "selected_options": list(self.selected_options),
            "selected_values": list(self.selected_values),
            "custom_answer": self.custom_answer,
            "fallback_used": self.fallback_used,
            "reason": self.reason,
        }


@dataclass(frozen=True)
class AskUserBatchResult:
    sequence: int
    timestamp_utc: str
    decisions: tuple[QuestionDecision, ...]

    @property
    def all_answered(self) -> bool:
        return bool(self.decisions) and all(
            item.outcome == "answered" for item in self.decisions
        )

    @property
    def any_answered(self) -> bool:
        return any(item.outcome == "answered" for item in self.decisions)

    def to_dict(self) -> dict[str, Any]:
        return {
            "sequence": self.sequence,
            "timestamp_utc": self.timestamp_utc,
            "all_answered": self.all_answered,
            "any_answered": self.any_answered,
            "decisions": [item.to_dict() for item in self.decisions],
        }


@dataclass(frozen=True)
class AskUserEvent:
    sequence: int
    timestamp_utc: str
    source: str
    tool_call_id: str | None
    session_id: str | None
    questions: tuple[dict[str, Any], ...]


def _require_nonempty_str(value: Any, *, label: str) -> str:
    if not isinstance(value, str) or not value.strip() or "\x00" in value:
        raise ValueError(f"{label} must be a nonempty NUL-free string")
    return value


def _require_string_list(
    value: Any,
    *,
    label: str,
    maximum: int,
    allow_empty: bool = False,
) -> tuple[str, ...]:
    if not isinstance(value, (list, tuple)):
        raise ValueError(f"{label} must be a list of strings")
    if not allow_empty and not value:
        raise ValueError(f"{label} must not be empty")
    if len(value) > maximum:
        raise ValueError(f"{label} exceeds {maximum} entries")
    result = []
    for index, item in enumerate(value):
        result.append(_require_nonempty_str(item, label=f"{label}[{index}]"))
    return tuple(result)


def _validate_regex_list(
    patterns: Sequence[str], *, label: str, case_sensitive: bool
) -> None:
    flags = 0 if case_sensitive else re.IGNORECASE
    for index, pattern in enumerate(patterns):
        try:
            re.compile(pattern, flags)
        except re.error as exc:
            raise ValueError(f"{label}[{index}] is not a valid regex: {exc}") from exc


def parse_ask_user_config(
    raw: Mapping[str, Any], *, label: str = "ask_user"
) -> AskUserConfig:
    """Strictly validate an ask_user mapping from task.toml or agent kwargs."""
    if not isinstance(raw, Mapping):
        raise ValueError(f"{label} must be a table/mapping")
    unknown = sorted(set(raw) - _TOP_LEVEL_FIELDS)
    if unknown:
        raise ValueError(f"{label} contains unknown fields: {', '.join(unknown)}")
    if "default" not in raw and "rules" not in raw:
        raise ValueError(f"{label} must declare 'default' or 'rules'")

    default = raw.get("default", "first")
    if not isinstance(default, str) or default not in VALID_DEFAULTS:
        raise ValueError(f"{label}.default must be one of {sorted(VALID_DEFAULTS)}")

    recommended_fallback = raw.get("recommended_fallback", "first")
    if (
        not isinstance(recommended_fallback, str)
        or recommended_fallback not in VALID_RECOMMENDED_FALLBACKS
    ):
        raise ValueError(
            f"{label}.recommended_fallback must be one of "
            f"{sorted(VALID_RECOMMENDED_FALLBACKS)}"
        )

    recommended_patterns: tuple[str, ...] = ()
    if "recommended_patterns" in raw and raw["recommended_patterns"] is not None:
        recommended_patterns = _require_string_list(
            raw["recommended_patterns"],
            label=f"{label}.recommended_patterns",
            maximum=MAX_ASK_USER_PATTERNS,
        )
        _validate_regex_list(
            recommended_patterns,
            label=f"{label}.recommended_patterns",
            case_sensitive=False,
        )

    default_custom_answer: str | None = None
    if "default_custom_answer" in raw and raw["default_custom_answer"] is not None:
        default_custom_answer = _require_nonempty_str(
            raw["default_custom_answer"], label=f"{label}.default_custom_answer"
        )

    max_questions = raw.get("max_questions", DEFAULT_MAX_QUESTIONS)
    if (
        type(max_questions) is not int
        or max_questions < 1
        or max_questions > MAX_ALLOWED_QUESTIONS
    ):
        raise ValueError(
            f"{label}.max_questions must be an integer between 1 and "
            f"{MAX_ALLOWED_QUESTIONS}"
        )

    raw_rules = raw.get("rules", ())
    if raw_rules is None:
        raw_rules = ()
    if not isinstance(raw_rules, (list, tuple)):
        raise ValueError(f"{label}.rules must be a list of rule tables")
    if len(raw_rules) > MAX_ASK_USER_RULES:
        raise ValueError(f"{label}.rules exceeds {MAX_ASK_USER_RULES} rules")

    rules: list[AskUserRule] = []
    seen_ids: set[str] = set()
    for index, entry in enumerate(raw_rules):
        rule_label = f"{label}.rules[{index}]"
        if not isinstance(entry, Mapping):
            raise ValueError(f"{rule_label} must be a table/mapping")
        unknown_rule = sorted(set(entry) - _RULE_FIELDS)
        if unknown_rule:
            raise ValueError(
                f"{rule_label} contains unknown fields: {', '.join(unknown_rule)}"
            )
        rule_id = _require_nonempty_str(entry.get("id"), label=f"{rule_label}.id")
        if not _RULE_ID_RE.fullmatch(rule_id):
            raise ValueError(f"{rule_label}.id must match {_RULE_ID_RE.pattern!r}")
        if rule_id in seen_ids:
            raise ValueError(f"{label}.rules contains duplicate id: {rule_id!r}")
        seen_ids.add(rule_id)

        action = entry.get("action")
        if not isinstance(action, str) or action not in VALID_ACTIONS:
            raise ValueError(
                f"{rule_label}.action must be one of {sorted(VALID_ACTIONS)}"
            )

        case_sensitive = entry.get("case_sensitive", False)
        if type(case_sensitive) is not bool:
            raise ValueError(f"{rule_label}.case_sensitive must be a boolean")

        regex = entry.get("regex", False)
        if type(regex) is not bool:
            raise ValueError(f"{rule_label}.regex must be a boolean")

        question_match = entry.get("question_match", "any")
        if (
            not isinstance(question_match, str)
            or question_match not in VALID_MATCH_MODES
        ):
            raise ValueError(
                f"{rule_label}.question_match must be one of {sorted(VALID_MATCH_MODES)}"
            )

        option_match = entry.get("option_match", "any")
        if not isinstance(option_match, str) or option_match not in VALID_MATCH_MODES:
            raise ValueError(
                f"{rule_label}.option_match must be one of {sorted(VALID_MATCH_MODES)}"
            )

        raw_fields = entry.get("option_fields", ("label", "description"))
        option_fields = _require_string_list(
            raw_fields, label=f"{rule_label}.option_fields", maximum=2
        )
        if any(field not in VALID_OPTION_FIELDS for field in option_fields) or len(
            set(option_fields)
        ) != len(option_fields):
            raise ValueError(
                f"{rule_label}.option_fields must contain unique values from "
                f"{sorted(VALID_OPTION_FIELDS)}"
            )

        question_keywords: tuple[str, ...] = ()
        if "question_keywords" in entry and entry["question_keywords"] is not None:
            question_keywords = _require_string_list(
                entry["question_keywords"],
                label=f"{rule_label}.question_keywords",
                maximum=MAX_ASK_USER_KEYWORDS,
            )

        option_keywords: tuple[str, ...] = ()
        if "option_keywords" in entry and entry["option_keywords"] is not None:
            option_keywords = _require_string_list(
                entry["option_keywords"],
                label=f"{rule_label}.option_keywords",
                maximum=MAX_ASK_USER_KEYWORDS,
            )

        if regex:
            if question_keywords:
                _validate_regex_list(
                    question_keywords,
                    label=f"{rule_label}.question_keywords",
                    case_sensitive=case_sensitive,
                )
            if option_keywords:
                _validate_regex_list(
                    option_keywords,
                    label=f"{rule_label}.option_keywords",
                    case_sensitive=case_sensitive,
                )

        answer: str | None = None
        multi_select: Literal["first", "all_matching"] = "first"
        if action == "select_option":
            if not option_keywords:
                raise ValueError(
                    f"{rule_label}.option_keywords is required for action='select_option'"
                )
            if "answer" in entry and entry["answer"] is not None:
                raise ValueError(
                    f"{rule_label}.answer is only allowed for action='custom_answer'"
                )
            raw_ms = entry.get("multi_select", "first")
            if not isinstance(raw_ms, str) or raw_ms not in VALID_MULTI_SELECT_MODES:
                raise ValueError(
                    f"{rule_label}.multi_select must be one of "
                    f"{sorted(VALID_MULTI_SELECT_MODES)}"
                )
            multi_select = raw_ms  # type: ignore[assignment]
        else:
            if not question_keywords and not option_keywords:
                raise ValueError(
                    f"{rule_label} requires question_keywords and/or option_keywords "
                    "for action='custom_answer'"
                )
            if "multi_select" in entry and entry["multi_select"] is not None:
                raise ValueError(
                    f"{rule_label}.multi_select is only allowed for action='select_option'"
                )
            answer = _require_nonempty_str(
                entry.get("answer"), label=f"{rule_label}.answer"
            )

        rules.append(
            AskUserRule(
                id=rule_id,
                action=action,  # type: ignore[arg-type]
                question_keywords=question_keywords,
                option_keywords=option_keywords,
                answer=answer,
                question_match=question_match,  # type: ignore[arg-type]
                option_match=option_match,  # type: ignore[arg-type]
                option_fields=option_fields,
                case_sensitive=case_sensitive,
                regex=regex,
                multi_select=multi_select,
            )
        )

    return AskUserConfig(
        default=default,  # type: ignore[arg-type]
        recommended_fallback=recommended_fallback,  # type: ignore[arg-type]
        recommended_patterns=recommended_patterns,
        default_custom_answer=default_custom_answer,
        max_questions=max_questions,
        rules=tuple(rules),
    )


def coerce_ask_user_config(
    value: object, *, label: str = "ask_user"
) -> AskUserConfig | None:
    """Coerce an optional Agent/Job kwarg into an AskUserConfig."""
    if value is None:
        return None
    if isinstance(value, AskUserConfig):
        return value
    if isinstance(value, str):
        stripped = value.strip()
        if stripped in VALID_DEFAULTS:
            return parse_ask_user_config({"default": stripped}, label=label)
        raise ValueError(
            f"{label} string shorthand must be one of {sorted(VALID_DEFAULTS)}"
        )
    if isinstance(value, Mapping):
        return parse_ask_user_config(value, label=label)
    raise ValueError(
        f"{label} must be None, a default strategy string, a mapping, or AskUserConfig"
    )


def _extract_task_ask_user_document(
    toml_text: str | bytes,
) -> tuple[AskUserConfig | None, dict[str, AskUserConfig], tuple[str, ...]]:
    if isinstance(toml_text, bytes):
        toml_text = toml_text.decode("utf-8")
    try:
        document = tomllib.loads(toml_text)
    except tomllib.TOMLDecodeError as exc:
        raise ValueError(f"Invalid task.toml syntax: {exc}") from exc

    root_config: AskUserConfig | None = None
    if "ask_user" in document:
        root_config = parse_ask_user_config(document["ask_user"], label="[ask_user]")

    step_configs: dict[str, AskUserConfig] = {}
    step_names: list[str] = []
    raw_steps = document.get("steps")
    if isinstance(raw_steps, list):
        for index, step in enumerate(raw_steps):
            if not isinstance(step, Mapping):
                continue
            step_name = step.get("name")
            if isinstance(step_name, str):
                step_names.append(step_name)
            if "ask_user" not in step:
                continue
            if not isinstance(step_name, str) or not step_name.strip():
                raise ValueError(
                    f"steps[{index}].ask_user requires a nonempty step name"
                )
            step_configs[step_name] = parse_ask_user_config(
                step["ask_user"], label=f"steps[{step_name!r}].ask_user"
            )
    return root_config, step_configs, tuple(step_names)


def extract_task_ask_user_configs(
    toml_text: str | bytes,
) -> tuple[AskUserConfig | None, dict[str, AskUserConfig]]:
    """Parse and validate optional [ask_user] and [steps.ask_user] from task.toml."""
    root_config, step_configs, _ = _extract_task_ask_user_document(toml_text)
    return root_config, step_configs


def _read_regular_file_nofollow(path: Path, *, max_bytes: int) -> bytes:
    from .windows import open_read_descriptor

    for candidate in (path, *path.parents):
        if candidate.is_symlink() or (
            hasattr(candidate, "is_junction") and candidate.is_junction()
        ):
            raise ValueError(f"ask_user path traverses a link: {path}")
    info = path.stat(follow_symlinks=False)
    if not stat.S_ISREG(info.st_mode):
        raise ValueError(f"ask_user path is not a regular file: {path}")
    if info.st_size > max_bytes:
        raise ValueError(f"ask_user file exceeds {max_bytes} bytes: {path}")
    with os.fdopen(open_read_descriptor(path), "rb") as stream:
        opened = os.fstat(stream.fileno())
        if (
            not stat.S_ISREG(opened.st_mode)
            or not os.path.samestat(info, opened)
            or getattr(opened, "st_file_attributes", 0)
            & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0)
        ):
            raise ValueError(f"ask_user file identity changed: {path}")
        data = stream.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise ValueError(f"ask_user file exceeds {max_bytes} bytes: {path}")
    return data


def load_task_ask_user_configs(
    task_dir: Path,
    *,
    read_bytes: Callable[[Path], bytes] | None = None,
) -> tuple[AskUserConfig | None, dict[str, AskUserConfig], tuple[str, ...]]:
    """Read task.toml under task_dir safely and return ask_user configs and step names."""
    config_path = task_dir / "task.toml"
    if not config_path.exists():
        return None, {}, ()
    raw_bytes = (
        read_bytes(config_path)
        if read_bytes is not None
        else _read_regular_file_nofollow(config_path, max_bytes=2 * 1024 * 1024)
    )
    return _extract_task_ask_user_document(raw_bytes)


def reject_unsupported_ask_user(environment: object, agent_name: str) -> None:
    """Fail fast when an unsupported agent receives a Task declaring [ask_user]."""
    if getattr(environment, "has_ask_user_policy", False):
        raise ValueError(f"{agent_name} does not support task.toml [ask_user] policies")


def _keyword_matches(
    text: str, keyword: str, *, case_sensitive: bool, regex: bool
) -> bool:
    if not text:
        return False
    if regex:
        flags = 0 if case_sensitive else re.IGNORECASE
        return re.search(keyword, text, flags) is not None
    if case_sensitive:
        return keyword in text
    return keyword.casefold() in text.casefold()


def _match_keywords(
    text: str,
    keywords: Sequence[str],
    *,
    match_mode: Literal["any", "all"],
    case_sensitive: bool,
    regex: bool,
) -> tuple[bool, list[str]]:
    hits = [
        kw
        for kw in keywords
        if _keyword_matches(text, kw, case_sensitive=case_sensitive, regex=regex)
    ]
    if match_mode == "all":
        return len(hits) == len(keywords), hits
    return bool(hits), hits


def _option_text(option: AskUserOption, fields: Sequence[str]) -> str:
    parts = []
    if "label" in fields and option.label:
        parts.append(option.label)
    if "description" in fields and option.description:
        parts.append(option.description)
    return "\n".join(parts)


def _matches_recommended_text(text: str, custom_patterns: Sequence[str]) -> str | None:
    if not text:
        return None
    sanitized = _NEGATED_RECOMMENDED_RE.sub(" ", text)
    if custom_patterns:
        for pattern in custom_patterns:
            if re.search(pattern, sanitized, re.IGNORECASE):
                return f"custom:{pattern}"
        return None
    for name, compiled in _DEFAULT_RECOMMENDED_PATTERNS:
        if compiled.search(sanitized):
            return name
    return None


def _is_negated_recommended(option: AskUserOption) -> bool:
    if option.recommended is False:
        return True
    return bool(
        (option.label and _NEGATED_RECOMMENDED_RE.search(option.label))
        or (option.description and _NEGATED_RECOMMENDED_RE.search(option.description))
    )


def _find_recommended_option(
    options: Sequence[AskUserOption], custom_patterns: Sequence[str]
) -> tuple[AskUserOption, str] | None:
    for option in options:
        if option.recommended is True:
            return option, "explicit_flag"
    for option in options:
        if option.recommended is False:
            continue
        match = _matches_recommended_text(option.label, custom_patterns)
        if match is not None:
            return option, f"label:{match}"
    for option in options:
        if option.recommended is False:
            continue
        match = _matches_recommended_text(option.description, custom_patterns)
        if match is not None:
            return option, f"description:{match}"
    return None


def resolve_question(
    config: AskUserConfig, question: AskUserQuestion
) -> QuestionDecision:
    """Deterministically resolve one normalized question under config."""
    question_text = "\n".join(
        part for part in (question.header, question.question, question.detail) if part
    )

    for rule in config.rules:
        q_hits: list[str] = []
        if rule.question_keywords:
            q_matched, q_hits = _match_keywords(
                question_text,
                rule.question_keywords,
                match_mode=rule.question_match,
                case_sensitive=rule.case_sensitive,
                regex=rule.regex,
            )
            if not q_matched:
                continue

        if rule.action == "select_option":
            if not question.options:
                continue
            matched_options: list[AskUserOption] = []
            opt_hits: list[str] = []
            for option in question.options:
                opt_text = _option_text(option, rule.option_fields)
                matched, hits = _match_keywords(
                    opt_text,
                    rule.option_keywords,
                    match_mode=rule.option_match,
                    case_sensitive=rule.case_sensitive,
                    regex=rule.regex,
                )
                if matched:
                    matched_options.append(option)
                    for kw in hits:
                        if kw not in opt_hits:
                            opt_hits.append(kw)
                    if not (
                        question.multi_select and rule.multi_select == "all_matching"
                    ):
                        break
            if not matched_options:
                continue
            return QuestionDecision(
                question_id=question.id,
                outcome="answered",
                action="select_option",
                matched_rule_id=rule.id,
                matched_keywords=tuple((*q_hits, *opt_hits)),
                selected_options=tuple(opt.label for opt in matched_options),
                selected_values=tuple(opt.effective_value for opt in matched_options),
                reason=f"matched select_option rule '{rule.id}'",
            )

        # rule.action == "custom_answer"
        opt_hits = []
        if rule.option_keywords:
            if not question.options:
                continue
            option_texts = [
                _option_text(opt, rule.option_fields) for opt in question.options
            ]
            for kw in rule.option_keywords:
                if any(
                    _keyword_matches(
                        text,
                        kw,
                        case_sensitive=rule.case_sensitive,
                        regex=rule.regex,
                    )
                    for text in option_texts
                ):
                    opt_hits.append(kw)
            if rule.option_match == "all":
                if len(opt_hits) != len(rule.option_keywords):
                    continue
            elif not opt_hits:
                continue
        return QuestionDecision(
            question_id=question.id,
            outcome="answered",
            action="custom_answer",
            matched_rule_id=rule.id,
            matched_keywords=tuple((*q_hits, *opt_hits)),
            custom_answer=rule.answer,
            reason=f"matched custom_answer rule '{rule.id}'",
        )

    # No rule matched — fall back to defaults.
    if not question.options:
        if config.default_custom_answer is not None:
            return QuestionDecision(
                question_id=question.id,
                outcome="answered",
                action="default_custom_answer",
                custom_answer=config.default_custom_answer,
                fallback_used=True,
                reason="answered optionless question via default_custom_answer",
            )
        return QuestionDecision(
            question_id=question.id,
            outcome="declined",
            action="fail",
            reason="no options offered and no matching custom_answer rule or default_custom_answer",
        )

    if config.default == "fail":
        return QuestionDecision(
            question_id=question.id,
            outcome="declined",
            action="fail",
            reason="no rule matched and default is 'fail'",
        )

    if config.default == "first":
        chosen = question.options[0]
        return QuestionDecision(
            question_id=question.id,
            outcome="answered",
            action="default_first",
            selected_options=(chosen.label,),
            selected_values=(chosen.effective_value,),
            reason="selected first option by default",
        )

    # config.default == "recommended"
    recommended = _find_recommended_option(
        question.options, config.recommended_patterns
    )
    if recommended is not None:
        chosen, match_detail = recommended
        return QuestionDecision(
            question_id=question.id,
            outcome="answered",
            action="default_recommended",
            selected_options=(chosen.label,),
            selected_values=(chosen.effective_value,),
            reason=f"selected recommended option ({match_detail})",
        )

    if config.recommended_fallback == "fail":
        return QuestionDecision(
            question_id=question.id,
            outcome="declined",
            action="fail",
            fallback_used=True,
            reason="no recommended option found and recommended_fallback is 'fail'",
        )

    chosen = next(
        (opt for opt in question.options if not _is_negated_recommended(opt)), None
    )
    if chosen is None:
        return QuestionDecision(
            question_id=question.id,
            outcome="declined",
            action="fail",
            fallback_used=True,
            reason="no recommended option found and all options are marked not recommended",
        )
    return QuestionDecision(
        question_id=question.id,
        outcome="answered",
        action="default_recommended",
        selected_options=(chosen.label,),
        selected_values=(chosen.effective_value,),
        fallback_used=True,
        reason="no recommended option found; fell back to first non-negated option",
    )


def normalize_questions(
    raw_questions: Sequence[Mapping[str, Any]],
) -> tuple[AskUserQuestion, ...]:
    """Normalize raw agent question dictionaries into AskUserQuestion records."""
    normalized: list[AskUserQuestion] = []
    for index, raw in enumerate(raw_questions):
        if not isinstance(raw, Mapping):
            continue
        qid = raw.get("id")
        if not isinstance(qid, str) or not qid:
            qid = f"q_{index}"
        question_text = raw.get("question")
        if not isinstance(question_text, str):
            question_text = str(question_text or "")
        header = raw.get("header")
        header_text = header if isinstance(header, str) else ""
        detail = raw.get("detail")
        detail_text = detail if isinstance(detail, str) else ""
        multi_select = bool(
            raw.get("multi_select", raw.get("multiSelect", raw.get("multiple", False)))
        )
        raw_options = raw.get("options")
        options: list[AskUserOption] = []
        if isinstance(raw_options, (list, tuple)):
            for opt in raw_options:
                if isinstance(opt, str):
                    if opt.strip():
                        options.append(AskUserOption(label=opt))
                elif isinstance(opt, Mapping):
                    label = opt.get("label")
                    if not isinstance(label, str) or not label:
                        continue
                    desc = opt.get("description")
                    desc_text = desc if isinstance(desc, str) else ""
                    val = opt.get("value")
                    val_text = val if isinstance(val, str) else None
                    rec = opt.get("recommended")
                    rec_flag = rec if type(rec) is bool else None
                    options.append(
                        AskUserOption(
                            label=label,
                            description=desc_text,
                            value=val_text,
                            recommended=rec_flag,
                        )
                    )
        normalized.append(
            AskUserQuestion(
                id=qid,
                question=question_text,
                header=header_text,
                detail=detail_text,
                options=tuple(options),
                multi_select=multi_select,
            )
        )
    return tuple(normalized)


_TRUNCATION_RESERVE_BYTES = 256


def _parse_jsonl_records(raw: bytes, *, strict: bool) -> list[dict[str, Any]]:
    text = raw.decode("utf-8")
    terminated = text.endswith("\n")
    raw_lines = text.split("\n")
    last_nonempty = max(
        (idx for idx, line in enumerate(raw_lines) if line.strip()), default=-1
    )
    records: list[dict[str, Any]] = []
    for index, raw_line in enumerate(raw_lines):
        line = raw_line.strip()
        if not line:
            continue
        try:
            data = json.loads(line)
        except json.JSONDecodeError as exc:
            if not strict or (index == last_nonempty and not terminated):
                break
            raise ValueError("ask_user_events.jsonl contains malformed JSON") from exc
        if not isinstance(data, dict):
            if not strict:
                continue
            raise ValueError("ask_user_events.jsonl line must be a JSON object")
        records.append(data)
    return records


class AskUserSession:
    """Stateful session resolving question batches and appending JSONL evidence."""

    def __init__(
        self,
        config: AskUserConfig,
        *,
        events_path: Path | None = None,
        state_path: Path | None = None,
        max_log_bytes: int = MAX_EVENT_LOG_BYTES,
    ) -> None:
        self.config = config
        self.events_path = events_path
        self.state_path = state_path
        self.max_log_bytes = max_log_bytes
        self._sequence = 0
        self._questions_seen = 0
        self._truncated = False
        self._budget_exhausted_logged = False
        self._load_existing_state()

    def _load_existing_state(self) -> None:
        if self.state_path is not None and self.state_path.is_file():
            try:
                raw_state = json.loads(self.state_path.read_text(encoding="utf-8"))
                if isinstance(raw_state, dict):
                    seq = raw_state.get("sequence")
                    seen = raw_state.get("questions_seen")
                    if type(seq) is int and seq >= 0:
                        self._sequence = seq
                    if type(seen) is int and seen >= 0:
                        self._questions_seen = seen
                    self._truncated = bool(raw_state.get("truncated", False))
                    self._budget_exhausted_logged = bool(
                        raw_state.get("budget_exhausted_logged", False)
                    )
                    return
            except (OSError, ValueError):
                pass
        if self.events_path is None or not self.events_path.is_file():
            return
        try:
            raw = self.events_path.read_bytes()
            for record in _parse_jsonl_records(raw, strict=False):
                seq = record.get("sequence")
                if type(seq) is int and seq > self._sequence:
                    self._sequence = seq
                if record.get("truncated") is True:
                    self._truncated = True
                    continue
                questions = record.get("questions")
                if isinstance(questions, list):
                    self._questions_seen += len(questions)
                    if any(
                        isinstance(q, dict)
                        and isinstance(q.get("decision"), dict)
                        and q["decision"].get("action") == "max_questions_exceeded"
                        for q in questions
                    ):
                        self._budget_exhausted_logged = True
        except (OSError, ValueError):
            pass

    def _save_state(self) -> None:
        if self.state_path is None:
            return
        self.state_path.parent.mkdir(parents=True, exist_ok=True)
        payload = (
            json.dumps(
                {
                    "sequence": self._sequence,
                    "questions_seen": self._questions_seen,
                    "truncated": self._truncated,
                    "budget_exhausted_logged": self._budget_exhausted_logged,
                },
                separators=(",", ":"),
            )
            + "\n"
        )
        temp_path = self.state_path.with_suffix(".tmp")
        temp_path.write_text(payload, encoding="utf-8")
        temp_path.replace(self.state_path)

    def answer_batch(
        self,
        questions: Sequence[AskUserQuestion],
        *,
        source: str,
        tool_call_id: str | None = None,
        session_id: str | None = None,
    ) -> AskUserBatchResult:
        timestamp = datetime.now(UTC).isoformat()
        if not questions:
            return AskUserBatchResult(
                sequence=self._sequence,
                timestamp_utc=timestamp,
                decisions=(),
            )

        if self._questions_seen >= self.config.max_questions:
            decisions = tuple(
                QuestionDecision(
                    question_id=question.id,
                    outcome="declined",
                    action="max_questions_exceeded",
                    reason=(
                        f"exceeded max_questions budget ({self.config.max_questions})"
                    ),
                )
                for question in questions
            )
            self._questions_seen += len(questions)
            if not self._budget_exhausted_logged:
                self._sequence += 1
                self._budget_exhausted_logged = True
                self._append_record(
                    {
                        "sequence": self._sequence,
                        "timestamp_utc": timestamp,
                        "source": source,
                        "tool_call_id": tool_call_id,
                        "session_id": session_id,
                        "questions": [
                            {**question.to_dict(), "decision": decision.to_dict()}
                            for question, decision in zip(
                                questions, decisions, strict=True
                            )
                        ],
                    }
                )
            self._save_state()
            return AskUserBatchResult(
                sequence=self._sequence,
                timestamp_utc=timestamp,
                decisions=decisions,
            )

        self._sequence += 1
        decisions_list: list[QuestionDecision] = []
        recorded_questions: list[dict[str, Any]] = []

        for question in questions:
            if self._questions_seen >= self.config.max_questions:
                decision = QuestionDecision(
                    question_id=question.id,
                    outcome="declined",
                    action="max_questions_exceeded",
                    reason=(
                        f"exceeded max_questions budget ({self.config.max_questions})"
                    ),
                )
                self._budget_exhausted_logged = True
            else:
                decision = resolve_question(self.config, question)
            self._questions_seen += 1
            decisions_list.append(decision)
            recorded_questions.append(
                {
                    **question.to_dict(),
                    "decision": decision.to_dict(),
                }
            )

        record = {
            "sequence": self._sequence,
            "timestamp_utc": timestamp,
            "source": source,
            "tool_call_id": tool_call_id,
            "session_id": session_id,
            "questions": recorded_questions,
        }
        self._append_record(record)
        self._save_state()
        return AskUserBatchResult(
            sequence=self._sequence,
            timestamp_utc=timestamp,
            decisions=tuple(decisions_list),
        )

    def _append_record(self, record: dict[str, Any]) -> None:
        if self.events_path is None or self._truncated:
            return
        line = (
            json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n"
        ).encode("utf-8")
        self.events_path.parent.mkdir(parents=True, exist_ok=True)
        current_size = (
            self.events_path.stat().st_size if self.events_path.exists() else 0
        )
        soft_limit = max(0, self.max_log_bytes - _TRUNCATION_RESERVE_BYTES)
        if current_size + len(line) > soft_limit:
            self._truncated = True
            marker = (
                json.dumps(
                    {
                        "truncated": True,
                        "sequence": record.get("sequence", self._sequence),
                        "timestamp_utc": record.get(
                            "timestamp_utc", datetime.now(UTC).isoformat()
                        ),
                        "source": record.get("source", ""),
                        "questions": [],
                    },
                    ensure_ascii=False,
                    separators=(",", ":"),
                )
                + "\n"
            ).encode("utf-8")
            if current_size + len(marker) <= self.max_log_bytes:
                with self.events_path.open("ab") as handle:
                    handle.write(marker)
                    handle.flush()
            return
        with self.events_path.open("ab") as handle:
            handle.write(line)
            handle.flush()


def load_ask_user_events(agent_logs_dir: Path) -> list[AskUserEvent]:
    """Read retained agent/ask_user_events.jsonl safely for graders and inspection."""
    path = Path(agent_logs_dir) / ASK_USER_EVENTS_FILENAME
    if not path.exists():
        return []
    raw = _read_regular_file_nofollow(path, max_bytes=MAX_EVENT_LOG_BYTES)
    events: list[AskUserEvent] = []
    for data in _parse_jsonl_records(raw, strict=True):
        if data.get("truncated") is True:
            continue
        if len(events) >= MAX_EVENTS_READ:
            break
        questions = data.get("questions")
        if not isinstance(questions, list):
            raise ValueError("ask_user_events.jsonl record missing questions array")
        events.append(
            AskUserEvent(
                sequence=int(data.get("sequence", len(events) + 1)),
                timestamp_utc=str(data.get("timestamp_utc", "")),
                source=str(data.get("source", "")),
                tool_call_id=(
                    str(data["tool_call_id"])
                    if data.get("tool_call_id") is not None
                    else None
                ),
                session_id=(
                    str(data["session_id"])
                    if data.get("session_id") is not None
                    else None
                ),
                questions=tuple(q for q in questions if isinstance(q, dict)),
            )
        )
    return events


def summarize_ask_user_events(agent_logs_dir: Path, *, enabled: bool) -> dict[str, Any]:
    """Return a compact, bounded metadata summary for trajectory/context attachment."""
    events = load_ask_user_events(agent_logs_dir)
    total_questions = 0
    answered = 0
    declined = 0
    for event in events:
        for question in event.questions:
            total_questions += 1
            decision = question.get("decision")
            if isinstance(decision, dict) and decision.get("outcome") == "answered":
                answered += 1
            else:
                declined += 1
    return {
        "enabled": enabled,
        "total_calls": len(events),
        "total_questions": total_questions,
        "answered_questions": answered,
        "declined_questions": declined,
        "events_file": ASK_USER_EVENTS_FILENAME if events else None,
    }


def _main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Evaluate one normalized ask-user batch against a policy."
    )
    parser.add_argument("--policy", type=Path, required=False, default=None)
    parser.add_argument("--events", type=Path, required=True)
    parser.add_argument("--state", type=Path, required=False, default=None)
    parser.add_argument("--source", type=str, required=True)
    args = parser.parse_args(argv)

    request_limit = MAX_ASK_USER_CONFIG_BYTES * 2
    request_raw = sys.stdin.buffer.read(request_limit + 1)
    if len(request_raw) > request_limit:
        raise ValueError("ask_user request exceeds byte limit")
    payload = json.loads(request_raw.decode("utf-8"))
    if not isinstance(payload, Mapping):
        raise ValueError("ask_user request payload must be a JSON object")

    if "policy" in payload and payload["policy"] is not None:
        config = parse_ask_user_config(payload["policy"])
    elif args.policy is not None:
        policy_data = json.loads(
            _read_regular_file_nofollow(
                args.policy, max_bytes=MAX_ASK_USER_CONFIG_BYTES
            ).decode("utf-8")
        )
        config = parse_ask_user_config(policy_data)
    else:
        raise ValueError("ask_user CLI requires stdin 'policy' or --policy")

    raw_questions = payload.get("questions")
    if not isinstance(raw_questions, list):
        raise ValueError("ask_user request requires a questions list")
    questions = normalize_questions(raw_questions)
    session = AskUserSession(config, events_path=args.events, state_path=args.state)
    result = session.answer_batch(
        questions,
        source=args.source,
        tool_call_id=(
            str(payload["tool_call_id"])
            if payload.get("tool_call_id") is not None
            else None
        ),
        session_id=(
            str(payload["session_id"])
            if payload.get("session_id") is not None
            else None
        ),
    )
    encoded = (
        json.dumps(result.to_dict(), ensure_ascii=False, separators=(",", ":")) + "\n"
    ).encode("utf-8")
    sys.stdout.buffer.write(encoded)
    sys.stdout.buffer.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(_main())
