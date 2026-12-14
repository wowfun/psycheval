"""Workspace fixtures and export readers shared by comment and result review tests."""

import io
import json
import zipfile
from pathlib import Path

from psycheval.config import HarborDataset, HarborMount, write_workspace_harbor_config
from tests.fixtures.judge_task import YAML
from tests.peval.cli_inputs_support import write_trial_cell_artifacts
from tests.peval.test_harbor_evidence import write_evidence_trial, write_task
from tests.peval.test_workbuddy_datasets import _write_workbuddy_bundle


def xlsx_shared_text(payload: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        chunks = []
        for name in archive.namelist():
            if name.endswith(".xml"):
                chunks.append(archive.read(name).decode("utf-8", errors="ignore"))
        return "\n".join(chunks)


def setup_review_workspace(tmp_path: Path) -> tuple[Path, Path, Path, Path]:
    (tmp_path / "peval.toml").write_text(
        'locale = "en"\nanalysis_eval_slug = "default"\n', encoding="utf-8"
    )
    native = tmp_path / "native"
    scored = native / "scored"
    write_task(scored, "org/scored")
    (scored / "tests/grader.json").write_text(
        json.dumps(
            {
                "custom_checks": ["answer", "output"],
                "scoring": {"descriptions": {"custom:answer": "Check answer."}},
            }
        ),
        encoding="utf-8",
    )
    (scored / "tests/judge.yaml").write_text(YAML, encoding="utf-8")

    office = _write_workbuddy_bundle(tmp_path / "office")
    (office / "tasks/office-one/tests/judge.yaml").write_text(YAML, encoding="utf-8")

    jobs = tmp_path / "jobs"
    trial = jobs / "eval-job" / "office-trial"
    write_evidence_trial(
        trial,
        config_task={"path": str(office / "tasks/office-one")},
        result={
            "task_name": "workbuddy/office-one",
            "verifier_result": {"rewards": {"reward": 0.5}},
        },
    )

    write_trial_cell_artifacts(
        tmp_path / "runs/default/psychevo/local-session/local-trial",
        session_id="local-session",
        trial_key="local-trial",
    )

    write_workspace_harbor_config(
        tmp_path / "peval.toml",
        (
            HarborDataset(id="native", path=str(native)),
            HarborDataset(id="office", path=str(office), format="workbuddy.v1"),
        ),
        (HarborMount(id="jobs", path=str(jobs), dataset_ids=("office",)),),
    )
    return native, office, jobs, trial
