"""Standalone application construction; no ComfyUI or DSH process is required."""
from __future__ import annotations

import asyncio
import json
import logging
from pathlib import Path

from aiohttp import web

from .backend import Backend
from .host import HostAdapter, OptionalDependencyUnavailable, VendorRuntime, confined_path
from .storage import LocalStorage

_LOG = logging.getLogger(__name__)
DEFAULT_VENDOR = Path(__file__).resolve().parents[1] / "vendor" / "ComfyArt@2f7de453"


@web.middleware
async def _errors(request, handler):
    host = request.app["cocanvas.host"]
    if request.transport:
        socket = request.transport.get_extra_info("sockname")
        if socket:
            host.port = socket[1]
    try:
        return await handler(request)
    except OptionalDependencyUnavailable as exc:
        return web.json_response({"error": {"type": "optional_dependency_missing", "message": str(exc)}}, status=503)
    except json.JSONDecodeError:
        return web.json_response({"error": "invalid JSON body"}, status=400)


def create_app(*, data_dir: str | Path | None = None, comfy_url: str = "http://127.0.0.1:8188",
               port: int = 8190, vendor_dir: str | Path | None = None,
               dist_dir: str | Path | None = None, max_upload_mb: int = 128) -> web.Application:
    """Create one disk-backed canvas; all vendor modules are isolated per instance.

    data_dir owns userdata, SQL project/chat storage, settings and local media.
    vendor_dir supplies the existing routes/providers; dist_dir supplies an already
    built frontend. Backend availability is never a prerequisite for construction.
    """
    root = Path(vendor_dir or DEFAULT_VENDOR).expanduser().resolve()
    if not (root / "api" / "projects.py").is_file():
        raise ValueError(f"ComfyArt fork was not found at {root}")
    data = Path(data_dir or Path.home() / ".cocanvas").expanduser().resolve()
    data.mkdir(parents=True, exist_ok=True)
    dist = Path(dist_dir).expanduser().resolve() if dist_dir else root / "dist"
    if max_upload_mb < 1:
        raise ValueError("max_upload_mb must be positive")
    app = web.Application(middlewares=[_errors], client_max_size=max_upload_mb * 1024 * 1024)
    host = HostAdapter(data, port)
    storage = LocalStorage(host)
    backend = Backend(comfy_url, host, storage)
    app["cocanvas.host"] = host
    app["cocanvas.backend"] = backend
    app["cocanvas.comfy_url"] = backend.url
    app["cocanvas.data_dir"] = data
    runtime = VendorRuntime(root, host, backend.url)
    app["cocanvas.vendor"] = runtime
    # Original methods and stores are reused at BOTH frontend-compatible prefixes.
    for route in host.routes:
        app.add_routes([route])
        app.add_routes([web.RouteDef(route.method, "/api" + route.path, route.handler, dict(route.kwargs))])

    async def lifespan(_app):
        host.loop = asyncio.get_running_loop()
        await backend.start()
        try:
            runtime.load("api.bot").reap_stale_messages()
            yield
        finally:
            await runtime.close()
            await backend.close()
    app.cleanup_ctx.append(lifespan)

    async def shutdown(_app):
        await backend.shutdown()
    app.on_shutdown.append(shutdown)

    async def health(_request):
        return web.json_response({"app": "CoCanvas", "mode": "standalone", "data_dir": str(data),
            "comfy_url": backend.url, "frontend_built": (dist / "index.html").is_file(),
            "agents_auto_start": False, "local_storage": True})

    async def status(_request):
        online, detail = await backend.probe()
        return web.json_response({"app": "CoCanvas", "standalone": True,
            "backend": {"url": backend.url, "reachable": online, "detail": detail},
            "manual_start_required": not online, "agents_auto_start": False})

    async def redirect(_request):
        raise web.HTTPFound("/comfyart/")

    async def index(_request):
        target = dist / "index.html"
        if not target.is_file():
            return web.json_response({"error": "frontend_not_built", "message": "Build the fork frontend manually before opening CoCanvas."}, status=503)
        return web.FileResponse(target, headers={"Cache-Control": "no-cache"})

    async def workflow(request):
        target = confined_path(root / "workflows", request.match_info["name"])
        if target.suffix != ".json" or not target.is_file():
            raise web.HTTPNotFound()
        return web.FileResponse(target, headers={"Cache-Control": "no-cache"})

    async def api_proxy(request):
        # A miss in local workbench routes is a real 404, never a backend fallback.
        if request.match_info.get("tail", "").startswith(("comfyart/workbench", "comfyart/projects", "comfyart/bot", "comfyart/mcp", "comfyart/userdata", "comfyart/settings")):
            raise web.HTTPNotFound()
        return await backend.proxy(request)

    app.router.add_get("/health", health)
    app.router.add_get("/api/cocanvas/status", status)
    app.router.add_get("/", redirect)
    app.router.add_get("/comfyart", redirect)
    app.router.add_get("/comfyart/", index)
    app.router.add_get("/comfyart/workflows/{name}", workflow)
    if (dist / "assets").is_dir():
        app.router.add_static("/comfyart/assets", dist / "assets", show_index=False)
    app.router.add_get("/api/userdata", storage.list_userdata)
    app.router.add_get("/userdata", storage.list_userdata)
    for prefix in ("/api/userdata/", "/userdata/"):
        app.router.add_route("*", prefix + "{file:.*}", storage.userdata)
    for prefix in ("/api", ""):
        app.router.add_post(prefix + "/upload/image", storage.upload)
        app.router.add_get(prefix + "/view", storage.local_view)
    app.router.add_get("/ws", backend.websocket)
    app.router.add_get("/api/ws", backend.generation_websocket)
    # The original frontend sometimes accesses generation endpoints without /api.
    for path in ("prompt", "queue", "history", "history/{id}", "system_stats", "object_info", "object_info/{name}", "models", "models/{name}", "interrupt", "free", "embeddings", "features"):
        app.router.add_route("*", "/" + path, backend.proxy)
    app.router.add_route("*", "/api/{tail:.*}", api_proxy)
    for path in ("model-paths", "instances", "instances/{tail:.*}", "remote/{tail:.*}", "cloud/{tail:.*}", "ocr", "pdf"):
        app.router.add_route("*", "/comfyart/" + path, backend.proxy)
    return app
