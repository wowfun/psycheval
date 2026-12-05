"""Office-shaped score publication, independent of the WorkBuddy runtime."""

from __future__ import annotations

from collections import Counter
from typing import Any

from ._judge_config import JudgeConfig
from ._scoring import REWARD_DIMENSIONS, ScoringPlan


def _verdict(
    item_id: str,
    status: str,
    reason: str,
    *,
    llm: bool = False,
    evidence_ids: list[str] | None = None,
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    return {
        "item_id": item_id,
        "status": status,
        "judge_name": "llm_judge" if llm else "rule",
        "judge_type": "llm_judge" if llm else "rule_script",
        "score": None
        if status in {"abstain", "judge_error"}
        else float(status == "pass"),
        "evidence_ids": evidence_ids or [],
        "reason": reason,
        "confidence": None,
        "metadata": metadata or {},
    }


def _group(
    verdicts: list[dict[str, Any]],
    *,
    status: str,
    scores: dict[str, float],
    metadata: dict[str, Any],
    llm: bool = False,
    errors: list[str] | None = None,
) -> dict[str, Any]:
    return {
        "judge_name": "llm_judge" if llm else "rule",
        "judge_type": "llm_judge" if llm else "rule_script",
        "judge_family": "llm" if llm else "rule",
        "status": status,
        "ok": status != "judge_error",
        "verdicts": verdicts,
        "scores": scores,
        "evidence_ids": list(
            dict.fromkeys(
                ref for verdict in verdicts for ref in verdict["evidence_ids"]
            )
        ),
        "errors": errors or [],
        "metadata": metadata,
    }


def score_payload(
    checks: list[dict[str, Any]],
    rewards: dict[str, float],
    judge_config: JudgeConfig | None,
    judge: dict[str, Any],
    merge: dict[str, Any],
    *,
    plan: ScoringPlan,
) -> dict[str, Any]:
    """Serialize completed scoring without recalculating or rounding rewards."""
    rule_verdicts = [
        _verdict(
            check["id"],
            "pass" if check["passed"] else "fail",
            check["evidence"],
            metadata={
                key: check[key]
                for key in ("dimension", "weight", "missing", "description")
                if key in check
            },
        )
        for check in checks
    ]
    passed = sum(check["passed"] for check in checks)
    pass_rate = passed / len(checks) if checks else 0.0
    judges = [
        _group(
            rule_verdicts,
            status="pass" if passed == len(checks) else "fail",
            scores={
                "pass_rate": pass_rate,
                "overall": rewards["rule_score"],
                **{key: rewards[key] for key in REWARD_DIMENSIONS},
            },
            metadata={"tests_passed": passed, "tests_total": len(checks)},
        )
    ]
    merge_metadata = {
        "method": "weighted_sum" if judge_config else "none",
        **merge,
        "rule_score": rewards["rule_score"],
        "overall": rewards.get("reward"),
    }
    records = []
    if judge_config is not None:
        config = judge_config.to_dict()
        complete = judge["status"] == "complete"
        unassessed = "judge_error" if judge["status"] == "incomplete" else "abstain"
        outcomes = {check["id"]: check for check in judge["checks"]}
        errors = judge.get("errors", {})
        llm_verdicts = []
        for rubric in config["llm_judge"]["rubrics"]:
            rubric_id = rubric["id"]
            outcome = outcomes.get(rubric_id)
            metadata = {"rubric": rubric}
            diagnostic = judge.get("rubric_diagnostics", {}).get(rubric_id)
            if diagnostic:
                metadata["diagnostic_path"] = f"judge/{diagnostic}"
            if outcome:
                status = "pass" if outcome["passed"] else "fail"
                reason = outcome["reason"]
                if "missing" in outcome:
                    metadata["missing"] = outcome["missing"]
            else:
                status = unassessed
                reason = errors.get(rubric_id, judge["reason"])
                if rubric_id in errors:
                    metadata["error_category"] = judge["error_categories"][rubric_id]
            llm_verdicts.append(
                _verdict(
                    "llm:" + rubric_id,
                    status,
                    reason,
                    llm=True,
                    evidence_ids=rubric["artifact_refs"],
                    metadata=metadata,
                )
            )
        judges.append(
            _group(
                llm_verdicts,
                llm=True,
                status="pass" if complete else unassessed,
                scores={
                    "llm_judge": rewards["llm_score"],
                    "rubric_binary_mean": rewards["llm_score"],
                }
                if complete
                else {},
                errors=[f"{key}: {value}" for key, value in errors.items()],
                metadata={
                    "judge_status": judge["status"],
                    "reason": judge["reason"],
                    "context": judge.get("context"),
                    "settings": judge.get("settings"),
                    **(
                        {"duration_sec": judge["elapsed_sec"]}
                        if "elapsed_sec" in judge
                        else {}
                    ),
                },
            )
        )
        merge_metadata.update(
            rule_weight=judge_config.rule_weight, llm_weight=judge_config.llm_weight
        )
        records = [
            {
                "id": item["id"],
                "type": item["type"],
                "uri": item["path"],
                "metadata": {"required": item["required"]},
            }
            for item in config["artifacts"]
        ]
    # Office's envelope requires both judge-local and flattened verdicts.
    # Keep both views identical; removing either would change that protocol.
    verdicts = [verdict for group in judges for verdict in group["verdicts"]]
    counts = Counter(verdict["status"] for verdict in verdicts)
    if "llm_score" in rewards:
        merge_metadata["llm_score"] = rewards["llm_score"]
    metadata = {"scoring_policy": "weighted_mean", "score_merge": merge_metadata}
    if plan.continuation_checks:
        by_id = {check["id"]: check for check in checks}
        required = [by_id[check_id] for check_id in plan.continuation_checks]
        metadata["continuation"] = {
            "passed": rewards["continuation"] == 1,
            "check_ids": list(plan.continuation_checks),
            "failed_check_ids": [
                check["id"] for check in required if not check["passed"]
            ],
            "missing_check_ids": [
                check["id"] for check in required if check["missing"]
            ],
        }
    reward = rewards.get("reward")
    return {
        "reward": reward,
        "overall": reward,
        "test_status": "incomplete"
        if reward is None
        else "full_pass"
        if reward == 1
        else "partial_pass"
        if reward > 0
        else "no_pass",
        "test_pass_rate": pass_rate,
        "tests_passed": passed,
        "tests_total": len(checks),
        **(
            {"llm_judge_component_score": rewards["llm_score"]}
            if "llm_score" in rewards
            else {}
        ),
        "verdicts": verdicts,
        "judges": judges,
        "diagnostics": {
            "status_counts": {
                key: counts[key]
                for key in (
                    "pass",
                    "fail",
                    "review",
                    "abstain",
                    "build_error",
                    "judge_error",
                )
            },
            "evidence": {"records": records, "metadata": {}},
        },
        "metadata": metadata,
    }
