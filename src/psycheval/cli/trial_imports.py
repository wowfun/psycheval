"""Terminal presentation for installed Trial importers and local imports."""

import json
from contextlib import closing
from pathlib import Path

from psycheval.cli.arguments import CliArgs
from psycheval.cli.workspace import validated_workspace_root
from psycheval.config import load_config
from psycheval.trial_importers import importer_entries


def _list_importers(json_output: bool) -> None:
    entries = [
        {
            "platform": platform,
            "entry_points": sorted(entry.value for entry in matches),
            "duplicate": len(matches) > 1,
        }
        for platform, matches in sorted(importer_entries().items())
    ]
    if json_output:
        print(json.dumps(entries, ensure_ascii=False))
    elif not entries:
        print("No Trial importers installed.")
    else:
        for item in entries:
            suffix = " (duplicate)" if item["duplicate"] else ""
            print(f"{item['platform']}{suffix}\t{', '.join(item['entry_points'])}")


def run_trial_import(args: CliArgs) -> int:
    if args.scenario == "list":
        _list_importers(args.json)
        return 0

    from psycheval.state import ServeStateStore, WorkspaceCatalog, workspace_paths
    from psycheval.state.trial_imports import import_trials

    root = validated_workspace_root(args)
    if not root or not args.platform or not args.path or not args.path[0]:
        raise ValueError("import trials requires a workspace, platform and file")
    config = load_config(workspace_root=root)
    with (
        closing(
            ServeStateStore(workspace_paths(Path(root)), initialize=False)
        ) as store,
        closing(WorkspaceCatalog(store, config)) as catalog,
    ):
        report = import_trials(
            store.paths.root,
            config,
            Path(args.path[0]).expanduser().absolute(),
            args.platform,
            args.batch_id,
            publish_scope=catalog.source_batch,
            agent_name=args.agent_name,
            agent_version=args.agent_version,
            model=args.model,
        )
    counts = report["counts"]
    if args.json:
        print(json.dumps(report, ensure_ascii=False))
    else:
        print(report["job_name"])
        print("  ".join(f"{key}={value}" for key, value in counts.items()))
        for item in report["diagnostics"]:
            prefix = (
                f"#{item['position']} {item['id'] or '-'} "
                if item["position"] is not None
                else ""
            )
            print(f"{prefix}{item['kind']}: {item['message']}")
        if report["diagnostics_omitted"]:
            print(f"{report['diagnostics_omitted']} additional diagnostics omitted")
    return int(bool(counts["failed"] or counts["conflict"]))
