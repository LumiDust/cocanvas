"""Native folder picker seams: HTTP, owned child, and injected Windows Shell."""
from __future__ import annotations

import asyncio
from pathlib import Path
import tempfile
import unittest
import warnings
from unittest.mock import AsyncMock, patch

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from cocanvas import create_app


class NativeDirectoryRouteTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="native-picker-")
        self.root = Path(self.temp.name).resolve()
        self.chooser = AsyncMock(return_value={"selected": False, "path": None})
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", category=UserWarning)
            self.app = create_app(data_dir=self.root / "data", comfy_url="http://127.0.0.1:65534")
            self.app["comfyart.native_directory_picker"] = self.chooser
        self.runtime = self.app["cocanvas.vendor"]
        picker = self.runtime.load("bot.native_directory_picker")
        supported = patch.object(picker, "platform_supported", return_value=True)
        supported.start()
        self.addCleanup(supported.stop)
        self.client = TestClient(TestServer(self.app))
        await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close()
        self.temp.cleanup()

    async def choose(self, body=None, *, prefix="/api", headers=None):
        return await self.client.post(prefix + "/comfyart/workbench/choose-directory",
            json=body if body is not None else {"project": "canvas", "path": str(self.root)},
            headers=headers)

    async def test_cancel_is_a_result_without_persisting_a_workspace(self):
        store = self.runtime.load("bot.workspace_store")
        before = store.get_workspace("canvas", "default")
        for prefix in ("/api", ""):
            response = await self.choose(prefix=prefix)
            self.assertEqual(response.status, 200, await response.text())
            self.assertEqual(await response.json(), {"selected": False, "path": None})
        self.assertEqual(store.get_workspace("canvas", "default"), before)
        self.assertEqual(self.chooser.await_count, 2)
        args, kwargs = self.chooser.await_args
        self.assertEqual(args, (str(self.root),))
        self.assertIsInstance(kwargs["request"], web.Request)

    async def test_invalid_body_path_and_fields_never_open_the_window(self):
        regular = self.root / "file.txt"
        regular.write_text("not a folder", encoding="utf-8")
        invalids = [[], {}, {"project": 4}, {"project": " "}, {"project": "bad\x00project"},
                    {"project": "canvas", "extra": True}]
        invalids += [{"project": "canvas", "path": value} for value in
                     (None, 7, ".", "relative", "~/folder", "bad\x00path", str(regular))]
        for body in invalids:
            with self.subTest(body=body):
                response = await self.choose(body)
                self.assertEqual(response.status, 400, await response.text())
                self.assertIsInstance((await response.json())["error"], str)
        self.chooser.assert_not_awaited()

    async def test_identity_loopback_and_origin_are_checked_before_any_ui(self):
        bad_user = await self.choose(headers={"Comfy-User": "../bad-user"})
        self.assertEqual(bad_user.status, 400, await bad_user.text())
        self.assertEqual((await bad_user.json())["error"], "invalid Comfy-User")
        for remote in ("198.51.100.7", None, "localhost"):
            with self.subTest(remote=remote), patch.object(web.BaseRequest, "remote", remote):
                response = await self.choose(headers={"X-Forwarded-For": "127.0.0.1"})
                self.assertEqual(response.status, 403, await response.text())
        origin = str(self.client.make_url("/")).rstrip("/")
        for supplied in ("https://foreign.example", "null", origin + "/evil", origin + "#x"):
            with self.subTest(origin=supplied):
                response = await self.choose(headers={"Origin": supplied})
                self.assertEqual(response.status, 403, await response.text())
        self.chooser.assert_not_awaited()
        same = await self.choose(headers={"Origin": origin})
        self.assertEqual(same.status, 200, await same.text())

    async def test_success_and_missing_initial_path_do_not_persist_or_create(self):
        chosen = self.root / "项目 with spaces"
        chosen.mkdir()
        self.chooser.return_value = {"selected": True, "path": str(chosen)}
        store = self.runtime.load("bot.workspace_store")
        before_workspace = store.get_workspace("canvas", "default")
        before = {str(p.relative_to(self.root)): p.read_bytes()
                  for p in self.root.rglob("*") if p.is_file()}
        missing = chosen / "new" / "nested"
        response = await self.choose({"project": "canvas", "path": str(missing)})
        self.assertEqual(response.status, 200, await response.text())
        self.assertEqual(await response.json(), {"selected": True, "path": str(chosen)})
        self.assertEqual(self.chooser.await_args.args, (str(chosen),))
        self.assertFalse(missing.exists())
        self.assertEqual(store.get_workspace("canvas", "default"), before_workspace)
        self.assertEqual({str(p.relative_to(self.root)): p.read_bytes()
                         for p in self.root.rglob("*") if p.is_file()}, before)

    async def test_default_uses_chosen_existing_workspace_else_host_cwd(self):
        chosen, launch = self.root / "chosen", self.root / "launch"
        chosen.mkdir()
        launch.mkdir()
        store = self.runtime.load("bot.workspace_store")
        store.choose_workspace("canvas", "default", "Chosen", str(chosen))
        with patch("os.getcwd", return_value=str(launch)):
            for path in ("", "   "):
                await self.choose({"project": "canvas", "path": path})
                self.assertEqual(self.chooser.await_args.args, (str(chosen),))
            await self.choose({"project": "canvas"}, headers={"Comfy-User": "other"})
            self.assertEqual(self.chooser.await_args.args, (str(launch),))
            chosen.rmdir()
            await self.choose({"project": "canvas", "path": ""})
            self.assertEqual(self.chooser.await_args.args, (str(launch),))

    async def test_second_window_is_409_and_error_releases_the_slot(self):
        started, release = asyncio.Event(), asyncio.Event()
        picker = self.runtime.load("bot.native_directory_picker")
        async def blocked(initial, *, request):
            started.set()
            await release.wait()
            raise picker.DirectoryPickerError("fixture failure", 502)
        self.chooser.side_effect = blocked
        first = asyncio.create_task(self.choose())
        try:
            await asyncio.wait_for(started.wait(), 5)
            second = await self.choose()
            self.assertEqual(second.status, 409, await second.text())
        finally:
            release.set()
        self.assertEqual((await first).status, 502)
        self.chooser.side_effect = None
        self.assertEqual((await self.choose()).status, 200)

    async def test_non_windows_is_501_with_manual_path_message(self):
        picker = self.runtime.load("bot.native_directory_picker")
        with patch.object(picker, "platform_supported", return_value=False):
            response = await self.choose()
        self.assertEqual(response.status, 501, await response.text())
        self.assertIn("绝对路径", (await response.json())["error"])
        self.chooser.assert_not_awaited()


class FakePickerChild:
    def __init__(self, raw=b'{"selected":false,"path":null}', *, block=False, code=0, wait_gate=None):
        self.raw, self.block, self.code, self.wait_gate = raw, block, code, wait_gate
        self.returncode = None
        self.started, self.killed = asyncio.Event(), asyncio.Event()
        self.reaped = False

    async def communicate(self):
        self.started.set()
        if self.block:
            await asyncio.Event().wait()
        self.returncode = self.code
        return self.raw, b""

    def kill(self):
        self.returncode = -9
        self.killed.set()

    async def wait(self):
        if self.wait_gate is not None:
            await self.wait_gate.wait()
        self.reaped = True
        return self.returncode


class NativeDirectoryProcessTests(unittest.IsolatedAsyncioTestCase):
    asyncSetUp = NativeDirectoryRouteTests.asyncSetUp
    asyncTearDown = NativeDirectoryRouteTests.asyncTearDown

    async def test_fixed_hidden_child_command_and_unicode_answer(self):
        import json
        import sys
        picker = self.runtime.load("bot.native_directory_picker")
        child = FakePickerChild(json.dumps({"selected": True, "path": str(self.root)},
                                           ensure_ascii=False).encode("utf-8"))
        spawn = AsyncMock(return_value=child)
        with patch.object(picker, "platform_supported", return_value=True), \
             patch.object(picker.asyncio, "create_subprocess_exec", spawn):
            answer = await picker.choose_directory(str(self.root))
        self.assertEqual(answer, {"selected": True, "path": str(self.root)})
        self.assertEqual(spawn.await_args.args,
            (sys.executable, "-X", "utf8", picker.helper_script_path(), str(self.root)))
        self.assertTrue(Path(picker.helper_script_path()).is_absolute())
        self.assertEqual(spawn.await_args.kwargs.get("creationflags", 0),
                         0x08000000 if sys.platform == "win32" else 0)
        self.assertNotIn("shell", spawn.await_args.kwargs)
        self.assertTrue(child.reaped)

    async def test_timeout_kills_and_reaps_owned_child_before_return(self):
        picker = self.runtime.load("bot.native_directory_picker")
        child = FakePickerChild(block=True)
        with patch.object(picker, "platform_supported", return_value=True), \
             patch.object(picker.asyncio, "create_subprocess_exec", AsyncMock(return_value=child)):
            with self.assertRaises(picker.DirectoryPickerTimeout) as raised:
                await picker.choose_directory(str(self.root), timeout=0.01)
        self.assertEqual(raised.exception.status, 504)
        self.assertTrue(child.killed.is_set())
        self.assertTrue(child.reaped)

    async def test_request_disconnect_kills_and_reaps_only_owned_child(self):
        from types import SimpleNamespace
        picker = self.runtime.load("bot.native_directory_picker")
        child = FakePickerChild(block=True)
        request = SimpleNamespace(transport=SimpleNamespace(is_closing=lambda: True))
        with patch.object(picker, "platform_supported", return_value=True), \
             patch.object(picker.asyncio, "create_subprocess_exec", AsyncMock(return_value=child)):
            with self.assertRaises(picker.DirectoryPickerCancelled):
                await picker.choose_directory(str(self.root), request=request)
        self.assertTrue(child.killed.is_set())
        self.assertTrue(child.reaped)

    async def test_task_cancellation_waits_for_owned_child_reap(self):
        picker = self.runtime.load("bot.native_directory_picker")
        gate = asyncio.Event()
        child = FakePickerChild(block=True, wait_gate=gate)
        with patch.object(picker, "platform_supported", return_value=True), \
             patch.object(picker.asyncio, "create_subprocess_exec", AsyncMock(return_value=child)):
            task = asyncio.create_task(picker.choose_directory(str(self.root)))
            await asyncio.wait_for(child.started.wait(), 2)
            task.cancel()
            await asyncio.wait_for(child.killed.wait(), 2)
            returned_before_reap = task.done()
            gate.set()
            with self.assertRaises(asyncio.CancelledError):
                await task
        self.assertFalse(returned_before_reap, "cancel must await owned-child cleanup")
        self.assertTrue(child.reaped)

    async def test_cancelling_during_child_start_still_reaps_that_owned_child(self):
        picker = self.runtime.load("bot.native_directory_picker")
        child, starting, release = FakePickerChild(block=True), asyncio.Event(), asyncio.Event()
        async def spawn(*args, **kwargs):
            starting.set()
            await release.wait()
            return child
        with patch.object(picker, "platform_supported", return_value=True), \
             patch.object(picker.asyncio, "create_subprocess_exec", spawn):
            task = asyncio.create_task(picker.choose_directory(str(self.root)))
            await asyncio.wait_for(starting.wait(), 2)
            task.cancel()
            await asyncio.sleep(0)
            release.set()
            with self.assertRaises(asyncio.CancelledError):
                await task
        self.assertTrue(child.killed.is_set())
        self.assertTrue(child.reaped)

    async def test_failed_exit_or_bad_stdout_never_becomes_a_selection(self):
        picker = self.runtime.load("bot.native_directory_picker")
        for raw, code in ((b'{"selected":false,"path":null}', 7), (b'bad json', 0),
                          (b'{"selected":true,"path":"relative"}', 0), (b'x' * 65537, 0)):
            child = FakePickerChild(raw, code=code)
            with self.subTest(code=code, prefix=raw[:30]), \
                 patch.object(picker, "platform_supported", return_value=True), \
                 patch.object(picker.asyncio, "create_subprocess_exec", AsyncMock(return_value=child)):
                with self.assertRaises(picker.DirectoryPickerError):
                    await picker.choose_directory(str(self.root))
                self.assertTrue(child.reaped)


class FakeWindowsShell:
    def __init__(self, path, *, cancel=False, fail_at=None):
        self.path, self.cancel, self.fail_at = path, cancel, fail_at
        self.events = []
        self.flags = None

    def event(self, name, *values):
        self.events.append((name, *values))
        if name == self.fail_at:
            raise OSError("fixture failure")

    def initialize(self): self.event("initialize")
    def uninitialize(self): self.event("uninitialize")
    def create_dialog(self):
        self.event("create_dialog")
        return "dialog"
    def options(self, dialog): return 0x100
    def set_options(self, dialog, value):
        self.event("set_options", dialog)
        self.flags = value
    def folder(self, path):
        self.event("folder", path)
        return "folder"
    def set_folder(self, dialog, folder): self.event("set_folder", dialog, folder)
    def set_title(self, dialog, title): self.event("set_title", title)
    def set_ok_label(self, dialog, label): self.event("set_ok_label", label)
    def foreground_window(self): return 1234
    def show(self, dialog, owner):
        self.event("show", dialog, owner)
        return 0x800704C7 if self.cancel else 0
    def result(self, dialog):
        self.event("result", dialog)
        return "selected"
    def filesystem_path(self, item):
        self.event("filesystem_path", item)
        return self.path
    def release(self, item): self.event("release", item)


class WindowsDirectoryDialogTests(unittest.IsolatedAsyncioTestCase):
    asyncSetUp = NativeDirectoryRouteTests.asyncSetUp
    asyncTearDown = NativeDirectoryRouteTests.asyncTearDown

    def test_shell_contract_success_options_owner_unicode_and_release(self):
        helper = self.runtime.load("bot.windows_directory_dialog")
        chosen = self.root / "原生目录 中文 with spaces"
        chosen.mkdir()
        shell = FakeWindowsShell(str(chosen))
        answer = helper.choose_directory(str(self.root), shell=shell)
        self.assertEqual(answer, {"selected": True, "path": str(chosen)})
        self.assertEqual(shell.flags & 0x02000868, 0x02000868)
        self.assertIn(("set_title", "选择工作区目录"), shell.events)
        self.assertIn(("set_ok_label", "选择此文件夹"), shell.events)
        self.assertIn(("show", "dialog", 1234), shell.events)
        self.assertEqual(shell.events[-4:], [("release", "selected"), ("release", "folder"),
                                           ("release", "dialog"), ("uninitialize",)])

    def test_shell_cancel_and_failure_release_every_acquired_interface(self):
        helper = self.runtime.load("bot.windows_directory_dialog")
        shell = FakeWindowsShell(str(self.root), cancel=True)
        self.assertEqual(helper.choose_directory(str(self.root), shell=shell),
                         {"selected": False, "path": None})
        self.assertNotIn(("result", "dialog"), shell.events)
        self.assertEqual(shell.events[-3:], [("release", "folder"), ("release", "dialog"),
                                           ("uninitialize",)])
        for failure, releases in (("initialize", []), ("create_dialog", []),
                                  ("set_folder", ["folder", "dialog"]),
                                  ("filesystem_path", ["selected", "folder", "dialog"])):
            with self.subTest(failure=failure):
                shell = FakeWindowsShell(str(self.root), fail_at=failure)
                with self.assertRaises(OSError):
                    helper.choose_directory(str(self.root), shell=shell)
                self.assertEqual([row[1] for row in shell.events if row[0] == "release"], releases)
                self.assertEqual(("uninitialize",) in shell.events, failure != "initialize")

    def test_helper_protocol_is_one_utf8_json_line_and_invalid_arguments_open_no_ui(self):
        import io
        import json
        helper = self.runtime.load("bot.windows_directory_dialog")
        fake = lambda path: {"selected": True, "path": str(self.root / "中文")}
        output = io.StringIO()
        with patch.object(helper.os, "name", "nt"):
            self.assertEqual(helper.main([str(self.root)], chooser=fake, output=output), 0)
        self.assertEqual(len(output.getvalue().splitlines()), 1)
        self.assertIn("中文", output.getvalue())
        self.assertEqual(json.loads(output.getvalue())["selected"], True)
        output = io.StringIO()
        self.assertEqual(helper.main([], chooser=lambda p: self.fail("must not open UI"), output=output), 2)
        self.assertIn("error", json.loads(output.getvalue()))

    def test_shell_display_buffer_is_freed_even_when_hresult_fails(self):
        import ctypes
        from types import SimpleNamespace
        from unittest.mock import Mock
        helper = self.runtime.load("bot.windows_directory_dialog")
        api = helper.WindowsShell.__new__(helper.WindowsShell)
        free = Mock()
        api.ole32 = SimpleNamespace(CoTaskMemFree=free)
        buffer = ctypes.create_unicode_buffer(str(self.root))
        address = ctypes.addressof(buffer)
        def display_call(pointer, index, restype, argtypes, kind, output):
            output._obj.value = address
            return 0x80004005
        with patch.object(helper, "_call", display_call):
            with self.assertRaises(OSError):
                api.filesystem_path("selected")
        self.assertEqual(free.call_args.args[0].value, address)

    def test_native_owner_is_only_the_current_comfyart_or_cocanvas_window(self):
        from types import SimpleNamespace
        helper = self.runtime.load("bot.windows_directory_dialog")
        api = helper.WindowsShell.__new__(helper.WindowsShell)
        for title, expected in (("CoCanvas — Project", 1234), ("共绘 · 项目", 1234),
                                ("ComfyArt — Chrome", 1234), ("cocanvas", 1234),
                                ("Unrelated editor", None), ("", None)):
            with self.subTest(title=title):
                def read_title(owner, buffer, limit):
                    buffer.value = title
                    return len(title)
                api.user32 = SimpleNamespace(GetForegroundWindow=lambda: 1234,
                    GetWindowTextLengthW=lambda owner: len(title), GetWindowTextW=read_title)
                self.assertEqual(api.foreground_window(), expected)
        api.user32 = SimpleNamespace(GetForegroundWindow=lambda: None)
        self.assertIsNone(api.foreground_window())


if __name__ == "__main__":
    unittest.main()
