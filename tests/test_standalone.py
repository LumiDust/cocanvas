"""Run using a clean Python environment containing only requirements.txt.

The upstream used by proxy tests is a real ephemeral aiohttp HTTP/WS fixture, not
an in-process success stub in the standalone application's implementation.
"""
from __future__ import annotations

import asyncio
import base64
import importlib.util
import json
import socket
import sys
import tempfile
import unittest
from pathlib import Path
from urllib.parse import quote

import aiohttp
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from cocanvas import create_app

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=")


def unused_url():
    with socket.socket() as server:
        server.bind(("127.0.0.1", 0))
        return f"http://127.0.0.1:{server.getsockname()[1]}"


class StandaloneTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.modules_before_app = set(sys.modules)
        self.temp = tempfile.TemporaryDirectory(prefix="cocanvas-test-")
        self.data = Path(self.temp.name) / "data"
        self.offline = unused_url()
        self.clients, self.upstreams = [], []
        self.client = await self.open_app()

    async def asyncTearDown(self):
        for client in reversed(self.clients):
            await client.close()
        for upstream in reversed(self.upstreams):
            await upstream.close()
        self.temp.cleanup()

    async def open_app(self, comfy_url=None):
        app = create_app(data_dir=self.data, comfy_url=comfy_url or self.offline, port=0)
        client = TestClient(TestServer(app))
        self.clients.append(client)
        await client.start_server()
        return client

    async def enable_mcp(self):
        response = await self.client.put("/api/comfyart/settings", json={"enable-mcp": True, "enable-bot": True})
        self.assertEqual(response.status, 200, await response.text())

    async def test_frontend_and_no_comfyui_imports(self):
        response = await self.client.get("/comfyart/")
        self.assertEqual(response.status, 200)
        self.assertIn("<html", (await response.text()).lower())
        health = await (await self.client.get("/health")).json()
        self.assertTrue(health["frontend_built"])
        self.assertFalse(health["agents_auto_start"])
        forbidden = [name for name in set(sys.modules) - self.modules_before_app if name == "server" or name == "folder_paths" or name.split(".")[0] in ("torch", "comfy")]
        self.assertEqual(forbidden, [])

    async def test_userdata_is_local_persistent_and_user_scoped(self):
        key = quote("comfyart/offline/canvas.json", safe="")
        payload = '{"canvas":"离线保存","shape":{"x":12,"y":34}}'
        response = await self.client.post("/api/userdata/" + key + "?overwrite=true", data=payload)
        self.assertEqual(response.status, 200, await response.text())
        response = await self.client.get("/api/comfyart/userdata/" + key)
        self.assertEqual(response.status, 200, await response.text())
        self.assertEqual(await response.text(), payload)
        other = await self.client.get("/api/comfyart/userdata/" + key, headers={"Comfy-User": "other"})
        self.assertEqual(other.status, 204)
        listing = await (await self.client.get("/api/userdata?dir=comfyart&recurse=true&full_info=false&split=false")).json()
        self.assertIn("offline/canvas.json", listing)
        self.assertEqual((await self.client.post("/api/userdata/" + key + "?overwrite=false", data="replacement")).status, 409)
        await self.client.close()
        self.client = await self.open_app()
        response = await self.client.get("/api/comfyart/userdata/" + key)
        self.assertEqual(await response.text(), payload)
        self.assertEqual((await self.client.delete("/api/userdata/" + key)).status, 200)
        self.assertEqual((await self.client.get("/api/comfyart/userdata/" + key)).status, 204)

    async def test_storage_rejects_path_escape_and_reserved_names(self):
        for name in ("../outside.txt", "a/../../outside.txt", "C:/outside.txt", "CON", "folder\\..\\outside.txt"):
            response = await self.client.post("/api/userdata/" + quote(name, safe=""), data="escape")
            self.assertIn(response.status, (400, 403), (name, response.status))
        response = await self.client.post("/api/userdata/state.json", data="x", headers={"Comfy-User": "../outside"})
        self.assertEqual(response.status, 400)
        self.assertFalse((Path(self.temp.name) / "outside.txt").exists())

    async def test_project_snapshot_versions_chat_and_restart(self):
        snapshot = {"document": {"name": "独立画布", "store": {"shape:test": {"typeName": "shape", "x": 12, "y": 34}}}, "session": {"camera": {"x": 0, "y": 0, "z": 1}}}
        response = await self.client.put("/api/comfyart/projects/offline", json={"snapshot": snapshot, "name": "离线项目", "covers": []})
        self.assertEqual(response.status, 200, await response.text())
        response = await self.client.get("/comfyart/projects/offline")
        self.assertEqual(await response.json(), snapshot)
        response = await self.client.post("/api/comfyart/projects/offline/versions", json={"snapshot": snapshot, "count": 1})
        self.assertEqual(response.status, 200, await response.text())
        stamp = (await response.json())["time"]
        workspace = Path(self.temp.name) / "chat-workspace"
        response = await self.client.post("/api/comfyart/workbench/workspace", json={"project": "offline", "name": "chat workspace", "path": str(workspace), "create": True})
        self.assertEqual(response.status, 200, await response.text())
        await self.enable_mcp()
        response = await self.client.post("/api/comfyart/bot/chats", json={"project": "offline", "provider": "local-llm", "title": "offline chat"})
        self.assertEqual(response.status, 200, await response.text())
        chat_id = (await response.json())["chat"]["id"]
        await self.client.close()
        self.client = await self.open_app()
        response = await self.client.get("/api/comfyart/projects/offline")
        self.assertEqual(await response.json(), snapshot)
        response = await self.client.get(f"/api/comfyart/projects/offline/versions/{stamp}")
        self.assertEqual(await response.json(), snapshot)
        response = await self.client.get("/api/comfyart/bot/chats/" + chat_id)
        self.assertEqual(response.status, 200, await response.text())
        self.assertEqual((await response.json())["chat"]["title"], "offline chat")

    async def test_backend_offline_never_submits_generation(self):
        response = await self.client.post("/api/prompt", json={"prompt": {"1": {"class_type": "KSampler", "inputs": {}}}})
        self.assertEqual(response.status, 503)
        body = await response.json()
        self.assertFalse(body["submitted"])
        self.assertEqual(body["error"]["type"], "comfyui_offline")
        self.assertTrue(body["manual_start_required"])
        self.assertEqual((await self.client.get("/api/ws")).status, 503)
        self.assertEqual((await self.client.get("/api/object_info")).status, 503)
        response = await self.client.get("/api/comfyart/workbench/no-such-route")
        self.assertEqual(response.status, 404)

    async def test_local_upload_and_view_survive_restart_offline(self):
        form = aiohttp.FormData()
        form.add_field("image", PNG, filename="canvas.png", content_type="image/png")
        form.add_field("subfolder", "comfyart")
        form.add_field("type", "input")
        response = await self.client.post("/api/upload/image", data=form)
        self.assertEqual(response.status, 200, await response.text())
        image = await response.json()
        self.assertEqual(image, {"name": "canvas.png", "subfolder": "comfyart", "type": "input"})
        url = "/api/view?filename=canvas.png&subfolder=comfyart&type=input"
        self.assertEqual(await (await self.client.get(url)).read(), PNG)
        await self.client.close()
        self.client = await self.open_app()
        self.assertEqual(await (await self.client.get(url)).read(), PNG)

    async def test_workbench_state_and_workspace_are_local(self):
        response = await self.client.get("/api/comfyart/workbench/state?project=offline")
        self.assertEqual(response.status, 200, await response.text())
        state = await response.json()
        self.assertFalse(state["backend"]["reachable"])
        self.assertEqual(state["backend"]["url"], self.offline)
        workspace = Path(self.temp.name) / "chosen-workspace"
        response = await self.client.post("/api/comfyart/workbench/workspace", json={"project": "offline", "name": "test workspace", "path": str(workspace), "create": False})
        self.assertEqual(response.status, 200, await response.text())
        self.assertFalse(workspace.exists())
        response = await self.client.post("/api/comfyart/workbench/workspace", json={"project": "offline", "name": "test workspace", "path": str(workspace), "create": True})
        self.assertEqual(response.status, 200, await response.text())
        self.assertTrue(workspace.is_dir())
        await self.client.close()
        self.client = await self.open_app()
        response = await self.client.get("/api/comfyart/workbench/state?project=offline")
        self.assertEqual((await response.json())["workspace"]["path"], str(workspace))

    async def test_offline_websocket_keeps_real_mcp_command_channel(self):
        await self.enable_mcp()
        socket = await self.client.ws_connect("/ws?clientId=offline-page")
        try:
            response = await self.client.post("/api/comfyart/mcp_page", json={"client_id": "offline-page", "project": "offline"})
            self.assertEqual(response.status, 200)
            rpc = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "get_canvas", "arguments": {}}}
            pending = asyncio.create_task(self.client.post("/api/comfyart/mcp?project=offline", json=rpc))
            while True:
                message = await socket.receive_json(timeout=5)
                if message.get("type") == "comfyart-mcp-command":
                    break
            command = message["data"]
            self.assertEqual(command["action"], "get_canvas")
            response = await self.client.post("/api/comfyart/mcp_command_result", json={"command_id": command["id"], "ok": True, "result": {"shapes": [{"id": "shape:real-reply"}]}})
            self.assertEqual(response.status, 200)
            response = await pending
            self.assertEqual(response.status, 200, await response.text())
            self.assertIn("shape:real-reply", await response.text())
        finally:
            await socket.close()

    async def test_missing_optional_media_reports_feature_failure(self):
        if importlib.util.find_spec("PIL") is not None:
            self.skipTest("Pillow is present; the missing-dependency case belongs to the clean environment")
        form = aiohttp.FormData()
        form.add_field("image", PNG, filename="optional.png", content_type="image/png")
        self.assertEqual((await self.client.post("/api/upload/image", data=form)).status, 200)
        response = await self.client.get("/comfyart/thumb", params={"url": "/api/view?filename=optional.png&type=input"})
        self.assertEqual(response.status, 503, await response.text())
        self.assertEqual((await response.json())["error"]["type"], "optional_dependency_missing")

    async def test_userdata_unsupported_method_does_not_overwrite(self):
        response = await self.client.patch("/api/userdata/untouched.json", data="not a supported operation")
        self.assertEqual(response.status, 405)
        self.assertEqual((await self.client.get("/api/userdata/untouched.json")).status, 204)

    async def start_upstream(self, stats_ok=True, disconnect_prompt=False, compress=False):
        seen = {"prompt": [], "upload": [], "websocket": [], "order": []}
        fixture = web.Application()
        async def stats(request):
            seen["order"].append("probe")
            response = web.json_response({"system": {"comfyui_version": "fixture-1"}} if stats_ok else {}, status=200 if stats_ok else 503)
            if compress:
                response.enable_compression(force=web.ContentCoding.gzip)
            return response
        async def prompt(request):
            seen["order"].append("prompt")
            seen["prompt"].append({"body": await request.json(), "user": request.headers.get("Comfy-User"), "query": request.query_string})
            if disconnect_prompt:
                request.transport.close()
                return web.Response()
            return web.json_response({"prompt_id": "fixture-job-1"}, headers={"X-Fixture": "actual-upstream"})
        async def upload(request):
            seen["order"].append("upload")
            reader = await request.multipart()
            out = {}
            while field := await reader.next():
                if field.filename:
                    out["name"] = field.filename
                    seen["upload"].append(await field.read())
                else:
                    out[field.name] = await field.text()
            return web.json_response(out)
        async def websocket(request):
            seen["websocket"].append(request.query.get("clientId"))
            socket = web.WebSocketResponse()
            await socket.prepare(request)
            await socket.send_json({"type": "progress", "data": {"value": 3, "max": 7}})
            await socket.send_bytes(b"preview-frame")
            async for message in socket:
                if message.type == aiohttp.WSMsgType.TEXT:
                    await socket.send_str(message.data)
            return socket
        async def view(request):
            response = web.Response(body=PNG, content_type="image/png")
            if compress:
                response.enable_compression(force=web.ContentCoding.gzip)
            return response
        fixture.add_routes([web.get("/system_stats", stats), web.post("/prompt", prompt), web.post("/upload/image", upload), web.get("/ws", websocket), web.get("/view", view)])
        server = TestServer(fixture)
        self.upstreams.append(server)
        await server.start_server()
        return str(server.make_url("/")), seen

    async def test_http_proxy_and_input_sync_before_task_submission(self):
        upstream, seen = await self.start_upstream()
        self.client = await self.open_app(upstream)
        form = aiohttp.FormData()
        form.add_field("image", PNG, filename="canvas.png", content_type="image/png")
        form.add_field("subfolder", "comfyart")
        response = await self.client.post("/api/upload/image", data=form)
        self.assertEqual(response.status, 200, await response.text())
        graph = {"1": {"class_type": "LoadImage", "inputs": {"image": "comfyart/canvas.png"}}}
        response = await self.client.post("/api/prompt?trace=yes", json={"prompt": graph, "client_id": "live-page"}, headers={"Comfy-User": "artist"})
        self.assertEqual(response.status, 200, await response.text())
        self.assertEqual(response.headers["X-Fixture"], "actual-upstream")
        self.assertEqual((await response.json())["prompt_id"], "fixture-job-1")
        self.assertEqual(seen["order"], ["probe", "upload", "prompt"])
        self.assertEqual(bytes(seen["upload"][0]), PNG)
        self.assertEqual(seen["prompt"][0]["body"]["prompt"], graph)
        self.assertEqual(seen["prompt"][0]["user"], "artist")
        self.assertEqual(seen["prompt"][0]["query"], "trace=yes")
        # Fetching a generated output caches its actual bytes for offline restoration.
        url = "/api/view?filename=generated.png&type=output"
        self.assertEqual(await (await self.client.get(url)).read(), PNG)
        await self.client.close()
        self.client = await self.open_app()
        self.assertEqual(await (await self.client.get(url)).read(), PNG)

    async def test_unhealthy_backend_does_not_receive_prompt(self):
        upstream, seen = await self.start_upstream(stats_ok=False)
        self.client = await self.open_app(upstream)
        response = await self.client.post("/api/prompt", json={"prompt": {}})
        self.assertEqual(response.status, 503)
        self.assertEqual(seen["prompt"], [])
        self.assertEqual(seen["order"], ["probe"])

    async def test_interrupted_submission_is_unknown_and_not_retried(self):
        upstream, seen = await self.start_upstream(disconnect_prompt=True)
        self.client = await self.open_app(upstream)
        response = await self.client.post("/api/prompt", json={"prompt": {}})
        self.assertEqual(response.status, 503)
        result = await response.json()
        self.assertEqual(result["error"]["type"], "submission_unknown")
        self.assertIsNone(result["submitted"])
        self.assertFalse(result["automatic_retry"])
        self.assertEqual(len(seen["prompt"]), 1)

    async def test_compressed_backend_facts_and_media_cache(self):
        upstream, _ = await self.start_upstream(compress=True)
        self.client = await self.open_app(upstream)
        response = await self.client.post("/api/prompt", json={"prompt": {}})
        self.assertEqual(response.status, 200, await response.text())
        url = "/api/view?filename=compressed.png&type=output"
        self.assertEqual(await (await self.client.get(url)).read(), PNG)
        await self.client.close()
        self.client = await self.open_app()
        self.assertEqual(await (await self.client.get(url)).read(), PNG)

    async def test_generation_websocket_relays_text_binary_and_client_id(self):
        upstream, seen = await self.start_upstream()
        self.client = await self.open_app(upstream)
        socket = await self.client.ws_connect("/api/ws?clientId=relay-page")
        try:
            progress = await socket.receive_json(timeout=5)
            self.assertEqual(progress["data"]["value"], 3)
            self.assertEqual(await socket.receive_bytes(timeout=5), b"preview-frame")
            await socket.send_str("round-trip")
            self.assertEqual(await socket.receive_str(timeout=5), "round-trip")
            self.assertEqual(seen["websocket"], ["relay-page"])
        finally:
            await socket.close()


if __name__ == "__main__":
    unittest.main()
