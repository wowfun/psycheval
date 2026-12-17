from psycheval.serve.access import *  # noqa: F401,F403
from psycheval.serve.assets import *  # noqa: F401,F403
from psycheval.serve.constants import *  # noqa: F401,F403
from psycheval.serve.errors import *  # noqa: F401,F403
from psycheval.serve.file_reveal import *  # noqa: F401,F403
from psycheval.serve.path_picker import *  # noqa: F401,F403
from psycheval.serve.payloads import *  # noqa: F401,F403
from psycheval.serve.sources import *  # noqa: F401,F403
from psycheval.state import CatalogBusyError as CatalogBusyError


def __getattr__(name: str):
    """Keep the HTTP server and spreadsheet stack out of read-only CLI queries."""
    if name == "ServeRuntime":
        from psycheval.serve.runtime import ServeRuntime

        return ServeRuntime
    if name == "run_serve_command":
        from psycheval.serve.lifecycle import run_serve_command

        return run_serve_command
    raise AttributeError(name)
