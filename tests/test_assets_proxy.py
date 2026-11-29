"""Regression coverage for API-only assets routes and browser origin forwarding."""
import unittest
from types import SimpleNamespace

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from cocanvas.backend import Backend


class AssetProxyTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        async def upstream(request):
            origin = request.headers.get("Origin")
            site = request.headers.get("Sec-Fetch-Site", "")
            if origin and origin != str(self.upstream.make_url("/").origin()):
                raise web.HTTPForbidden()
            if site in ("cross-site", "same-site"):
                raise web.HTTPForbidden()
            return web.json_response({"path": request.path, "query": dict(request.query),
                                      "user": request.headers.get("Comfy-User")})

        upstream_app = web.Application()
        upstream_app.router.add_route("*", "/{tail:.*}", upstream)
        self.upstream = TestServer(upstream_app)
        await self.upstream.start_server()
        self.backend = Backend(str(self.upstream.make_url("/")), SimpleNamespace(queue_remaining=None, sockets={}), None)
        await self.backend.start()
        proxy_app = web.Application()
        proxy_app.router.add_route("*", "/{tail:.*}", self.backend.proxy)
        self.client = TestClient(TestServer(proxy_app))
        await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close()
        await self.backend.close()
        await self.upstream.close()

    async def test_assets_keep_api_prefix_and_query_for_same_origin_browser(self):
        headers = {"Origin": str(self.client.make_url("/").origin()), "Sec-Fetch-Site": "same-origin",
                   "Comfy-User": "default"}
        for path in ("/api/assets", "/api/assets/example", "/api/assets/example/content"):
            with self.subTest(path=path):
                response = await self.client.get(path + "?limit=3&name_contains=sample", headers=headers)
                self.assertEqual(response.status, 200, await response.text())
                payload = await response.json()
                self.assertEqual(payload["path"], path)
                self.assertEqual(payload["query"], {"limit": "3", "name_contains": "sample"})
                self.assertEqual(payload["user"], "default")

    async def test_legacy_queue_still_strips_api_prefix(self):
        response = await self.client.get("/api/queue")
        self.assertEqual(response.status, 200)
        self.assertEqual((await response.json())["path"], "/queue")

    async def test_foreign_origin_remains_visible_to_upstream(self):
        response = await self.client.get("/api/assets", headers={"Origin": "https://external.invalid"})
        self.assertEqual(response.status, 403)

    async def test_cross_site_fetch_without_origin_remains_visible(self):
        response = await self.client.get("/api/assets", headers={"Sec-Fetch-Site": "cross-site"})
        self.assertEqual(response.status, 403)
