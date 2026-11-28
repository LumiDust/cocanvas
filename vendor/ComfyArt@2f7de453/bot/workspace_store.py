"""Per-user, per-project workspace choices.

A workspace is a directory the user picks; ComfyArt never invents one. This
module owns the facts the canvas asks for: which (user, project) chose which
directory, whether it exists right now, and whether a missing directory still
needs explicit creation confirmation.

Host adapter: ``folder_paths.get_user_directory()`` names the per-install user
root. State lives below ``comfyart/workbench/<user-sha256>.json`` so one user's
choices are never returned to another. The legacy single document
``comfyart/workbench.json`` is read only for entries whose recorded user matches;
it is never rewritten here. Reads never create host directories, while writes use
an atomic replace under a cross-thread and cross-process lock.
"""
from __future__ import annotations

import hashlib
import contextlib
import json
import os
from pathlib import Path
import tempfile
import threading
import time
from typing import Any, Iterator

import folder_paths

STATE_VERSION = 1
_PROCESS_LOCK = threading.RLock()


class WorkspaceError(ValueError):
    """A caller-correctable workspace error, carrying the HTTP status to use."""

    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.status = status


def empty_workspace() -> dict[str, Any]:
    return {"name": "", "path": "", "exists": False, "chosen": False}


def get_workspace(project: str, user: str) -> dict[str, Any]:
    """Return this user's chosen workspace for one project; never creates anything.

    The returned shape is always ``{name, path, exists, chosen}``. A blank or
    unknown (user, project) yields the empty shape, and a chosen directory that
    has since been deleted reports ``chosen=True, exists=False``.
    """
    if not isinstance(project, str) or not isinstance(user, str):
        return empty_workspace()
    project_text, user_text = project.strip(), user.strip()
    if not project_text or not user_text:
        return empty_workspace()
    try:
        projects, _ = _load_projects(user_text)
    except (OSError, ValueError, RuntimeError):
        return empty_workspace()
    entry = projects.get(project_text)
    if not isinstance(entry, dict):
        return empty_workspace()
    path_text = entry.get("path")
    if not isinstance(path_text, str) or not path_text:
        return empty_workspace()
    try:
        target = Path(path_text)
    except (OSError, ValueError):
        return empty_workspace()
    name = entry.get("name") if isinstance(entry.get("name"), str) else ""
    return {"name": name or target.name or path_text, "path": path_text,
            "exists": _is_dir(target), "chosen": True}


def choose_workspace(project: str, user: str, name: str, path: str, *,
                     create: bool = False) -> dict[str, Any]:
    """Validate and record one workspace choice.

    An existing directory is saved immediately. A missing directory returns
    ``needs_confirmation=True`` and changes nothing unless ``create`` is exactly
    ``True``; only then is it created. ``created`` reports whether this call
    actually made the directory, never whether a directory merely exists.
    """
    if not isinstance(create, bool):
        raise WorkspaceError("create must be a boolean")
    project_text = _text(project, "project", required=True)
    user_text = _text(user, "user", required=True)
    label = _text(name, "name", required=True)
    target = _absolute_path(_text(path, "path", required=True))

    if _is_dir(target):
        created = False
    else:
        if _path_exists(target):
            raise WorkspaceError("path is not a directory")
        if create is not True:
            return {"name": label, "path": str(target), "exists": False, "chosen": False,
                    "needs_confirmation": True, "created": False, "saved": False}
        try:
            target.mkdir(parents=True, exist_ok=False)
            created = True
        except FileExistsError:
            if not _is_dir(target):
                raise WorkspaceError("path is not a directory") from None
            created = False
        except OSError as exc:
            raise WorkspaceError("could not create workspace: " + str(exc)) from exc

    try:
        _save_workspace(user_text, project_text, label, str(target))
    except OSError as exc:
        raise WorkspaceError("could not save workspace: " + str(exc), status=500) from exc
    return {"name": label, "path": str(target), "exists": True, "chosen": True,
            "needs_confirmation": False, "created": created, "saved": True}


def _text(value: Any, field: str, *, required: bool) -> str:
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise WorkspaceError(field + " must be a string")
    text = value.strip()
    if required and not text:
        raise WorkspaceError(field + " is required")
    return text


def _absolute_path(raw: str) -> Path:
    if "\x00" in raw:
        raise WorkspaceError("path is invalid")
    if not Path(raw).is_absolute():
        raise WorkspaceError("path must be absolute")
    try:
        return Path(os.path.abspath(raw))
    except (OSError, ValueError) as exc:
        raise WorkspaceError("path is invalid") from exc


def _is_dir(path: Path) -> bool:
    try:
        return path.is_dir()
    except (OSError, ValueError):
        return False


def _path_exists(path: Path) -> bool:
    try:
        return path.exists() or path.is_symlink()
    except (OSError, ValueError):
        return False


def _state_root() -> Path:
    getter = getattr(folder_paths, "get_user_directory", None)
    if not callable(getter):
        raise WorkspaceError("host user directory is unavailable", status=500)
    try:
        root = Path(getter())
    except (TypeError, OSError, ValueError) as exc:
        raise WorkspaceError("host user directory is unavailable", status=500) from exc
    return root / "comfyart" / "workbench"


def _legacy_path() -> Path:
    return _state_root().parent / "workbench.json"


def _user_key(user: str) -> str:
    # Lowercase digests stay distinct on case-insensitive host filesystems.
    return hashlib.sha256(user.encode("utf-8")).hexdigest()


def _state_path(user: str) -> Path:
    return _state_root() / (_user_key(user) + ".json")


def _lock_path(user: str) -> Path:
    return _state_root() / ".locks" / (_user_key(user) + ".lock")


def _load_document(path: Path) -> tuple[Any, bool]:
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None, False
    except (OSError, UnicodeError):
        return None, False
    try:
        return json.loads(text), False
    except ValueError:
        return None, True


def _normalize_entry(entry: Any) -> dict[str, str] | None:
    if not isinstance(entry, dict):
        return None
    path = entry.get("path")
    if not isinstance(path, str) or not path.strip() or not os.path.isabs(path.strip()):
        return None
    name = entry.get("name") if isinstance(entry.get("name"), str) else ""
    return {"name": name.strip(), "path": path.strip()}


def _legacy_projects(user: str) -> dict[str, dict[str, str]]:
    document, _ = _load_document(_legacy_path())
    if not isinstance(document, dict):
        return {}
    rows = document.get("workspaces")
    if not isinstance(rows, dict):
        return {}
    projects: dict[str, dict[str, str]] = {}
    for project, entry in rows.items():
        if not isinstance(project, str) or not project.strip():
            continue
        if not isinstance(entry, dict) or entry.get("user") != user:
            continue
        normalized = _normalize_entry(entry)
        if normalized is not None:
            projects[project] = normalized
    return projects


def _load_projects(user: str) -> tuple[dict[str, dict[str, str]], Path | None]:
    projects = _legacy_projects(user)
    state_path = _state_path(user)
    document, corrupt = _load_document(state_path)
    if isinstance(document, dict) and document.get("user") == user:
        rows = document.get("projects")
        if isinstance(rows, dict):
            for project, entry in rows.items():
                if not isinstance(project, str) or not project.strip():
                    continue
                normalized = _normalize_entry(entry)
                if normalized is not None:
                    projects[project] = normalized
    return projects, (state_path if corrupt else None)


def _preserve_corrupt(path: Path) -> None:
    try:
        os.replace(path, path.with_name(path.name + ".corrupt-" + str(time.time_ns())))
    except OSError:
        pass


def _save_workspace(user: str, project: str, name: str, path: str) -> None:
    with _exclusive(user):
        projects, corrupt = _load_projects(user)
        if corrupt is not None:
            _preserve_corrupt(corrupt)
        projects[project] = {"name": name, "path": path}
        _atomic_write(_state_path(user), {"version": STATE_VERSION, "user": user,
                                          "projects": projects})


@contextlib.contextmanager
def _exclusive(user: str) -> Iterator[None]:
    lock_path = _lock_path(user)
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with _PROCESS_LOCK:
        with open(lock_path, "a+b") as handle:
            _lock_handle(handle)
            try:
                yield
            finally:
                _unlock_handle(handle)


def _lock_handle(handle) -> None:
    # Lock byte zero without writing first: a write before the lock races other processes.
    handle.seek(0)
    if os.name == "nt":
        import msvcrt
        msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK, 1)
    else:
        import fcntl
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX)


def _unlock_handle(handle) -> None:
    if os.name == "nt":
        import msvcrt
        handle.seek(0)
        msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
    else:
        import fcntl
        fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def _atomic_write(path: Path, document: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            json.dump(document, handle, ensure_ascii=False, indent=2, sort_keys=True)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        for attempt in range(6):
            try:
                os.replace(temp_name, path)
                break
            except PermissionError:
                if attempt == 5:
                    raise
                time.sleep(0.01)
    except BaseException:
        try:
            os.unlink(temp_name)
        except OSError:
            pass
        raise
