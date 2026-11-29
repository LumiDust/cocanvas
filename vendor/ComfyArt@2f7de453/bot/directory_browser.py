"""Read-only directory-picker facts, never file contents or recursive enumeration."""
from __future__ import annotations

import os
from pathlib import Path
import stat
import string
from typing import Any

MAX_SCANNED_ENTRIES = 20_000


class DirectoryBrowserError(ValueError):
    """A caller-correctable browsing failure with a stable HTTP status."""

    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.status = status


def browse_directories(path: str, *, offset: int = 0, limit: int = 100) -> dict[str, Any]:
    """List direct children of an absolute directory without changing disk or cwd.

    Selected symlinks resolve to their target; parent navigation is then relative
    to that resolved directory. Child symlinks stay selectable absolute paths.
    """
    if not isinstance(path, str) or not path or "\x00" in path:
        raise DirectoryBrowserError("path must be a nonempty absolute directory path")
    if not Path(path).is_absolute():
        raise DirectoryBrowserError("path must be absolute; tilde and relative paths are not supported")
    try:
        target = Path(path).resolve()
        notice = None
        while True:
            try:
                mode = target.stat().st_mode
            except FileNotFoundError:
                if target.parent == target:
                    raise DirectoryBrowserError("directory has no existing parent; choose another path") from None
                target = target.parent
                notice = "目录尚不存在，已显示最近的上级目录。"
                continue
            if not stat.S_ISDIR(mode):
                raise DirectoryBrowserError("path is not a directory; choose a directory")
            break
        directories = []
        with os.scandir(target) as entries:
            for scanned, entry in enumerate(entries, start=1):
                if scanned > MAX_SCANNED_ENTRIES:
                    raise DirectoryBrowserError("directory has too many entries to browse; enter a more specific path")
                if entry.is_dir():
                    directories.append({"name": entry.name, "path": str(target / entry.name)})
    except DirectoryBrowserError:
        raise
    except PermissionError:
        raise DirectoryBrowserError("directory access denied; choose a readable directory", 403) from None
    except NotADirectoryError:
        raise DirectoryBrowserError("path is not a directory; choose a directory") from None
    except FileNotFoundError:
        raise DirectoryBrowserError("directory does not exist; choose an existing directory") from None
    except (OSError, ValueError, RuntimeError):
        raise DirectoryBrowserError("directory is unavailable; check the path and choose another directory") from None
    directories.sort(key=lambda row: (row["name"].casefold(), row["name"]))
    if os.name == "nt":
        roots = [str(Path(letter + ":/")) for letter in string.ascii_uppercase
                 if Path(letter + ":/").is_dir()]
    else:
        roots = ["/"]
    page = directories[offset:offset + limit]
    has_more = offset + len(page) < len(directories)
    result = {"path": str(target),
            "parent": str(target.parent) if target.parent != target else None,
            "roots": [{"name": root, "path": root} for root in roots],
            "directories": page,
            "next_offset": offset + len(page) if has_more else None, "has_more": has_more}
    if notice:
        result["notice"] = notice
    return result
