"""Agent runtimes ComfyArt can drive. One interface, several backends.

A runtime is anything that can hold a project conversation: the resident DSH bridge, a
local CLI such as Codex, or a future HTTP agent. The canvas only needs two things from a
runtime: a probe that says whether it is usable right now, and a chat transport. Keeping
the probe here lets the page ask "which agents are available" before the user picks one.
"""
from __future__ import annotations

import asyncio
import shutil
import subprocess
from typing import Any, Callable, Dict, List, Optional

CLI_CANDIDATES: List[Dict[str, str]] = [
    {"id": "codex-cli", "label": "Codex CLI", "kind": "cli", "command": "codex"},
    {"id": "claude-cli", "label": "Claude Code", "kind": "cli", "command": "claude"},
]


def _cli_version(command: str, timeout: float = 8.0) -> Optional[str]:
    path = shutil.which(command)
    if not path:
        return None
    try:
        done = subprocess.run([path, "--version"], capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.SubprocessError):
        return None
    line = (done.stdout or done.stderr or "").strip().splitlines()
    return line[0][:120] if line else None


async def _cli_agent(spec: Dict[str, str]) -> Dict[str, Any]:
    version = await asyncio.to_thread(_cli_version, spec["command"])
    return {
        "id": spec["id"],
        "label": spec["label"],
        "kind": spec["kind"],
        "command": spec["command"],
        "available": version is not None,
        "version": version or "",
        "detail": "Ready on PATH" if version else spec["command"] + " is not on PATH",
    }


async def list_agents(get_provider: Callable[[str], Any]) -> List[Dict[str, Any]]:
    """Return every runtime this machine can offer, with live availability."""
    rows: List[Dict[str, Any]] = []
    provider = get_provider("dsh-workbench")
    if provider is not None and hasattr(provider, "probe"):
        status = await provider.probe()
        rows.append({
            "id": "dsh-workbench",
            "label": "DSH 完整项目助手",
            "kind": "dsh",
            "command": "",
            "available": bool(getattr(status, "available", False)),
            "version": getattr(status, "version", "") or "",
            "detail": getattr(status, "detail", "") or "",
        })
    rows.extend(await asyncio.gather(*[_cli_agent(spec) for spec in CLI_CANDIDATES]))
    return rows
