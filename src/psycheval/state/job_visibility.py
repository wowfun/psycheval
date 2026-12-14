"""Workspace-shared Leaderboard filters, scoped to physical Jobs and managed runs."""

import hashlib
import json
from contextlib import contextmanager
from pathlib import Path

from psycheval.file_access import blocking_file_lease
from psycheval.jobs.storage import read_bytes, safe_path, write_text
from psycheval.state.collections import CollectionConflict, directory_identity
from psycheval.state.jobs import managed_config, records
from psycheval.state.numeric_filters import NumericFilter

FIELDS = {
    "dataset": "dataset",
    "agent": "agent_name",
    "model": "model",
    "task": "task_name",
    "result": "status",
    "score": "score",
}


def visibility_inputs(row):
    """Inputs to root_field and physical family membership for one catalog row."""
    return (
        row["source_key"],
        row.get("last_status") == "missing",
        row.get("dataset_id"),
        *(row.get(key) for key in FIELDS.values()),
        row.get("step_name"),
        row.get("harbor_trial_evaluation"),
        row.get("root_agent"),
    )


def root_field(field):
    if field == "dataset":
        return "cells.dataset"
    key = FIELDS[field]
    current = f"json_extract(row_json, '$.{key}')"
    if field in ("score", "result", "agent", "model"):
        root = (
            "harbor_trial_evaluation" if field in ("score", "result") else "root_agent"
        )
        return f"CASE WHEN json_extract(row_json, '$.step_name') IS NOT NULL THEN json_extract(row_json, '$.{root}.{key}') ELSE {current} END"
    return current


def validate_rule(rule):
    if rule is None:
        return None
    if (
        not isinstance(rule, dict)
        or set(rule) != {"mode", "conditions"}
        or rule["mode"] not in ("include", "exclude")
    ):
        raise ValueError("Invalid Job visibility rule")
    conditions = rule["conditions"]
    if not isinstance(conditions, dict) or not conditions:
        raise ValueError("Select at least one valid condition")
    if unknown := set(conditions) - FIELDS.keys():
        raise ValueError("Unknown Job filter fields: " + ", ".join(sorted(unknown)))
    for field, values in conditions.items():
        if field == "score":
            NumericFilter.parse(values)
        elif (
            not isinstance(values, list)
            or not values
            or len(values) > 4096
            or not all(isinstance(v, str) and v and len(v) <= 2048 for v in values)
        ):
            raise ValueError("Invalid Job filter values")
    return rule


def evaluate_job_rule(
    connection, prefixes, rule, *, preview=False, include_options=True
):
    """Decide visibility once for every physical root, across mount and step rows."""
    conditions = rule["conditions"] if rule else {}
    fields = FIELDS if preview and include_options else conditions
    projection = "".join(f", {root_field(k)} AS {k}" for k in fields)
    families = {}
    for prefix in sorted(set(prefixes)):
        # Each prefix ends in '/'. '0' is the next character in SQLite BINARY order.
        rows = connection.execute(
            "SELECT source_key, source_ref" + projection + " FROM cells "
            "WHERE source_ref >= ? AND source_ref < ? AND last_status != 'missing' "
            "ORDER BY source_ref",
            (prefix, prefix[:-1] + "0"),
        )
        for row in rows:
            ref = row["source_ref"]
            trial = (
                ref[len(prefix) :].partition("/")[0]
                if prefix.startswith("harbor/")
                else ref
            )
            families.setdefault(trial, []).append(row)

    options = {field: set() for field in fields if field != "score"}
    selected = {
        field: set(values) for field, values in conditions.items() if field != "score"
    }
    score = NumericFilter.parse(conditions["score"]) if "score" in conditions else None
    visible, excluded = 0, []
    for rows in families.values():
        matches = True
        for field in options:
            values = {row[field] for row in rows if row[field]}
            if preview and include_options:
                options[field].update(values)
            if field in selected and values.isdisjoint(selected[field]):
                matches = False
        if score:
            parent_score = next(
                (row["score"] for row in rows if row["score"] is not None), None
            )
            matches = matches and score.matches(parent_score)
        if not rule or matches == (rule["mode"] == "include"):
            visible += 1
        elif not preview:
            excluded.extend(row["source_key"] for row in rows)
    return excluded, {
        "visible": visible,
        "total": len(families),
        **(
            {"options": {key: sorted(values) for key, values in options.items()}}
            if include_options
            else {}
        ),
    }


def rule_revision(rule):
    return hashlib.sha256(json.dumps(rule, sort_keys=True).encode()).hexdigest()


class JobVisibility:
    def __init__(self, workspace):
        self.workspace = workspace
        self.path = safe_path(workspace, ".peval", "collections", "job-visibility.json")

    def entries(self):
        try:
            return json.loads(read_bytes(self.path, 8 * 1024 * 1024))
        except FileNotFoundError:
            return {}

    @staticmethod
    def rule(entries, job):
        entry = entries.get(job["id"]) or entries.get("managed:" + str(job["run_id"]))
        return entry["rule"] if entry else None

    @contextmanager
    def edit(self, job, rule, revision):
        validate_rule(rule)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with blocking_file_lease(
            self.path.with_suffix(".lock"), label="Job visibility"
        ):
            entries = self.entries()
            if rule_revision(self.rule(entries, job)) != revision:
                raise CollectionConflict(
                    "Leaderboard rule changed; review the saved version"
                )
            entries.pop("managed:" + str(job["run_id"]), None)
            entries.pop(job["id"], None)
            if rule:
                entries[job["id"]] = {
                    "path": job["path"],
                    "run_id": job["run_id"],
                    "harness": job["harness"],
                    "rule": rule,
                }
            text = (
                json.dumps(entries, ensure_ascii=False, indent=2, allow_nan=False)
                + "\n"
            )
            if len(text.encode()) > 8 * 1024 * 1024:
                raise ValueError("Job visibility rules exceed workspace storage limit")
            yield entries
            write_text(self.path, text)

    def scopes(self, config, entries=None):
        if entries is None:
            entries = self.entries()
        if not entries:
            return []
        mounts = managed_config(config, self.workspace).harbor_mounts
        pending = (
            {
                state["id"]: self.workspace / "jobs" / state["job_name"]
                for _, state in records(self.workspace)
            }
            if any(not e["path"] for e in entries.values())
            else {}
        )
        scopes = []
        for entry in entries.values():
            prefixes = []
            if entry["run_id"]:
                prefixes.append(f"runs/jobs/{entry['harness']}/{entry['run_id']}/")
            path = (
                Path(entry["path"]) if entry["path"] else pending.get(entry["run_id"])
            )
            if path:
                prefixes.extend(
                    f"harbor/{mount.id}/{path.name}/"
                    for mount in mounts
                    if directory_identity(path.parent)
                    == directory_identity(Path(mount.path))
                )
            if prefixes:
                scopes.append((sorted(set(prefixes)), entry["rule"]))
        return scopes
