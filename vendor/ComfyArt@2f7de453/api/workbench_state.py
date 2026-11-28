"""Workbench state: what the canvas needs to know before it can start a conversation.

One endpoint answers three questions the page asks on load: which agent runtimes are
usable, is the generation backend reachable, and which workspace does this project use.
The workspace is user-chosen; nothing is created unless the caller asks for it.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Dict

import folder_paths
from aiohttp import ClientSession, web

from ..bot.agents import list_agents
from ..bot import get_provider
from ._common import error, request_user, routes

DEFAULT_COMFY = os.environ.get("COMFY_URL", "http://127.0.0.1:8188")
STATE_FILE = "comfyart/workbench.json"


def _state_path() -> Path:
    root = Path(folder_paths.get_user_directory())
    target = root / STATE_FILE
    target.parent.mkdir(parents=True, exist_ok=True)
    return target


def _read_state() -> Dict[str, Any]:
    try:
        data = json.loads(_state_path().read_text("utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_state(state: Dict[str, Any]) -> None:
    path = _state_path()
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n", "utf-8")
    os.replace(tmp, path)


def _workspace_entry(project: str) -> Dict[str, Any]:
    entry = _read_state().get("workspaces", {}).get(project)
    if not isinstance(entry, dict) or not isinstance(entry.get("path"), str):
        return {"path": "", "exists": False, "chosen": False}
    path = Path(entry["path"])
    return {"path": str(path), "exists": path.is_dir(), "chosen": True}


@routes.get("/comfyart/workbench/state")
async def workbench_state(request: web.Request) -> web.Response:
    project = request.query.get("project", "")
    agents = await list_agents(get_provider)
    backend: Dict[str, Any] = {"url": DEFAULT_COMFY, "reachable": False, "version": ""}
    try:
        async with ClientSession() as session:
            async with session.get(DEFAULT_COMFY + "/system_stats", timeout=5) as resp:
                if resp.status == 200:
                    body = await resp.json()
                    system = body.get("system") or {}
                    backend = {"url": DEFAULT_COMFY, "reachable": True,
                               "version": str(system.get("comfyui_version", ""))}
    except Exception as exc:  # reachability is a fact, not an exception
        backend["detail"] = str(exc)[:160]
    available = [row for row in agents if row.get("available")]
    return web.json_response({
        "user": request_user(request),
        "project": project,
        "agents": agents,
        "agent_ready": bool(available),
        "default_agent": available[0]["id"] if available else "",
        "backend": backend,
        "workspace": _workspace_entry(project) if project else {"path": "", "exists": False, "chosen": False},
    })


@routes.post("/comfyart/workbench/workspace")
async def workbench_workspace(request: web.Request) -> web.Response:
    body = await request.json() if request.can_read_body else {}
    project = str(body.get("project", "")).strip()
    raw = str(body.get("path", "")).strip()
    create = bool(body.get("create"))
    if not project:
        return error("project is required", 400)
    if not raw:
        return error("path is required", 400)
    path = Path(raw).expanduser()
    if not path.is_absolute():
        return error("path must be absolute", 400)
    if not path.exists():
        if not create:
            return web.json_response({"path": str(path), "exists": False, "created": False,
                                      "needs_confirmation": True})
        try:
            path.mkdir(parents=True, exist_ok=False)
        except FileExistsError:
            pass
        except OSError as exc:
            return error("could not create workspace: " + str(exc), 400)
    if not path.is_dir():
        return error("path is not a directory", 400)
    state = _read_state()
    workspaces = state.setdefault("workspaces", {})
    workspaces[project] = {"path": str(path), "user": request_user(request)}
    _write_state(state)
    return web.json_response({"path": str(path), "exists": True, "created": True, "saved": True})
