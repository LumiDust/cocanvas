"""Workbench state: what the canvas needs to know before it can start a conversation.

One endpoint answers three questions the page asks on load: which agent runtimes
are usable, is the generation backend reachable, and which workspace does this
project use. The workspace is user-chosen; nothing is created unless the caller
explicitly confirms creation. Host adapters are narrow: the backend URL comes
from ``request.app["cocanvas.comfy_url"]`` when a standalone host supplies it, and
the backend probe can be replaced through ``request.app["comfyart.backend_probe"]``
so a test or offline host never needs a live ComfyUI.
"""
from __future__ import annotations

import asyncio
import ipaddress
import os
from typing import Any, Callable

from aiohttp import ClientSession, web

from ..bot import directory_browser, native_directory_picker, workspace_store
from .agent_configuration import collect_agent_configuration
from ._common import bad_request, error, json_body, request_user, routes

DEFAULT_COMFY = os.environ.get("COMFY_URL", "http://127.0.0.1:8188")
COMFY_URL_KEY = "cocanvas.comfy_url"
BACKEND_PROBE_KEY = "comfyart.backend_probe"
BACKEND_TIMEOUT_S = 5.0
NATIVE_PICKER_KEY = "comfyart.native_directory_picker"
_OPEN_DIRECTORY_PICKERS: dict[int, web.Request] = {}
PICKER_LOCAL_ONLY = "目录选择窗口只能在这台运行共绘的电脑上打开"
PICKER_SAME_ORIGIN_ONLY = "目录选择窗口只接受本页面的同源请求"


def _offline(url: str, detail: str = "") -> dict[str, Any]:
    result: dict[str, Any] = {"url": url, "reachable": False, "version": ""}
    if detail:
        result["detail"] = detail[:160]
    return result


async def probe_backend(url: str, *, session_factory: Callable[[], Any] = ClientSession,
                        timeout: float = BACKEND_TIMEOUT_S) -> dict[str, Any]:
    """Report whether a ComfyUI backend answers; an offline backend stays a fact."""
    target = url.rstrip("/") + "/system_stats"
    try:
        async with session_factory() as session:
            async with session.get(target, timeout=timeout) as response:
                if response.status != 200:
                    return _offline(url, "ComfyUI returned HTTP " + str(response.status))
                try:
                    body = await response.json(content_type=None)
                except ValueError:
                    return _offline(url, "ComfyUI returned invalid JSON")
    except Exception as exc:  # reachability is a fact, not an exception
        return _offline(url, str(exc) or type(exc).__name__)
    system = body.get("system") if isinstance(body, dict) else None
    version = system.get("comfyui_version", "") if isinstance(system, dict) else ""
    return {"url": url, "reachable": True, "version": str(version or "")}


def _backend_url(request: web.Request) -> str:
    configured = request.app.get(COMFY_URL_KEY)
    return str(configured or DEFAULT_COMFY)


def _normalize_backend(url: str, result: Any) -> dict[str, Any]:
    if not isinstance(result, dict):
        return _offline(url, "backend probe returned no state")
    normalized: dict[str, Any] = {
        "url": str(result.get("url") or url),
        "reachable": bool(result.get("reachable")),
        "version": str(result.get("version") or ""),
    }
    detail = result.get("detail")
    if detail:
        normalized["detail"] = str(detail)[:160]
    return normalized


@routes.get("/comfyart/workbench/state")
async def workbench_state(request: web.Request) -> web.Response:
    user = request_user(request)
    project = request.query.get("project", "")
    configuration = await collect_agent_configuration()

    backend_url = _backend_url(request)
    probe = request.app.get(BACKEND_PROBE_KEY, probe_backend)
    try:
        backend = _normalize_backend(backend_url, await probe(backend_url))
    except Exception as exc:
        backend = _offline(backend_url, str(exc) or type(exc).__name__)

    return web.json_response({
        "user": user,
        "project": project,
        **configuration,
        "agents": configuration["providers"],
        "backend": backend,
        "workspace": workspace_store.get_workspace(project, user),
    })


@routes.get("/comfyart/workbench/directories")
async def workbench_directories(request: web.Request) -> web.Response:
    user = request_user(request)
    if not _is_loopback(request):
        return error("目录浏览只能在这台运行共绘的电脑上进行", 403)
    for key in request.query:
        if key not in {"project", "path", "offset", "limit"}:
            raise bad_request("unexpected directory query parameter")
        if len(request.query.getall(key)) != 1:
            raise bad_request(key + " must appear exactly once")
    project = request.query.get("project", "").strip()
    if not project or "\x00" in project:
        raise bad_request("project must be a nonempty string without NUL characters")
    path = request.query.get("path")
    offset = _directory_number(request, "offset", default=0, minimum=0)
    limit = _directory_number(request, "limit", default=100, minimum=1, maximum=500)
    try:
        listing = await asyncio.to_thread(_browse_project_directories, project, user, path, offset, limit)
    except directory_browser.DirectoryBrowserError as exc:
        return error(str(exc), exc.status)
    except PermissionError:
        return error("directory access denied; choose a readable directory", 403)
    except OSError:
        return error("host working directory is unavailable; enter an absolute directory path", 400)
    return web.json_response(listing)


@routes.post("/comfyart/workbench/workspace")
async def workbench_workspace(request: web.Request) -> web.Response:
    user = request_user(request)
    body = await json_body(request)
    project = _text_field(body, "project", required=True)
    name = _text_field(body, "name", required=True)
    path = _text_field(body, "path", required=True)
    create = body.get("create", False)
    if not isinstance(create, bool):
        raise bad_request("create must be a boolean")
    try:
        outcome = await asyncio.to_thread(
            workspace_store.choose_workspace, project, user, name, path, create=create)
    except workspace_store.WorkspaceError as exc:
        return error(str(exc), exc.status)
    return web.json_response({"user": user, "project": project, **outcome})


@routes.post("/comfyart/workbench/choose-directory")
async def workbench_choose_directory(request: web.Request) -> web.Response:
    """Open the native folder window for this machine and report the choice.

    The window is a local capability, so identity, loopback and same-origin are
    all settled before any UI appears. Choosing is never saving: nothing here
    writes a workspace, and a selected answer must already be an existing
    absolute directory.
    """
    user = request_user(request)
    if not _is_loopback(request):
        return error(PICKER_LOCAL_ONLY, 403)
    if not _same_origin(request):
        return error(PICKER_SAME_ORIGIN_ONLY, 403)
    if not native_directory_picker.platform_supported():
        return error(native_directory_picker.UNSUPPORTED_MESSAGE, 501)
    body = await json_body(request)
    if set(body) - {"project", "path"}:
        raise bad_request("unexpected directory picker field")
    project = _text_field(body, "project", required=True)
    if "\x00" in project:
        raise bad_request("project must be a nonempty string without NUL characters")
    requested = _text_field(body, "path", required=False)
    if requested and ("\x00" in requested or not os.path.isabs(requested)):
        raise bad_request("path must be an absolute directory path")
    if requested and os.path.lexists(requested) and not os.path.isdir(requested):
        raise bad_request("path must name a directory")
    app_id = id(request.app)
    if app_id in _OPEN_DIRECTORY_PICKERS:
        return error(native_directory_picker.BUSY_MESSAGE, 409)
    workspace = workspace_store.get_workspace(project, user)
    initial = native_directory_picker.resolve_initial_directory(
        workspace.get("path") if workspace.get("exists") else None, requested or None)
    chooser = request.app.get(NATIVE_PICKER_KEY)
    if chooser is None:
        chooser = native_directory_picker.choose_directory
    _OPEN_DIRECTORY_PICKERS[app_id] = request
    try:
        answer = native_directory_picker.normalize_answer(
            await chooser(initial, request=request))
    except native_directory_picker.DirectoryPickerError as exc:
        return error(str(exc), exc.status)
    finally:
        _OPEN_DIRECTORY_PICKERS.pop(app_id, None)
    return web.json_response(answer)


def _is_loopback(request: web.Request) -> bool:
    """Only this machine may browse its disks or open a native window for them."""
    try:
        return ipaddress.ip_address(request.remote).is_loopback
    except (TypeError, ValueError):
        return False


def _same_origin(request: web.Request) -> bool:
    """A supplied Origin must name this same page origin; same-document requests omit it."""
    supplied = request.headers.getall("Origin", [])
    return not supplied or (len(supplied) == 1 and supplied[0] == request.scheme + "://" + request.host)


def _browse_project_directories(project: str, user: str, path: str | None,
                               offset: int, limit: int) -> dict[str, Any]:
    if path is None:
        workspace = workspace_store.get_workspace(project, user)
        path = workspace["path"] if workspace["exists"] else os.getcwd()
    return directory_browser.browse_directories(path, offset=offset, limit=limit)


def _directory_number(request: web.Request, key: str, *, default: int, minimum: int,
                      maximum: int | None = None) -> int:
    raw = request.query.get(key)
    if raw is None:
        return default
    if not isinstance(raw, str) or not raw.isascii() or not raw.isdigit():
        raise bad_request(key + " must be a whole number")
    try:
        value = int(raw)
    except ValueError:
        raise bad_request(key + " is too large") from None
    if value < minimum or (maximum is not None and value > maximum):
        raise bad_request(key + " is outside the supported range")
    return value


def _text_field(body: dict, key: str, *, required: bool) -> str:
    value = body.get(key, "")
    if not isinstance(value, str):
        raise bad_request(key + " must be a string")
    text = value.strip()
    if required and not text:
        raise bad_request(key + " is required")
    return text
