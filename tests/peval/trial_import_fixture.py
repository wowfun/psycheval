"""Small, offline third-party distribution for Python and browser fixtures."""

import json
from pathlib import Path

from psycheval.trial_importers import (
    ImportedTrial,
    ImportIssue,
    ScoringResult,
    TrialBatch,
    imported_agent,
)


def install_fixture_plugin(root: Path):
    info = root / "fixture_trials-1.dist-info"
    info.mkdir()
    (info / "METADATA").write_text(
        "Metadata-Version: 2.1\nName: fixture-trials\nVersion: 1\n"
    )
    (info / "entry_points.txt").write_text(
        "[psycheval.trial_importers]\nfixture = tests.peval.trial_import_fixture:import_trials\n"
    )
    sample = Path(__file__).resolve().parents[2] / "examples/trial-importer/trials.json"
    (root / "export.json").write_bytes(sample.read_bytes())


def import_trials(path, options):
    def trials():
        for item in json.loads(path.read_bytes()):
            if "error" in item:
                yield ImportIssue(item["error"], item.get("id"))
                continue
            if "messages" in item:
                message = item["messages"][0]["content"]
            else:
                message = item["turns"][0]["prompt"]
            yield ImportedTrial(
                id=item["id"],
                dialect="messages" if "messages" in item else "turns",
                status=item["status"],
                score=item.get("total"),
                task_name=item.get("task"),
                reason=item.get("reason"),
                results=[ScoringResult(**row) for row in item["checks"]],
                trajectory={
                    "schema_version": "ATIF-v1.8",
                    "session_id": "shared",
                    "agent": imported_agent(
                        item.get("agent"), item.get("version"), item.get("model")
                    ),
                    "steps": [{"step_id": 1, "source": "user", "message": message}],
                },
            )

    return TrialBatch(trials(), batch_id="fixture-default")
