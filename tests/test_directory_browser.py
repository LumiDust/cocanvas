"""Local directory-picker HTTP contract; temporary folders only, no model/GPU calls."""
from __future__ import annotations

from contextlib import nullcontext
from itertools import repeat
from pathlib import Path
from types import SimpleNamespace
import tempfile
import threading
import os
import unittest
import warnings
from unittest.mock import patch

from aiohttp import web

from aiohttp.test_utils import TestClient, TestServer
from cocanvas import create_app


class DirectoryBrowserTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="directory-browser-")
        self.root = Path(self.temp.name).resolve()
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", category=UserWarning)
            self.app = create_app(data_dir=self.root / "data", comfy_url="http://127.0.0.1:65534")
        self.runtime = self.app["cocanvas.vendor"]
        self.client = TestClient(TestServer(self.app))
        await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close()
        self.temp.cleanup()

    async def browse(self, path=None, *, prefix="/api", **query):
        params = {"project": "canvas", **query}
        if path is not None:
            params["path"] = str(path)
        response = await self.client.get(prefix + "/comfyart/workbench/directories", params=params)
        self.assertEqual(response.status, 200, await response.text())
        return await response.json()

    async def test_lists_only_immediate_directories_with_unicode_absolute_paths(self):
        folder = self.root / "项目 with spaces"
        folder.mkdir()
        (folder / "Zulu").mkdir()
        (folder / "alpha").mkdir()
        (folder / "中文目录").mkdir()
        (folder / "alpha" / "not-recursed").mkdir()
        (folder / "private.txt").write_text("not returned", encoding="utf-8")
        result = await self.browse(folder)
        self.assertEqual(result["path"], str(folder))
        self.assertEqual(result["parent"], str(self.root))
        self.assertEqual(result["directories"], [
            {"name": "alpha", "path": str(folder / "alpha")},
            {"name": "Zulu", "path": str(folder / "Zulu")},
            {"name": "中文目录", "path": str(folder / "中文目录")},
        ])
        self.assertEqual(set(result), {"path", "parent", "roots", "directories", "next_offset", "has_more"})
        self.assertIsNone(result["next_offset"])
        self.assertFalse(result["has_more"])
        self.assertIn({"name": folder.anchor, "path": folder.anchor}, result["roots"])
        self.assertEqual(await self.browse(folder, prefix=""), result)

    async def test_directory_pages_are_sorted_and_have_explicit_continuation(self):
        folder = self.root / "pages"
        folder.mkdir()
        for name in ("echo", "Bravo", "delta", "alpha", "charlie"):
            (folder / name).mkdir()
        first = await self.browse(folder, limit="2")
        self.assertEqual([row["name"] for row in first["directories"]], ["alpha", "Bravo"])
        self.assertTrue(first["has_more"])
        self.assertEqual(first["next_offset"], 2)
        second = await self.browse(folder, offset="2", limit="2")
        self.assertEqual([row["name"] for row in second["directories"]], ["charlie", "delta"])
        self.assertEqual(second["next_offset"], 4)
        last = await self.browse(folder, offset="4", limit="2")
        self.assertEqual([row["name"] for row in last["directories"]], ["echo"])
        self.assertFalse(last["has_more"])
        self.assertIsNone(last["next_offset"])
        beyond = await self.browse(folder, offset="99", limit="2")
        self.assertEqual(beyond["directories"], [])
        self.assertFalse(beyond["has_more"])

    async def test_directory_browsing_is_local_only_even_with_a_forwarded_loopback_header(self):
        with patch.object(web.BaseRequest, "remote", "198.51.100.25"):
            response = await self.client.get("/api/comfyart/workbench/directories",
                params={"project": "canvas", "path": str(self.root)},
                headers={"X-Forwarded-For": "127.0.0.1"})
        self.assertEqual(response.status, 403, await response.text())
        self.assertEqual((await response.json())["error"], "目录浏览只能在这台运行共绘的电脑上进行")

    async def test_default_uses_existing_user_workspace_or_host_cwd_without_reading_home(self):
        launch = self.root / "launch-repo"
        launch.mkdir()
        chosen = self.root / "chosen workspace"
        chosen.mkdir()
        response = await self.client.post("/api/comfyart/workbench/workspace", json={
            "project": "canvas", "name": "Chosen", "path": str(chosen)})
        self.assertEqual(response.status, 200, await response.text())
        before = {str(p.relative_to(self.root)): p.read_bytes()
                  for p in self.root.rglob("*") if p.is_file()}
        with patch.object(Path, "home", side_effect=AssertionError("home must not be read")), \
             patch.object(os, "getcwd", return_value=str(launch)):
            result = await self.browse()
            self.assertEqual(result["path"], str(chosen))
            other = await self.client.get("/api/comfyart/workbench/directories",
                params={"project": "canvas"}, headers={"Comfy-User": "another-user"})
            self.assertEqual(other.status, 200, await other.text())
            self.assertEqual((await other.json())["path"], str(launch))
            chosen.rmdir()
            deleted = await self.browse()
            self.assertEqual(deleted["path"], str(launch))
        after = {str(p.relative_to(self.root)): p.read_bytes()
                 for p in self.root.rglob("*") if p.is_file()}
        self.assertEqual(after, before)

    async def test_invalid_paths_and_page_queries_are_json_400_without_writes(self):
        existing_file = self.root / "not-a-directory.txt"
        existing_file.write_text("private content", encoding="utf-8")
        queries = [
            {"project": "canvas", "path": value}
            for value in (".", "relative", "~/folder", "", "bad\x00path",
                          "null", "{}", str(existing_file))
        ]
        queries += [
            {"path": str(self.root)},
            {"project": "  ", "path": str(self.root)},
            {"project": "bad\x00project", "path": str(self.root)},
            {"project": "canvas", "path[]": str(self.root)},
            {"project": "canvas", "path": str(self.root), "offset": "-1"},
            {"project": "canvas", "path": str(self.root), "offset": "1.5"},
            {"project": "canvas", "path": str(self.root), "offset": "true"},
            {"project": "canvas", "path": str(self.root), "limit": "0"},
            {"project": "canvas", "path": str(self.root), "limit": "501"},
            {"project": "canvas", "path": str(self.root), "limit": "[]"},
            [("project", "canvas"), ("path", str(self.root)), ("path", str(self.root))],
            [("project", "canvas"), ("project", "other"), ("path", str(self.root))],
            [("project", "canvas"), ("path", str(self.root)), ("offset", "0"), ("offset", "1")],
        ]
        before = {str(p.relative_to(self.root)) for p in self.root.rglob("*")}
        with patch.object(os, "getcwd", return_value=str(self.root)):
            for params in queries:
                with self.subTest(params=params):
                    response = await self.client.get("/api/comfyart/workbench/directories", params=params)
                    self.assertEqual(response.status, 400, await response.text())
                    self.assertIsInstance((await response.json())["error"], str)
        self.assertEqual({str(p.relative_to(self.root)) for p in self.root.rglob("*")}, before)
        self.assertEqual(existing_file.read_text(encoding="utf-8"), "private content")

    async def test_missing_absolute_path_browses_nearest_parent_without_creating_it(self):
        parent = self.root / "existing"
        parent.mkdir()
        missing = parent / "new workspace" / "nested"
        before = {str(p.relative_to(self.root)) for p in self.root.rglob("*")}
        result = await self.browse(missing)
        self.assertEqual(result["path"], str(parent))
        self.assertEqual(result["directories"], [])
        self.assertEqual(result["notice"], "目录尚不存在，已显示最近的上级目录。")
        self.assertFalse(missing.exists())
        self.assertEqual({str(p.relative_to(self.root)) for p in self.root.rglob("*")}, before)

    async def test_oversized_scan_is_an_error_instead_of_a_false_complete_listing(self):
        entry = SimpleNamespace(name="ignored-file", is_dir=lambda: False)
        with patch.object(os, "scandir", return_value=nullcontext(repeat(entry, 20_001))):
            response = await self.client.get("/api/comfyart/workbench/directories",
                params={"project": "canvas", "path": str(self.root)})
        self.assertEqual(response.status, 400, await response.text())
        body = await response.json()
        self.assertIn("too many entries", body["error"])
        self.assertNotIn("has_more", body)

    async def test_permission_and_os_errors_are_actionable_without_exception_details(self):
        for failure, expected in ((PermissionError("sensitive diagnostic"), 403),
                                  (OSError("sensitive diagnostic"), 400)):
            with self.subTest(failure=type(failure).__name__), \
                 patch.object(os, "scandir", side_effect=failure):
                response = await self.client.get("/api/comfyart/workbench/directories",
                    params={"project": "canvas", "path": str(self.root)})
            self.assertEqual(response.status, expected, await response.text())
            text = await response.text()
            self.assertIn("choose", (await response.json())["error"])
            self.assertNotIn("sensitive diagnostic", text)

    async def test_drive_root_has_no_parent_without_enumerating_a_real_drive(self):
        with patch.object(os, "scandir", return_value=nullcontext(iter(()))):
            result = await self.browse(self.root.anchor)
        self.assertEqual(result["path"], self.root.anchor)
        self.assertIsNone(result["parent"])
        self.assertEqual(result["directories"], [])
        self.assertIn({"name": self.root.anchor, "path": self.root.anchor}, result["roots"])

    async def test_directory_enumeration_runs_off_the_http_event_loop(self):
        main_thread = threading.get_ident()
        seen = []
        real_scandir = os.scandir
        def observed_scandir(path):
            seen.append(threading.get_ident())
            return real_scandir(path)
        with patch.object(os, "scandir", side_effect=observed_scandir):
            await self.browse(self.root)
        self.assertTrue(seen)
        self.assertNotIn(main_thread, seen)

    async def test_identity_validation_happens_before_project_validation(self):
        response = await self.client.get("/api/comfyart/workbench/directories",
            params={"path": str(self.root)}, headers={"Comfy-User": "../bad-user"})
        self.assertEqual(response.status, 400, await response.text())
        self.assertEqual((await response.json())["error"], "invalid Comfy-User")

    async def test_browsing_and_navigating_never_creates_storage_or_changes_workspace(self):
        child = self.root / "choice"
        child.mkdir()
        state = self.runtime.load("bot.workspace_store")
        before_workspace = state.get_workspace("canvas", "default")
        before = {str(p.relative_to(self.root)): (p.is_dir(), p.stat().st_mtime_ns,
                  p.read_bytes() if p.is_file() else None) for p in self.root.rglob("*")}
        with patch.object(os, "mkdir", side_effect=AssertionError("browse must not mkdir")), \
             patch.object(os, "chdir", side_effect=AssertionError("browse must not change cwd")):
            listing = await self.browse(self.root)
            selected = next(row for row in listing["directories"] if row["name"] == "choice")
            chosen = await self.browse(selected["path"])
            self.assertEqual(chosen["path"], str(child))
        after = {str(p.relative_to(self.root)): (p.is_dir(), p.stat().st_mtime_ns,
                 p.read_bytes() if p.is_file() else None) for p in self.root.rglob("*")}
        self.assertEqual(after, before)
        self.assertEqual(state.get_workspace("canvas", "default"), before_workspace)


if __name__ == "__main__":
    unittest.main()
