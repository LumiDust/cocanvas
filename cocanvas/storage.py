"""Disk-backed userdata and canvas assets, independent of generation backends."""
from __future__ import annotations

import os
import uuid
from pathlib import Path

from aiohttp import web

from .host import confined_path


class LocalStorage:
    def __init__(self, host):
        self.host = host

    def user_path(self, request, value):
        return Path(self.host.user_manager.get_request_user_filepath(request, value, create_dir=False))

    async def list_userdata(self, request):
        user = self.host.user_manager.get_request_user_id(request)
        root = Path(self.host.folders.get_public_user_directory(user))
        directory = request.query.get("dir", "").strip("/")
        target = confined_path(root, directory) if directory else root
        if not target.is_dir():
            raise web.HTTPNotFound()
        recursive = request.query.get("recurse", "false").lower() == "true"
        full_info = request.query.get("full_info", "false").lower() == "true"
        split = request.query.get("split", "false").lower() == "true"
        files = sorted(target.rglob("*") if recursive else target.iterdir())
        rows = []
        for path in files:
            if not path.is_file() or path.is_symlink() or not path.resolve().is_relative_to(root.resolve()):
                continue
            relative = path.relative_to(target).as_posix()
            if full_info:
                stat = path.stat()
                rows.append({"path": relative, "size": stat.st_size, "modified": stat.st_mtime, "created": stat.st_ctime})
            else:
                rows.append(relative.split("/") if split else relative)
        return web.json_response(rows)

    async def userdata(self, request):
        if request.method not in ("GET", "HEAD", "POST", "PUT", "DELETE"):
            raise web.HTTPMethodNotAllowed(request.method, ("GET", "HEAD", "POST", "PUT", "DELETE"))
        path = self.user_path(request, request.match_info["file"])
        if request.method in ("GET", "HEAD"):
            if not path.is_file():
                return web.Response(status=204)
            return web.FileResponse(path, headers={"Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff"})
        if request.method == "DELETE":
            if path.is_file():
                path.unlink()
            return web.json_response({"deleted": True})
        overwrite = request.query.get("overwrite", "true").lower() == "true"
        if path.exists() and not overwrite:
            return web.json_response({"error": "file already exists"}, status=409)
        body = await request.read()
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + "." + uuid.uuid4().hex + ".tmp")
        try:
            tmp.write_bytes(body)
            if overwrite:
                os.replace(tmp, path)
            else:
                # Exclusive publication also handles overlapping create-only requests.
                try:
                    os.link(tmp, path)
                except FileExistsError:
                    return web.json_response({"error": "file already exists"}, status=409)
        finally:
            tmp.unlink(missing_ok=True)
        if request.query.get("full_info", "false").lower() == "true":
            stat = path.stat()
            return web.json_response({"path": request.match_info["file"], "size": stat.st_size, "modified": stat.st_mtime})
        return web.json_response(request.match_info["file"])

    def media_path(self, kind, subfolder, name):
        root = self.host.folders.get_directory_by_type(kind)
        if root is None:
            raise web.HTTPBadRequest(text='{"error":"invalid media type"}', content_type="application/json")
        relative = subfolder.replace("\\", "/").strip("/") + "/" + name if subfolder else name
        return confined_path(Path(root), relative)

    async def upload(self, request):
        if not request.content_type.startswith("multipart/"):
            raise web.HTTPBadRequest(text='{"error":"multipart form required"}', content_type="application/json")
        reader = await request.multipart()
        fields, asset, filename = {}, None, ""
        try:
            while True:
                field = await reader.next()
                if field is None:
                    break
                if field.name in ("image", "file"):
                    if asset is not None:
                        raise web.HTTPBadRequest(text="one file per upload")
                    filename = field.filename or "upload.bin"
                    if "/" in filename or "\\" in filename:
                        raise web.HTTPBadRequest(text="invalid upload filename")
                    temp_root = Path(self.host.folders.get_temp_directory())
                    temp_root.mkdir(parents=True, exist_ok=True)
                    asset = temp_root / (uuid.uuid4().hex + ".upload")
                    total = 0
                    with asset.open("wb") as stream:
                        while chunk := await field.read_chunk():
                            total += len(chunk)
                            if total > request.client_max_size:
                                raise web.HTTPRequestEntityTooLarge(max_size=request.client_max_size, actual_size=total)
                            stream.write(chunk)
                else:
                    fields[field.name] = await field.text()
            if asset is None:
                raise web.HTTPBadRequest(text='{"error":"image file required"}', content_type="application/json")
            kind = fields.get("type", "input")
            subfolder = fields.get("subfolder", "")
            target = self.media_path(kind, subfolder, filename)
            overwrite = fields.get("overwrite", "false").lower() in ("true", "1")
            if not overwrite:
                original, counter = target, 1
                while target.exists():
                    target = original.with_name(f"{original.stem} ({counter}){original.suffix}")
                    counter += 1
            target.parent.mkdir(parents=True, exist_ok=True)
            os.replace(asset, target)
            return web.json_response({"name": target.name, "subfolder": subfolder, "type": kind})
        finally:
            if asset is not None:
                asset.unlink(missing_ok=True)

    def view_file(self, request):
        return self.media_path(request.query.get("type", "output"), request.query.get("subfolder", ""), request.query.get("filename", ""))

    async def local_view(self, request):
        path = self.view_file(request)
        if path.is_file():
            headers = {"Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff"}
            if path.suffix.lower() in (".svg", ".html", ".htm"):
                headers["Content-Security-Policy"] = "sandbox; default-src 'none'; style-src 'unsafe-inline'"
            return web.FileResponse(path, headers=headers)
        return await request.app["cocanvas.backend"].proxy(request, cache_path=path)
