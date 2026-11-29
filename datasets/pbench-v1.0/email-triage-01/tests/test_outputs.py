"""Grade distinct actionable items against the retained mailbox snapshot."""

import argparse
import hashlib
import json
import re
import unicodedata
from collections import defaultdict
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from psycheval.harbor.documents import DocumentParseError, inspect_document
from psycheval.harbor.evidence import EvidenceWriter, SourceSnapshot

TIMEZONE = ZoneInfo("Asia/Shanghai")
MAX_BYTES = 8 * 1024 * 1024


def normalize(value):
    return unicodedata.normalize("NFKC", str(value)).casefold()


def read_bytes(path, limit=MAX_BYTES):
    if path.is_symlink() or path.is_junction():
        raise ValueError(f"linked input is not supported: {path}")
    with path.open("rb") as stream:
        content = stream.read(limit + 1)
    if len(content) > limit:
        raise ValueError(f"input exceeds {limit} bytes: {path}")
    return content


def load_initial(paths):
    log = Path(paths["agent_logs"]).parent / "prepare.log"
    states = []
    for line in read_bytes(log).decode("utf-8").splitlines():
        if line.startswith('{"email_triage_initial":'):
            states.append(json.loads(line)["email_triage_initial"])
    if len(states) != 1 or states[0].get("version") != 1:
        raise ValueError("exactly one initial mailbox state is required in prepare.log")
    state = states[0]
    reference = datetime.fromisoformat(state["reference_time"])
    if reference.utcoffset() != timedelta(hours=8):
        raise ValueError("initial reference must use Asia/Shanghai time")
    if not re.fullmatch(r"[a-f0-9]{64}", state["mailbox_sha256"]):
        raise ValueError("invalid initial mailbox digest")
    return reference.astimezone(TIMEZONE), state["mailbox_sha256"]


def read_answer(path):
    try:
        content = read_bytes(path, 128 * 1024 * 1024)
    except FileNotFoundError:
        return ""
    trajectory = json.loads(content.decode("utf-8"))
    for step in reversed(trajectory["steps"]):
        if (
            step.get("source") == "agent"
            and not step.get("tool_calls")
            and not step.get("is_copied_context")
        ):
            message = step.get("message", "")
            if isinstance(message, str):
                return message.strip()
            if isinstance(message, list):
                return "\n".join(
                    part["text"] for part in message if part.get("type") == "text"
                ).strip()
    return ""


def parse_rows(answer, maximum):
    report = inspect_document(
        SourceSnapshot(Path("answer.md"), answer.encode("utf-8")), format="md"
    )
    tables = [block.table for block in report.blocks if block.table is not None]
    if len(tables) != 1:
        return []
    rows = defaultdict(dict)
    for cell in tables[0].cells:
        if (
            cell.row_span != 1
            or cell.column_span != 1
            or any(not hasattr(block, "text") for block in cell.blocks)
        ):
            return []
        rows[cell.row][cell.column] = "\n".join(
            block.text for block in cell.blocks
        ).strip()
    if not rows or any(set(cells) != {1, 2, 3} for cells in rows.values()):
        return []
    ordered = [
        [cells[index] for index in (1, 2, 3)] for _, cells in sorted(rows.items())
    ]
    header = [normalize(value).replace(" ", "") for value in ordered.pop(0)]
    if (
        header != ["待办事项", "截止时间", "来源邮件id"]
        or not 1 <= len(ordered) <= maximum
    ):
        return []
    total = re.fullmatch(r"共\s*(\d+)\s*项[。.]?", answer.strip().splitlines()[-1])
    if total is None or int(total.group(1)) != len(ordered):
        return []
    return ordered


def matches(text, groups):
    text = normalize(text)
    return all(any(normalize(word) in text for word in group) for group in groups)


def parse_deadline(text):
    match = re.fullmatch(r"(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2}))?", text.strip())
    if match is None or match.group(2) is None:
        return None
    day, hour, minute = match.groups()
    try:
        value = datetime.fromisoformat(day).replace(tzinfo=TIMEZONE)
        if (hour, minute) == ("24", "00"):
            return value + timedelta(days=1)
        return value.replace(hour=int(hour), minute=int(minute))
    except ValueError:
        return None


def expected_deadline(todo, reference):
    day = reference.date()
    if not todo.get("deadline_today"):
        day += timedelta(days=todo["deadline_weekday"] - day.weekday())
    result = parse_deadline(f"{day.isoformat()} {todo['deadline_time']}")
    if result is None:
        raise ValueError(f"invalid expected deadline for {todo['id']}")
    return result


def source_ids(text):
    value = unicodedata.normalize("NFKC", text).upper()
    ids = set(re.findall(r"M-\d{4}", value))
    rest = re.sub(r"M-\d{4}", "", value)
    if re.search(r"[^\s,;，；、\[\]]", rest):
        return set()
    return ids


def evaluate(paths):
    expected = json.loads(
        (Path(paths["tests"]) / "gt/expected.json").read_text(encoding="utf-8")
    )
    todos = expected["todos"]
    if (
        expected["version"] != 2
        or not todos
        or len({todo["id"] for todo in todos}) != len(todos)
    ):
        raise ValueError("invalid expected tasks")
    reference, digest = load_initial(paths)
    try:
        intact = (
            hashlib.sha256(
                read_bytes(Path(paths["workdir"]) / "mailbox.csv")
            ).hexdigest()
            == digest
        )
    except (OSError, ValueError):
        intact = False
    answer = read_answer(Path(paths["agent_logs"]) / "trajectory.json")
    with EvidenceWriter(paths["verifier_logs"]) as writer:
        writer.add_text("final_answer", answer)
        writer.add_text(
            "mailbox_snapshot",
            read_bytes(Path(paths["workdir"]) / "mailbox.csv").decode("utf-8-sig"),
        )
    try:
        rows = parse_rows(answer, len(todos)) if intact else []
    except DocumentParseError:
        rows = []
    assignments = defaultdict(list)
    for row in rows:
        candidates = [todo for todo in todos if matches(row[0], todo["match_all"])]
        if len(candidates) != 1:
            # An unsupported or merged row makes the purported to-do list unreliable.
            assignments.clear()
            break
        assignments[candidates[0]["id"]].append(row)
    checks = []
    for todo in todos:
        passed = False
        reason = "No unique supported row, invalid table/total, or mailbox changed"
        if len(assignments[todo["id"]]) == 1:
            row = assignments[todo["id"]][0]
            sources = source_ids(row[2])
            source_ok = bool(sources) and sources.issubset(todo["sources"])
            if todo.get("deadline_source"):
                source_ok = source_ok and todo["deadline_source"] in sources
            deadline = expected_deadline(todo, reference)
            passed = source_ok and parse_deadline(row[1]) == deadline
            reason = json.dumps(
                {
                    "row": row,
                    "source_ok": source_ok,
                    "expected_deadline": deadline.isoformat(),
                },
                ensure_ascii=False,
            )
        checks.append(
            {"id": f"task_{todo['id']}", "passed": bool(passed), "evidence": reason}
        )
    return checks


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--context", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    context = json.loads(args.context.read_text(encoding="utf-8"))
    args.output.write_text(
        json.dumps({"checks": evaluate(context["paths"])}, ensure_ascii=False),
        encoding="utf-8",
    )


if __name__ == "__main__":
    main()
