from __future__ import annotations

import json
import os
import sys
import threading

output_lock = threading.Lock()


def send(value: dict[str, object]) -> None:
    with output_lock:
        print(json.dumps(value, separators=(",", ":")), flush=True)


def result(request_id: object, value: dict[str, object]) -> None:
    send({"jsonrpc": "2.0", "id": request_id, "result": value})


def complete_prompt(request_id: object, session_id: str, ordinal: int) -> None:
    send(
        {
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": session_id,
                "update": {
                    "sessionUpdate": "plan",
                    "entries": [
                        {
                            "content": "Inspect the evaluation evidence",
                            "priority": "high",
                            "status": "completed",
                        },
                        {
                            "content": "Explain the failure cluster",
                            "priority": "medium",
                            "status": "in_progress",
                        },
                    ],
                },
            },
        }
    )
    send(
        {
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": session_id,
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": {
                        "type": "text",
                        "text": "\n\n".join(
                            [
                                "Synthetic response: the evaluation evidence is ready for review.",
                                *[
                                    f"Evidence {ordinal}.{index}: deterministic failure-cluster detail."
                                    for index in range(1, 9)
                                ],
                            ]
                        ),
                    },
                },
            },
        }
    )
    result(request_id, {"stopReason": "end_turn"})


def composer_config(values: dict[str, str]) -> list[dict[str, object]]:
    return [
        {
            "id": key,
            "category": key,
            "name": label,
            "type": "select",
            "currentValue": values[key],
            "options": [
                {
                    "value": value,
                    "name": "OpenCode / Hy4 flash Free"
                    if value == "opencode/hy4"
                    else value.title(),
                }
                for value in choices
            ],
        }
        for key, label, choices in [
            (
                "model",
                "Model",
                ("swift", "balanced", "large", "fast", "small", "opencode/hy4"),
            ),
            ("thought_level", "Effort", ("low", "high")),
            ("mode", "Mode", ("build", "plan")),
        ]
    ]


session_configs: dict[str, dict[str, str]] = {}
session_number = 0
prompt_number = 0
catalog_sessions = {
    "catalog-session": {
        "sessionId": "catalog-session",
        "title": "Earlier session",
        "updatedAt": "2999-01-01T00:00:00.000Z",
    }
}
for line in sys.stdin:
    message = json.loads(line)
    method = message.get("method")
    request_id = message.get("id")
    params = message.get("params") or {}
    if method == "initialize":
        result(
            request_id,
            {
                "protocolVersion": 1,
                "agentInfo": {
                    "name": "synthetic-acp",
                    "title": "Synthetic ACP",
                    "version": "1.0",
                },
                "agentCapabilities": {
                    "loadSession": True,
                    "promptCapabilities": {
                        "embeddedContext": True,
                        "image": os.environ.get("PEVAL_E2E_IMAGES") == "1",
                    },
                    "sessionCapabilities": {
                        "list": {},
                        "close": {},
                        "delete": {},
                    },
                },
                "authMethods": [],
            },
        )
    elif method == "session/new":
        session_number += 1
        if os.environ.get("PEVAL_E2E_MODEL_OPTIONS") == "1":
            sid = f"visual-session-{session_number}"
            values = {"model": "balanced", "thought_level": "low", "mode": "build"}
            session_configs[sid] = values
            result(
                request_id, {"sessionId": sid, "configOptions": composer_config(values)}
            )
            continue
        result(
            request_id,
            {
                "sessionId": f"visual-session-{session_number}",
                "modes": {
                    "currentModeId": "build",
                    "availableModes": [
                        {"id": "plan", "name": "Plan"},
                        {"id": "build", "name": "Build"},
                    ],
                },
            },
        )
    elif method == "session/set_config_option":
        values = session_configs[params["sessionId"]]
        values[params["configId"]] = params["value"]
        result(request_id, {"configOptions": composer_config(values)})
    elif method == "session/set_mode":
        result(request_id, {})
    elif method == "session/list":
        if os.environ.get("PEVAL_E2E_PAGED_SESSIONS") == "1":
            if params.get("cursor") == "older":
                result(
                    request_id,
                    {
                        "sessions": [
                            {
                                "sessionId": "older-page",
                                "title": "Previous page",
                                "updatedAt": "2020-01-01T00:00:00Z",
                            }
                        ]
                    },
                )
            else:
                result(
                    request_id,
                    {
                        "sessions": list(catalog_sessions.values()),
                        "nextCursor": "older",
                    },
                )
        else:
            result(request_id, {"sessions": list(catalog_sessions.values())})
    elif method == "session/delete":
        catalog_sessions.pop(params["sessionId"], None)
        result(request_id, {})
    elif method == "session/load":
        session_id = params["sessionId"]
        replay_chunks = (
            "Only the restored ",
            "browser query",
        )
        for chunk in replay_chunks:
            send(
                {
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": session_id,
                        "update": {
                            "sessionUpdate": "user_message_chunk",
                            "messageId": "opencode-restored-user",
                            "content": {"type": "text", "text": chunk},
                        },
                    },
                }
            )
        send(
            {
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": session_id,
                    "update": {
                        "sessionUpdate": "agent_message_chunk",
                        "messageId": "opencode-restored-assistant",
                        "content": {
                            "type": "text",
                            "text": "Synthetic restored response.",
                        },
                    },
                },
            }
        )
        result(
            request_id,
            {
                "modes": {
                    "currentModeId": "build",
                    "availableModes": [
                        {"id": "plan", "name": "Plan"},
                        {"id": "build", "name": "Build"},
                    ],
                },
            },
        )
    elif method == "session/prompt":
        prompt_number += 1
        session_id = params["sessionId"]
        prompt_text = "".join(
            block.get("text", "")
            for block in params.get("prompt", [])
            if isinstance(block, dict) and isinstance(block.get("text"), str)
        )
        if "Hold the running session" in prompt_text:
            timer = threading.Timer(
                3,
                complete_prompt,
                args=(request_id, session_id, prompt_number),
            )
            timer.daemon = True
            timer.start()
            continue
        if "Show structured tools" in prompt_text:
            records = [
                f"record {index:02}: {'abcdefgh' * 14}" for index in range(1, 33)
            ]
            send(
                {
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": session_id,
                        "update": {
                            "sessionUpdate": "tool_call",
                            "toolCallId": f"execute-{prompt_number}",
                            "title": "Execute fixture command",
                            "kind": "execute",
                            "status": "in_progress",
                            "rawInput": {
                                "command": "printf '%s\\n' "
                                + " ".join(f"'{record}'" for record in records),
                                "cwd": "/workspace",
                            },
                        },
                    },
                }
            )
            send(
                {
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": session_id,
                        "update": {
                            "sessionUpdate": "tool_call_update",
                            "toolCallId": f"execute-{prompt_number}",
                            "status": "completed",
                            "content": [
                                {
                                    "type": "content",
                                    "content": {
                                        "type": "text",
                                        "text": "\n".join(records) + "\n",
                                    },
                                }
                            ],
                        },
                    },
                }
            )
            read_text = "\n".join(
                f"{index}: fixture line {index}" for index in range(1, 11)
            )
            send(
                {
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": session_id,
                        "update": {
                            "sessionUpdate": "tool_call",
                            "toolCallId": f"read-{prompt_number}",
                            "title": "Read fixture.txt",
                            "kind": "read",
                            "status": "completed",
                            "locations": [{"path": "/workspace/fixture.txt"}],
                            "rawInput": {
                                "filePath": "/workspace/fixture.txt",
                                "offset": 1,
                            },
                            "rawOutput": {
                                "metadata": {
                                    "display": {
                                        "type": "file",
                                        "text": read_text,
                                    }
                                }
                            },
                        },
                    },
                }
            )
            send(
                {
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": session_id,
                        "update": {
                            "sessionUpdate": "tool_call",
                            "toolCallId": f"diff-{prompt_number}",
                            "title": "Edit fixture.txt",
                            "kind": "edit",
                            "status": "completed",
                            "content": [
                                {
                                    "type": "diff",
                                    "path": "/workspace/fixture.txt",
                                    "oldText": "\n".join(
                                        f"old line {index}" for index in range(1, 6)
                                    ),
                                    "newText": "\n".join(
                                        f"new line {index}" for index in range(1, 6)
                                    ),
                                }
                            ],
                        },
                    },
                }
            )
        complete_prompt(request_id, session_id, prompt_number)
    elif method == "session/close":
        result(request_id, {})
