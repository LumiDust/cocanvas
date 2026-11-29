"""Native folder picker: one modal Windows Shell window, owned by a child process.

The webpage requests a native folder window from its local backend. The host
keeps answering HTTP while the window is open. This module owns that seam:
it resolves the
directory the window starts in, runs windows_directory_dialog.py as a hidden
child process, and reports exactly {"selected": bool, "path": str | None}.

Choosing is not saving. Nothing here writes a workspace, and an answer is only
accepted when it names an existing absolute directory. The window is owned: the
child is killed and reaped when it times out, when the caller's page closes, or
when the request is cancelled.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import os
from pathlib import Path
import sys
from typing import Any

HELPER_NAME = "windows_directory_dialog.py"
HELPER_TIMEOUT_S = 120.0
CLOSE_POLL_S = 0.05
STDOUT_LIMIT = 65536
CREATE_NO_WINDOW = 0x08000000

UNSUPPORTED_MESSAGE = "当前系统不支持原生目录窗口，请直接输入绝对路径"
BUSY_MESSAGE = "目录选择窗口已经打开，请先在窗口中完成选择"
TIMEOUT_MESSAGE = "目录选择窗口长时间没有响应，已结束本次选择"
CANCELLED_MESSAGE = "页面连接已关闭，已结束目录选择"
UNEXPECTED_MESSAGE = "原生目录窗口返回了无法识别的结果"

class DirectoryPickerError(Exception):
    """A directory-picker failure carrying the HTTP status the route should use."""

    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.status = status


class DirectoryPickerUnavailable(DirectoryPickerError):
    def __init__(self, message: str = UNSUPPORTED_MESSAGE) -> None:
        super().__init__(message, 501)


class DirectoryPickerBusy(DirectoryPickerError):
    def __init__(self, message: str = BUSY_MESSAGE) -> None:
        super().__init__(message, 409)


class DirectoryPickerCancelled(DirectoryPickerError):
    def __init__(self, message: str = CANCELLED_MESSAGE) -> None:
        super().__init__(message, 499)


class DirectoryPickerTimeout(DirectoryPickerError):
    def __init__(self, message: str = TIMEOUT_MESSAGE) -> None:
        super().__init__(message, 504)


def platform_supported() -> bool:
    """The Shell folder window exists only on Windows; other hosts keep manual paths."""
    return os.name == "nt"


def helper_script_path() -> str:
    """Absolute path of the owned child script; never resolved through the caller's cwd."""
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), HELPER_NAME)


def resolve_initial_directory(workspace_path: str | None, requested: str | None = None,
                              *, cwd: str | None = None) -> str:
    """Return the existing absolute directory the window should open at.

    An explicit path wins, and a missing one falls back to its nearest existing
    parent so the window never opens somewhere the user did not ask for. Without
    an explicit path: this project's chosen workspace when it still exists, else
    the host's working directory, else that directory's nearest existing parent.
    """
    if isinstance(requested, str) and requested.strip():
        return _nearest_existing_directory(requested)
    fallback = cwd or _current_directory()
    if isinstance(workspace_path, str) and workspace_path.strip() and _is_directory(workspace_path):
        return os.path.abspath(workspace_path)
    return _nearest_existing_directory(fallback)


def normalize_answer(payload: Any) -> dict[str, Any]:
    """Validate one picker answer; both the child parser and the route use this."""
    if not isinstance(payload, dict):
        raise DirectoryPickerError(UNEXPECTED_MESSAGE, 500)
    selected = payload.get("selected")
    if not isinstance(selected, bool):
        raise DirectoryPickerError(UNEXPECTED_MESSAGE, 500)
    if not selected:
        return {"selected": False, "path": None}
    path = payload.get("path")
    if not isinstance(path, str) or not os.path.isabs(path) or not _is_directory(path):
        raise DirectoryPickerError(UNEXPECTED_MESSAGE, 500)
    return {"selected": True, "path": os.path.abspath(path)}


async def choose_directory(initial_path: str, *, request: Any = None,
                           timeout: float = HELPER_TIMEOUT_S) -> dict[str, Any]:
    """Open one native folder window and report the user's answer.

    request is the aiohttp request whose connection owns the window: if the page
    closes while the window waits, the owned child is killed instead of leaving a
    modal window behind. Every exit path kills and reaps the child.
    """
    if not platform_supported():
        raise DirectoryPickerUnavailable()
    starter = asyncio.create_task(_start_helper(initial_path))
    try:
        process = await asyncio.shield(starter)
    except asyncio.CancelledError:
        # Subprocess creation can finish after request cancellation. Retain its
        # ownership receipt, then close exactly that child before propagating.
        try:
            process = await starter
        except Exception:
            pass
        else:
            await _terminate(process)
        raise
    try:
        return await _collect(process, request=request, timeout=timeout)
    finally:
        cleanup = asyncio.create_task(_terminate(process))
        try:
            await asyncio.shield(cleanup)
        except asyncio.CancelledError:
            await cleanup
            raise


async def _start_helper(initial_path: str) -> Any:
    script = helper_script_path()
    if not os.path.isfile(script):
        raise DirectoryPickerError("原生目录窗口组件缺失", 500)
    executable = sys.executable
    if not executable:
        raise DirectoryPickerError("找不到可用的 Python 解释器来打开目录窗口", 500)
    options: dict[str, Any] = {
        "stdin": asyncio.subprocess.DEVNULL,
        "stdout": asyncio.subprocess.PIPE,
        "stderr": asyncio.subprocess.DEVNULL,
    }
    if os.name == "nt":
        options["creationflags"] = CREATE_NO_WINDOW
    try:
        return await asyncio.create_subprocess_exec(
            executable, "-X", "utf8", script, str(initial_path), **options)
    except OSError as exc:
        raise DirectoryPickerError("无法启动原生目录窗口", 500) from exc


async def _collect(process: Any, *, request: Any, timeout: float) -> dict[str, Any]:
    reader = asyncio.ensure_future(_read_helper(process))
    watcher = asyncio.ensure_future(_connection_closed(request))
    try:
        done, _ = await asyncio.wait({reader, watcher}, timeout=timeout,
                                     return_when=asyncio.FIRST_COMPLETED)
        if reader in done:
            raw = reader.result()
            if process.returncode != 0:
                raise DirectoryPickerError(UNEXPECTED_MESSAGE, 500)
            return _decode(raw)
        if watcher in done:
            raise DirectoryPickerCancelled()
        raise DirectoryPickerTimeout()
    finally:
        for task in (reader, watcher):
            if not task.done():
                task.cancel()
        await asyncio.gather(reader, watcher, return_exceptions=True)


async def _read_helper(process: Any) -> bytes:
    stdout, _ = await process.communicate()
    return stdout or b""


async def _connection_closed(request: Any) -> None:
    if request is None:
        await asyncio.Event().wait()
    while True:
        transport = getattr(request, "transport", None)
        if transport is None or transport.is_closing():
            return
        await asyncio.sleep(CLOSE_POLL_S)


def _decode(raw: bytes) -> dict[str, Any]:
    if not raw or len(raw) > STDOUT_LIMIT:
        raise DirectoryPickerError(UNEXPECTED_MESSAGE, 500)
    try:
        payload = json.loads(raw.decode("utf-8", "strict").strip())
    except (UnicodeDecodeError, ValueError):
        raise DirectoryPickerError(UNEXPECTED_MESSAGE, 500) from None
    if isinstance(payload, dict):
        detail = payload.get("error")
        if isinstance(detail, str) and detail.strip():
            raise DirectoryPickerError(detail.strip()[:240], 500)
    return normalize_answer(payload)


async def _terminate(process: Any) -> None:
    """Dispose only the child receipt returned by our own subprocess factory."""
    if process.returncode is None:
        with contextlib.suppress(ProcessLookupError):
            process.kill()
    await process.wait()


def _current_directory() -> str:
    try:
        return os.getcwd()
    except OSError:
        return os.path.abspath(os.sep)


def _is_directory(path: str) -> bool:
    try:
        return os.path.isdir(path)
    except (OSError, ValueError):
        return False


def _nearest_existing_directory(raw: str) -> str:
    try:
        start = Path(os.path.abspath(raw))
    except (OSError, TypeError, ValueError):
        start = Path(_current_directory())
    for candidate in (start, *start.parents):
        if _is_directory(str(candidate)):
            return str(candidate)
    return start.anchor or os.path.abspath(os.sep)
