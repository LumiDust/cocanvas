"""Optional ComfyUI transport. Never boots a backend or retries task submission."""
from __future__ import annotations

import asyncio
import contextlib
import json
import os
import uuid
from pathlib import Path

import aiohttp
from aiohttp import web
from yarl import URL


_HOP_HEADERS = {"connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "host", "content-length"}


def _headers(headers):
    connection_tokens = {part.strip().lower() for part in headers.get("Connection", "").split(",")}
    return {key: value for key, value in headers.items() if key.lower() not in _HOP_HEADERS | connection_tokens}


# ComfyUI rejects cross-origin callers on the asset routes (403 on Origin / Sec-Fetch-Site).
# Translate only same-origin browser requests; preserve foreign-origin checks upstream.
_BROWSER_ORIGIN_HEADERS = {"origin", "referer", "sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest"}


def _request_headers(request):
    headers = _headers(request.headers)
    origin = request.headers.get("Origin")
    fetch_site = request.headers.get("Sec-Fetch-Site", "").lower()
    if (origin is not None and origin != f"{request.scheme}://{request.host}") or fetch_site in ("cross-site", "same-site"):
        return headers
    return {key: value for key, value in headers.items() if key.lower() not in _BROWSER_ORIGIN_HEADERS}


class Backend:
    def __init__(self, url, host, storage):
        parsed = URL(url)
        if parsed.scheme not in ("http", "https") or not parsed.host or parsed.query_string or parsed.fragment or parsed.user:
            raise ValueError("comfy_url must be an http(s) URL without credentials, query or fragment")
        self.url = str(parsed).rstrip("/")
        self.host, self.storage = host, storage
        self.session = None
        self.tasks = set()
        self.generation_sockets = set()
        self.mirrored = {}

    async def start(self):
        self.session = aiohttp.ClientSession(auto_decompress=False,
            timeout=aiohttp.ClientTimeout(total=None, sock_connect=3, sock_read=120))

    async def shutdown(self):
        sockets = list(self.host.sockets.values()) + list(self.generation_sockets)
        for socket in sockets:
            await socket.close(code=1001, message=b"CoCanvas shutting down")

    async def close(self):
        await self.shutdown()
        for task in list(self.tasks):
            task.cancel()
        if self.tasks:
            await asyncio.gather(*list(self.tasks), return_exceptions=True)
        if self.session:
            await self.session.close()

    def offline(self, detail="ComfyUI is offline"):
        self.host.queue_remaining = None
        return web.json_response({
            "error": {"type": "comfyui_offline", "message": "ComfyUI 未连接，请手动启动后重试；生成任务未提交。", "detail": str(detail)[:240]},
            "backend": self.url, "manual_start_required": True, "submitted": False,
        }, status=503)

    # Asset routes exist only under /api upstream; the vendor frontend also calls
    # /api/<legacy> which must land on the root routes, so only those are stripped.
    _API_ONLY_PREFIXES = ("assets",)

    def path(self, request):
        path = request.rel_url.path
        if not path.startswith("/api/"):
            return path
        if path[5:].split("/", 1)[0] in self._API_ONLY_PREFIXES:
            return path
        return path[4:]

    async def probe(self):
        try:
            async with self.session.get(self.url + "/system_stats", timeout=aiohttp.ClientTimeout(total=3), auto_decompress=True) as response:
                if response.status != 200:
                    return False, f"system_stats returned HTTP {response.status}"
                body = await response.json()
                if not isinstance(body, dict) or not isinstance(body.get("system"), dict):
                    return False, "system_stats did not identify a ComfyUI backend"
                return True, body
        except (aiohttp.ClientError, asyncio.TimeoutError, ValueError) as exc:
            return False, str(exc)

    async def _mirror_inputs(self, payload):
        strings = set()
        def visit(value):
            if isinstance(value, str):
                strings.add(value.removesuffix(" [input]"))
            elif isinstance(value, dict):
                for child in value.values():
                    visit(child)
            elif isinstance(value, list):
                for child in value:
                    visit(child)
        visit(payload)
        root = Path(self.host.folders.get_input_directory()).resolve()
        for relative in sorted(strings):
            try:
                path = self.storage.media_path("input", "", relative)
            except web.HTTPException:
                continue
            if not path.is_file() or not path.is_relative_to(root):
                continue
            stat = path.stat()
            identity = (stat.st_size, stat.st_mtime_ns)
            if self.mirrored.get(str(path)) == identity:
                continue
            subfolder = path.parent.relative_to(root).as_posix()
            if subfolder == ".":
                subfolder = ""
            with path.open("rb") as stream:
                form = aiohttp.FormData()
                form.add_field("image", stream, filename=path.name, content_type="application/octet-stream")
                form.add_field("type", "input")
                form.add_field("subfolder", subfolder)
                form.add_field("overwrite", "true")
                async with self.session.post(self.url + "/upload/image", data=form, auto_decompress=True) as response:
                    if response.status != 200:
                        raise ValueError(f"input sync returned HTTP {response.status}; prompt was not submitted")
                    saved = await response.json()
                    if saved.get("name") != path.name or saved.get("subfolder", "") != subfolder:
                        raise ValueError("backend renamed a canvas input; prompt was not submitted")
            self.mirrored[str(path)] = identity

    async def proxy(self, request, cache_path=None):
        path = self.path(request)
        body = await request.read() if request.can_read_body else None
        # A probe is read-only. No generation request is sent until it succeeds.
        generation = request.method == "POST" and path in ("/prompt", "/comfyart/remote/prompt", "/comfyart/cloud/prompt")
        if generation:
            available, detail = await self.probe()
            if not available:
                return self.offline(detail)
            try:
                payload = json.loads(body)
                if not isinstance(payload, dict):
                    raise ValueError("prompt body must be an object")
                await self._mirror_inputs(payload)
            except (ValueError, aiohttp.ClientError, asyncio.TimeoutError) as exc:
                return web.json_response({"error": {"type": "input_sync_failed", "message": str(exc)}, "submitted": False}, status=503)
        target = self.url + path
        if request.query_string:
            target += "?" + request.rel_url.raw_query_string
        temporary = None
        try:
            async with self.session.request(request.method, target, data=body, headers=_request_headers(request), allow_redirects=False,
                    auto_decompress=cache_path is not None) as upstream:
                headers = _headers(upstream.headers)
                if cache_path is not None:
                    headers = {key: value for key, value in headers.items() if key.lower() != "content-encoding"}
                if path == "/queue" and upstream.status == 200:
                    content = await upstream.read()
                    with contextlib.suppress(ValueError, TypeError):
                        queue = json.loads(content)
                        self.host.queue_remaining = len(queue.get("queue_running", [])) + len(queue.get("queue_pending", []))
                    return web.Response(status=upstream.status, body=content, headers=headers)
                response = web.StreamResponse(status=upstream.status, headers=headers)
                await response.prepare(request)
                sink = None
                if cache_path is not None and upstream.status == 200 and request.method == "GET":
                    cache_path.parent.mkdir(parents=True, exist_ok=True)
                    temporary = cache_path.with_name(cache_path.name + "." + uuid.uuid4().hex + ".part")
                    sink = temporary.open("wb")
                try:
                    async for chunk in upstream.content.iter_chunked(64 * 1024):
                        await response.write(chunk)
                        if sink:
                            sink.write(chunk)
                finally:
                    if sink:
                        sink.close()
                if temporary:
                    os.replace(temporary, cache_path)
                await response.write_eof()
                return response
        except (aiohttp.ClientError, asyncio.TimeoutError, OSError) as exc:
            if 'response' in locals() and response.prepared:
                raise
            if generation:
                # A connection can disappear after ComfyUI accepted the POST. Never
                # claim no task exists, and never automatically retry that request.
                return web.json_response({"error": {"type": "submission_unknown",
                    "message": "生成提交的连接中断；请检查 ComfyUI 历史后再决定是否重试。", "detail": str(exc)[:240]},
                    "submitted": None, "automatic_retry": False}, status=503)
            return self.offline(exc)
        finally:
            if temporary:
                temporary.unlink(missing_ok=True)

    async def _relay_upstream(self, socket, holder, query):
        last = None
        while not socket.closed:
            try:
                async with self.session.ws_connect(self.url + "/ws", params=query, heartbeat=30,
                        receive_timeout=None) as upstream:
                    holder["upstream"] = upstream
                    await socket.send_json({"type": "comfyart-backend", "data": {"reachable": True, "url": self.url}})
                    last = True
                    async for message in upstream:
                        if message.type == aiohttp.WSMsgType.TEXT:
                            await socket.send_str(message.data)
                        elif message.type == aiohttp.WSMsgType.BINARY:
                            await socket.send_bytes(message.data)
                        elif message.type == aiohttp.WSMsgType.ERROR:
                            break
            except (aiohttp.ClientError, asyncio.TimeoutError, ConnectionError) as exc:
                if last is not False and not socket.closed:
                    await socket.send_json({"type": "comfyart-backend", "data": {"reachable": False, "url": self.url,
                        "manual_start_required": True, "detail": str(exc)[:160]}})
                last = False
                self.host.queue_remaining = None
            finally:
                holder.pop("upstream", None)
            if not socket.closed:
                await asyncio.sleep(3)

    async def websocket(self, request):
        # /ws also carries local MCP/agent events and remains usable offline.
        sid = request.query.get("clientId") or uuid.uuid4().hex
        if len(sid) > 200:
            raise web.HTTPBadRequest(text="clientId too long")
        socket = web.WebSocketResponse(heartbeat=30, max_msg_size=32 * 1024 * 1024)
        await socket.prepare(request)
        old = self.host.sockets.get(sid)
        if old is not None:
            await old.close()
        self.host.sockets[sid] = socket
        holder = {}
        task = asyncio.create_task(self._relay_upstream(socket, holder, request.query))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)
        try:
            async for message in socket:
                upstream = holder.get("upstream")
                if upstream is not None and not upstream.closed:
                    if message.type == aiohttp.WSMsgType.TEXT:
                        await upstream.send_str(message.data)
                    elif message.type == aiohttp.WSMsgType.BINARY:
                        await upstream.send_bytes(message.data)
        finally:
            if self.host.sockets.get(sid) is socket:
                self.host.sockets.pop(sid, None)
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        return socket

    async def generation_websocket(self, request):
        # The pure-generation endpoint must fail before a websocket handshake offline.
        try:
            upstream = await self.session.ws_connect(self.url + "/ws", params=request.query, heartbeat=30)
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            return self.offline(exc)
        socket = web.WebSocketResponse(heartbeat=30)
        try:
            await socket.prepare(request)
        except BaseException:
            await upstream.close()
            raise
        self.generation_sockets.add(socket)
        async def transfer(source, target):
            async for message in source:
                if message.type == aiohttp.WSMsgType.TEXT:
                    await target.send_str(message.data)
                elif message.type == aiohttp.WSMsgType.BINARY:
                    await target.send_bytes(message.data)
            await target.close()
        tasks = [asyncio.create_task(transfer(socket, upstream)), asyncio.create_task(transfer(upstream, socket))]
        try:
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            await upstream.close()
            await socket.close()
            self.generation_sockets.discard(socket)
        return socket
