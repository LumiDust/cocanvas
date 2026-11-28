"""Explicit adapters for the small ComfyArt host interface.

Vendor modules run under an application-private namespace. Their host imports are
bound here, not installed as fake global server/comfy/folder_paths modules. The
ComfyUI extension entry point (and its torch/node imports) is never executed.
"""
from __future__ import annotations

import asyncio
import builtins
import importlib
import importlib.abc
import importlib.machinery
import importlib.util
import re
import sys
import types
import uuid
from pathlib import Path

from aiohttp import web


class OptionalDependencyUnavailable(RuntimeError):
    """An optional media operation was requested without its real dependency."""


class _DeferredDependency:
    def __init__(self, package: str, name: str):
        self.package, self.name = package, name

    def __getattr__(self, name):
        if name.endswith("Error"):
            return OptionalDependencyUnavailable
        return _DeferredDependency(self.package, self.name + "." + name)

    def __call__(self, *args, **kwargs):
        raise OptionalDependencyUnavailable(
            f"{self.name} requires optional package {self.package}; install the media extra manually"
        )


class _MissingModule(types.ModuleType):
    def __init__(self, name):
        super().__init__(name)
        self.__path__ = []

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        if name.endswith("Error"):
            return OptionalDependencyUnavailable
        return _DeferredDependency(self.__name__, self.__name__ + "." + name)


_RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}


def confined_path(root: Path, value: str) -> Path:
    """Resolve a portable relative path, including encoded slash paths from userdata."""
    value = value.replace("\\", "/")
    parts = value.split("/")
    if (not value or value.startswith("/") or any(
        part in ("", ".", "..") or any(c in part for c in '\x00<>:"|?*')
        or part.endswith((" ", ".")) or part.split(".")[0].upper() in _RESERVED
        for part in parts
    )):
        raise web.HTTPBadRequest(text='{"error":"invalid relative path"}', content_type="application/json")
    root = root.resolve()
    path = root.joinpath(*parts).resolve()
    if not path.is_relative_to(root):
        raise web.HTTPForbidden(text='{"error":"path leaves local storage"}', content_type="application/json")
    return path


class LocalUsers:
    def __init__(self, root: Path):
        self.root = root

    def get_request_user_id(self, request):
        user = request.headers.get("Comfy-User", "default")
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}", user):
            raise web.HTTPBadRequest(text='{"error":"invalid Comfy-User"}', content_type="application/json")
        confined_path(self.root, user)
        return user

    def get_request_user_filepath(self, request, file, create_dir=True):
        root = confined_path(self.root, self.get_request_user_id(request))
        path = confined_path(root, file)
        if create_dir:
            path.parent.mkdir(parents=True, exist_ok=True)
        return str(path)


class LocalFolders:
    def __init__(self, data_dir: Path):
        self.data_dir = data_dir
        self.users = LocalUsers(data_dir / "users")

    def get_user_directory(self):
        return str(self.data_dir / "users")

    def get_public_user_directory(self, user):
        return str(confined_path(self.data_dir / "users", user))

    def get_system_user_directory(self, app):
        return str(confined_path(self.data_dir, app))

    def get_directory_by_type(self, kind):
        if kind not in ("input", "output", "temp"):
            return None
        return str(self.data_dir / "media" / kind)

    def get_input_directory(self):
        return self.get_directory_by_type("input")

    def get_output_directory(self):
        return self.get_directory_by_type("output")

    def get_temp_directory(self):
        return self.get_directory_by_type("temp")


class HostAdapter:
    def __init__(self, data_dir: Path, port: int):
        self.routes = web.RouteTableDef()
        self.folders = LocalFolders(data_dir)
        self.user_manager = self.folders.users
        self.port = port
        self.sockets = {}
        self.queue_remaining = None  # unknown is not an empty ComfyUI queue
        self.prompt_queue = types.SimpleNamespace(get_tasks_remaining=lambda: self.queue_remaining)
        self.tasks = set()
        self.loop = None
        self.stopping = False

    def send_sync(self, event, data, sid=None):
        if self.loop is None or self.stopping:
            return
        def submit():
            task = self.loop.create_task(self._send(event, data, sid))
            self.tasks.add(task)
            task.add_done_callback(self.tasks.discard)
        self.loop.call_soon_threadsafe(submit)

    async def _send(self, event, data, sid):
        sockets = [self.sockets[sid]] if sid in self.sockets else ([] if sid else list(self.sockets.values()))
        for socket in sockets:
            if not socket.closed:
                try:
                    await socket.send_json({"type": event, "data": data})
                except (ConnectionError, RuntimeError):
                    pass


class _VendorLoader(importlib.machinery.SourceFileLoader):
    def __init__(self, runtime, fullname, path):
        super().__init__(fullname, path)
        self.runtime = runtime

    def exec_module(self, module):
        module.__dict__["__builtins__"] = {**vars(builtins), "__import__": self.runtime.import_host}
        super().exec_module(module)


class _VendorFinder(importlib.abc.MetaPathFinder):
    def __init__(self, runtime):
        self.runtime = runtime

    def find_spec(self, fullname, path=None, target=None):
        prefix = self.runtime.namespace + "."
        if not fullname.startswith(prefix):
            return None
        relative = fullname[len(prefix):].split(".")
        base = self.runtime.root.joinpath(*relative)
        package = base / "__init__.py"
        source = package if package.is_file() else base.with_suffix(".py")
        if not source.is_file():
            return None
        loader = _VendorLoader(self.runtime, fullname, str(source))
        return importlib.util.spec_from_file_location(fullname, source, loader=loader,
            submodule_search_locations=[str(base)] if package.is_file() else None)


class VendorRuntime:
    """Bind real vendor routes and stores to one standalone application's host."""
    ROUTE_MODULES = ("settings", "providers", "bot", "bot_complete", "projects", "mcp", "mcp_commands", "userdata", "thumbs", "workbench_state")

    def __init__(self, root: Path, host: HostAdapter, comfy_url: str):
        self.root, self.host = root, host
        self.namespace = "_cocanvas_vendor_" + uuid.uuid4().hex
        self.finder = _VendorFinder(self)
        self.missing = {}
        self.server = types.SimpleNamespace(PromptServer=types.SimpleNamespace(instance=host))
        for name, directory in ((self.namespace, root), (self.namespace + ".api", root / "api")):
            module = types.ModuleType(name)
            module.__package__ = name
            module.__path__ = [str(directory)]
            module.__file__ = str(directory / "__init__.py")
            sys.modules[name] = module
        sys.modules[self.namespace].api = sys.modules[self.namespace + ".api"]
        sys.meta_path.insert(0, self.finder)
        try:
            for name in self.ROUTE_MODULES:
                self.load("api." + name)
            state = self.load("api.workbench_state")
            state.DEFAULT_COMFY = comfy_url
        except BaseException:
            self.unload()
            raise

    def import_host(self, name, globals=None, locals=None, fromlist=(), level=0):
        if level == 0:
            if name == "server":
                return self.server
            if name == "folder_paths":
                return self.host.folders
            if name.split(".")[0] in ("torch", "comfy"):
                raise ImportError(f"{name} is not part of the standalone host interface")
            if name.split(".")[0] in ("av", "PIL", "pypdfium2"):
                try:
                    return builtins.__import__(name, globals, locals, fromlist, level)
                except ModuleNotFoundError as exc:
                    if exc.name != name.split(".")[0]:
                        raise
                    return self.missing.setdefault(name, _MissingModule(name))
        return builtins.__import__(name, globals, locals, fromlist, level)

    def load(self, name):
        return importlib.import_module(self.namespace + "." + name)

    async def close(self):
        self.host.stopping = True
        common = self.load("api._common")
        tasks = list(common._TASKS) + list(self.host.tasks)
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        for socket in list(self.host.sockets.values()):
            await socket.close()
        db = self.load("api.db")
        for engine in db._engines.values():
            engine.dispose()
        self.unload()

    def unload(self):
        if self.finder in sys.meta_path:
            sys.meta_path.remove(self.finder)
        for name in list(sys.modules):
            if name == self.namespace or name.startswith(self.namespace + "."):
                del sys.modules[name]
