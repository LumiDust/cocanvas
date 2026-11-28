"""Agent runtimes ComfyArt can drive. One interface, several backends.

A runtime is anything that can hold a project conversation: the resident DSH
bridge, a local CLI such as Codex, or a future HTTP agent. The canvas needs two
facts from a runtime, and they are separate: whether a runtime is detected on
this machine, and whether ComfyArt can actually chat through it. Detecting a CLI
on PATH is not adaptation; only a runtime whose probe is ready and whose chat
transport exists is reported as available.
"""
from __future__ import annotations

import asyncio
import shutil
import subprocess
from typing import Any, Callable, Dict, List

CLI_CANDIDATES: List[Dict[str, str]] = [
    {"id": "codex-cli", "label": "Codex CLI", "kind": "cli", "command": "codex"},
    {"id": "claude-cli", "label": "Claude Code", "kind": "cli", "command": "claude"},
]


def _probe_cli(command: str, timeout: float = 5.0) -> Dict[str, Any]:
    """Detect a CLI and its reported version without claiming chat support."""
    path = shutil.which(command)
    if not path:
        return {"installed": False, "probe": "not_found", "version": "",
                "detail": command + " is not on PATH"}
    try:
        done = subprocess.run([path, "--version"], capture_output=True, text=True,
                              errors="replace", timeout=timeout)
    except (OSError, subprocess.SubprocessError, UnicodeError) as exc:
        return {"installed": True, "probe": "version_failed", "version": "",
                "detail": command + " was found but --version failed: " + str(exc)[:120]}
    lines = (done.stdout or done.stderr or "").strip().splitlines()
    version = lines[0][:120] if lines else ""
    if done.returncode != 0:
        return {"installed": True, "probe": "version_failed", "version": version,
                "detail": command + " --version exited with status " + str(done.returncode)}
    return {"installed": True, "probe": "version_ok", "version": version,
            "detail": "Detected on PATH; ComfyArt has no chat transport for this CLI yet"}


async def _cli_agent(spec: Dict[str, str]) -> Dict[str, Any]:
    status = await asyncio.to_thread(_probe_cli, spec["command"])
    return {
        "id": spec["id"],
        "label": spec["label"],
        "kind": spec["kind"],
        "command": spec["command"],
        "installed": status["installed"],
        "probe": status["probe"],
        "chat_supported": False,
        "available": False,
        "version": status["version"],
        "detail": status["detail"],
    }


def _chat_supported(provider: Any) -> bool:
    return all(callable(getattr(provider, name, None)) for name in ("send", "stop"))


async def _dsh_agent(get_provider: Callable[[str], Any]) -> Dict[str, Any]:
    row: Dict[str, Any] = {
        "id": "dsh-workbench", "label": "DSH 完整项目助手", "kind": "dsh", "command": "",
        "installed": False, "probe": "not_registered", "chat_supported": False,
        "available": False, "version": "", "detail": "DSH Bridge provider is not registered",
    }
    try:
        provider = get_provider("dsh-workbench")
    except Exception as exc:  # a lookup failure is state, not a page crash
        row["detail"] = "DSH Bridge lookup failed: " + str(exc)[:120]
        return row
    chat = _chat_supported(provider)
    row["installed"] = provider is not None
    row["chat_supported"] = chat
    if provider is None:
        row["detail"] = "DSH Bridge provider is not registered"
        return row
    if not callable(getattr(provider, "probe", None)):
        row["probe"] = "unsupported"
        row["detail"] = "DSH Bridge provider is registered but exposes no probe"
        return row
    try:
        status = await provider.probe()
    except Exception as exc:
        row["probe"] = "error"
        row["detail"] = "DSH Bridge probe failed: " + str(exc)[:160]
        return row
    ready = bool(getattr(status, "available", False))
    detail = str(getattr(status, "detail", "") or "")
    if ready and not chat:
        detail = detail or "Runtime probe succeeded, but ComfyArt has no chat transport for it"
    row.update({
        "probe": "ready" if ready else "unavailable",
        "available": ready and chat,
        "version": str(getattr(status, "version", "") or ""),
        "detail": detail,
    })
    return row


async def list_agents(get_provider: Callable[[str], Any]) -> List[Dict[str, Any]]:
    """Return every runtime this machine can offer, with detection kept apart from chat.

    Rows always carry ``installed``, ``probe``, ``chat_supported`` and
    ``available``. A CLI found on PATH stays ``available=False`` until a chat
    transport exists; only the DSH bridge can currently be ready for chat.
    """
    rows: List[Dict[str, Any]] = [await _dsh_agent(get_provider)]
    rows.extend(await asyncio.gather(*[_cli_agent(spec) for spec in CLI_CANDIDATES]))
    return rows
