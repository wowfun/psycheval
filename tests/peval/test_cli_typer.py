from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from typer.main import get_command
from typer.testing import CliRunner

from psycheval.cli import app


class PevalTyperCliTests(unittest.TestCase):
    def test_command_tree_completion_options_and_aliases_are_structured(self) -> None:
        root = get_command(app)
        self.assertEqual(
            set(root.commands),
            {"init", "view", "export", "import", "publish", "judge", "serve"},
        )
        root_options = {
            option
            for parameter in root.params
            for option in getattr(parameter, "opts", ())
        }
        self.assertIn("--install-completion", root_options)
        self.assertIn("--show-completion", root_options)

        view = root.commands["view"]
        self.assertEqual(set(view.commands), {"trajectory", "tr", "dataset"})
        self.assertFalse(view.commands["trajectory"].hidden)
        self.assertTrue(view.commands["tr"].hidden)
        self.assertEqual(
            set(root.commands["publish"].commands),
            {"evaluation-report"},
        )
        self.assertEqual(
            set(root.commands["judge"].commands),
            {"inspect", "prompt", "preview", "run"},
        )
        view_options = {
            option
            for parameter in view.commands["trajectory"].params
            for option in getattr(parameter, "opts", ())
        }
        self.assertIn("--no-redact", view_options)
        self.assertNotIn("--no-no-redact", view_options)

    def test_help_and_usage_errors_are_plain_text(self) -> None:
        runner = CliRunner()
        for arguments, exit_code in (
            (["--help"], 0),
            (["view", "--help"], 0),
            (["view", "dataset", "--help"], 0),
            (["view", "dataset", "--filter"], 2),
            (["view", "trajectory", "--help"], 0),
            (["view", "tr", "--help"], 0),
            (["view", "tr", "--unknown"], 2),
            (["judge", "--help"], 0),
            (["judge", "inspect", "--help"], 0),
            (["judge", "prompt", "--help"], 0),
            (["judge", "preview", "--help"], 0),
            (["judge", "run", "--help"], 0),
            (["judge", "run", "--unknown"], 2),
        ):
            with self.subTest(arguments=arguments):
                result = runner.invoke(app, arguments, color=True)
                self.assertEqual(result.exit_code, exit_code, msg=result.output)
                self.assertNotIn("\x1b[", result.output)
                self.assertNotRegex(result.output, "[╭╰│]")

        import_help = runner.invoke(app, ["import", "analysis", "--help"])
        self.assertEqual(import_help.exit_code, 0)
        self.assertIn("runs/<evaluation>/<agent>/<session>/<cell>", import_help.output)
        self.assertNotIn("harbor/<mount-id>", import_help.output)

    def test_harbor_command_group_is_removed(self) -> None:
        runner = CliRunner()
        help_result = runner.invoke(app, ["--help"])
        self.assertEqual(help_result.exit_code, 0)
        self.assertNotRegex(help_result.output, r"(?m)^\s+harbor\s")
        for command in ("prepare", "summarize"):
            result = runner.invoke(app, ["harbor", command])
            self.assertEqual(result.exit_code, 2)
            self.assertIn("No such command", result.output)

    def test_show_completion_does_not_install_shell_configuration(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            environment = os.environ.copy()
            environment.update(
                {
                    "HOME": tmp,
                    "SHELL": "/bin/bash",
                    "_TYPER_COMPLETE_TEST_DISABLE_SHELL_DETECTION": "1",
                    "XDG_CONFIG_HOME": str(Path(tmp) / "config"),
                }
            )
            result = subprocess.run(
                [
                    sys.executable,
                    "-m",
                    "psycheval.cli",
                    "--show-completion",
                    "bash",
                ],
                check=False,
                text=True,
                capture_output=True,
                env=environment,
            )

            self.assertEqual(
                result.returncode,
                0,
                msg=f"stdout={result.stdout!r}\nstderr={result.stderr!r}",
            )
            self.assertEqual(result.stderr, "")
            self.assertIn("_PEVAL_COMPLETE", result.stdout)
            self.assertEqual(list(Path(tmp).iterdir()), [])


if __name__ == "__main__":
    unittest.main()
