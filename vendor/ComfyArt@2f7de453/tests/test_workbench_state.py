"""Model-free workbench HTTP/store tests, runnable with plain unittest.

Only folder_paths and PromptServer are host adapters. The routes receive real
web.Request objects via aiohttp TestClient/TestServer; no GPU imports occur.
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import asyncio
import importlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch
import warnings

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

ROOT = Path(__file__).resolve().parents[1]


def load_subject():
    prefix = "_comfyart_workspace_subject"
    package = types.ModuleType(prefix)
    package.__path__ = [str(ROOT)]
    api = types.ModuleType(prefix + ".api")
    api.__path__ = [str(ROOT / "api")]
    bot = types.ModuleType(prefix + ".bot")
    bot.__path__ = [str(ROOT / "bot")]
    bot.get_provider = lambda _name: None
    folders = types.ModuleType("folder_paths")
    folders.get_user_directory = lambda: str(Path(tempfile.gettempdir()) / "unused-workbench-host")
    folders.get_system_user_directory = lambda name: str(Path(folders.get_user_directory()) / ("__" + name))

    class UserManager:
        def get_request_user_id(self, request):
            user = request.headers.get("comfy-user", "default")
            if user not in {"default", "alice", "bob"}:
                raise KeyError("Unknown user: " + user)
            return user

    class PromptServer:
        instance = types.SimpleNamespace(routes=web.RouteTableDef(), user_manager=UserManager())

    server = types.ModuleType("server")
    server.PromptServer = PromptServer
    subjects = {prefix: package, prefix + ".api": api, prefix + ".bot": bot}
    sys.modules.update(subjects)
    with patch.dict(sys.modules, {"folder_paths": folders, "server": server}):
        state = importlib.import_module(prefix + ".api.workbench_state")
        agents = importlib.import_module(prefix + ".bot.agents")
        settings = importlib.import_module(prefix + ".api.settings")
        registry = importlib.import_module(prefix + ".bot.providers")
    return state, agents, folders, settings, registry


state, agents, host_folders, host_settings, host_registry = load_subject()


class WorkbenchStateTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="workbench-state-http-")
        self.root = Path(self.temp.name)
        self.user_root = self.root / "host-user"
        self.host_patch = patch.object(host_folders, "get_user_directory", return_value=str(self.user_root))
        self.host_patch.start()
        app = web.Application()
        self.app = app
        self.install_offline_state()
        app.router.add_get("/comfyart/workbench/state", state.workbench_state)
        app.router.add_post("/comfyart/workbench/workspace", state.workbench_workspace)
        self.client = TestClient(TestServer(app))
        await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close()
        self.host_patch.stop()
        self.temp.cleanup()

    async def test_confirmed_create_creates_once_and_persists(self):
        target = self.root / "art-workspace"
        response, body = await self.choose(create=True)
        self.assertEqual(response.status, 200, body)
        self.assertTrue(target.is_dir())
        self.assertTrue(body["created"])
        self.assertTrue(body["saved"])
        self.assertTrue(body["chosen"])
        self.assertTrue(body["exists"])
        self.assertFalse(body["needs_confirmation"])

        response, body = await self.choose(create=True)
        self.assertEqual(response.status, 200, body)
        self.assertFalse(body["created"])
        self.assertTrue(body["saved"])

        state = await self.get_state()
        self.assertEqual(state.status, 200)
        workspace = (await state.json())["workspace"]
        self.assertEqual(workspace, {"name": "Studio", "path": str(target),
                                     "exists": True, "chosen": True})

    async def test_existing_directory_is_saved_without_touching_its_files(self):
        target = self.root / "existing-workspace"
        target.mkdir()
        sentinel = target / "keep.txt"
        sentinel.write_text("user data", encoding="utf-8")
        response, body = await self.choose(path=str(target))
        self.assertEqual(response.status, 200, body)
        self.assertFalse(body["created"])
        self.assertTrue(body["saved"])
        self.assertEqual(sentinel.read_text(encoding="utf-8"), "user data")
        self.assertEqual(list(target.iterdir()), [sentinel])

    async def test_get_state_never_creates_the_host_user_tree(self):
        response = await self.get_state()
        self.assertEqual(response.status, 200, await response.text())
        self.assertFalse(self.user_root.exists())

    def install_offline_state(self):
        async def probe_backend(url):
            return {"url": url, "reachable": False, "version": "", "detail": "offline fixture"}

        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            self.app[state.BACKEND_PROBE_KEY] = probe_backend
            self.app[state.COMFY_URL_KEY] = "http://127.0.0.1:9123"
        registry_patch = patch.dict(host_registry._REGISTRY, {}, clear=True)
        registry_patch.start()
        self.addCleanup(registry_patch.stop)

    async def get_state(self, project="project-a", user="default"):
        return await self.client.get("/comfyart/workbench/state",
                                     params={"project": project}, headers={"comfy-user": user})

    async def choose(self, user="default", **fields):
        body = {"project": "project-a", "name": "Studio", "path": str(self.root / "art-workspace")}
        body.update(fields)
        response = await self.client.post("/comfyart/workbench/workspace", json=body,
                                          headers={"comfy-user": user})
        return response, await response.json()

    async def test_malformed_json_and_non_object_bodies_are_rejected(self):
        url = "/comfyart/workbench/workspace"
        invalid = await self.client.post(url, data="{not json", headers={"Content-Type": "application/json"})
        self.assertEqual(invalid.status, 400)
        self.assertIn("invalid JSON", (await invalid.json())["error"])
        non_object = await self.client.post(url, json=["project-a", "Studio"])
        self.assertEqual(non_object.status, 400)
        self.assertIn("object", (await non_object.json())["error"])

    async def test_invalid_field_types_and_create_flags_are_rejected(self):
        target = self.root / "invalid-workspace"
        cases = [
            {"project": "project-a", "name": "Studio", "path": str(target), "create": "true"},
            {"project": "project-a", "name": "Studio", "path": str(target), "create": 1},
            {"project": "project-a", "name": "Studio", "path": str(target), "create": None},
            {"project": "project-a", "name": True, "path": str(target)},
            {"project": "project-a", "name": "Studio", "path": 42},
            {"project": 7, "name": "Studio", "path": str(target)},
            {"name": "Studio", "path": str(target)},
            {"project": "   ", "name": "Studio", "path": str(target)},
            {"project": "project-a", "name": "Studio"},
            {"project": "project-a", "name": "Studio", "path": "   "},
            {"project": "project-a", "name": "Studio", "path": str(target) + "\x00tail"},
        ]
        for body in cases:
            with self.subTest(body=body):
                response = await self.client.post("/comfyart/workbench/workspace", json=body)
                self.assertEqual(response.status, 400, await response.text())
                self.assertIn("error", await response.json())
                self.assertFalse(target.exists())

    async def test_name_is_required_and_home_shorthand_is_not_an_absolute_path(self):
        for invalid_name in ("", "   "):
            with self.subTest(name=invalid_name):
                response, body = await self.choose(name=invalid_name)
                self.assertEqual(response.status, 400, body)
        response = await self.client.post("/comfyart/workbench/workspace", json={
            "project": "p", "path": str(self.root / "nameless")})
        self.assertEqual(response.status, 400, await response.text())
        response, body = await self.choose(path="~")
        self.assertEqual(response.status, 400, body)
        self.assertFalse(self.user_root.exists())

    async def test_store_requires_a_real_boolean_not_a_truthy_create_flag(self):
        target = self.root / "strict-store"
        for flag in ("true", 1, 0, None, [], {}):
            with self.subTest(flag=flag):
                with self.assertRaises(state.workspace_store.WorkspaceError):
                    state.workspace_store.choose_workspace("p", "alice", "Studio", str(target), create=flag)
        self.assertFalse(target.exists())
        self.assertFalse(self.user_root.exists())

    async def test_relative_and_file_paths_are_rejected_without_side_effects(self):
        relative = "relative-workbench-" + self.root.name
        response, body = await self.choose(path=relative, create=True)
        self.assertEqual(response.status, 400, body)
        self.assertIn("absolute", body["error"])
        self.assertFalse((Path.cwd() / relative).exists())

        file_path = self.root / "not-a-directory.txt"
        file_path.write_text("keep me", encoding="utf-8")
        response, body = await self.choose(path=str(file_path), create=True)
        self.assertEqual(response.status, 400, body)
        self.assertIn("not a directory", body["error"])
        self.assertEqual(file_path.read_text(encoding="utf-8"), "keep me")

    async def test_legacy_state_is_migrated_only_for_the_matching_user(self):
        alice_dir = self.root / "legacy-alice"
        bob_dir = self.root / "legacy-bob"
        unowned_dir = self.root / "legacy-unowned"
        for folder in (alice_dir, bob_dir, unowned_dir):
            folder.mkdir()
        legacy = self.user_root / "comfyart" / "workbench.json"
        legacy.parent.mkdir(parents=True)
        document = {"workspaces": {
            "shared": {"path": str(alice_dir), "user": "alice"},
            "bob-project": {"path": str(bob_dir), "user": "bob"},
            "unowned": {"path": str(unowned_dir)},
            "relative": {"path": "relative/path", "user": "alice"},
        }}
        legacy.write_text(json.dumps(document), encoding="utf-8")

        alice = (await (await self.get_state(project="shared", user="alice")).json())["workspace"]
        self.assertEqual(alice, {"name": "legacy-alice", "path": str(alice_dir),
                                 "exists": True, "chosen": True})
        self.assertEqual((await (await self.get_state(project="bob-project", user="alice")).json())["workspace"],
                         {"name": "", "path": "", "exists": False, "chosen": False})
        bob = (await (await self.get_state(project="bob-project", user="bob")).json())["workspace"]
        self.assertEqual(bob["path"], str(bob_dir))
        self.assertNotIn(str(alice_dir), json.dumps(bob))
        for project in ("shared", "unowned", "relative"):
            workspace = (await (await self.get_state(project=project, user="bob")).json())["workspace"]
            self.assertFalse(workspace["chosen"])
        self.assertEqual(json.loads(legacy.read_text(encoding="utf-8")), document)
        self.assertFalse((self.user_root / "comfyart" / "workbench").exists())

    async def test_concurrent_saves_keep_every_user_project_choice(self):
        count = 12
        paths = [self.root / ("parallel-" + str(index)) for index in range(count)]

        def save(index):
            state.workspace_store.choose_workspace(
                "project-" + str(index), "alice", "W" + str(index), str(paths[index]), create=True)
            return index

        with ThreadPoolExecutor(max_workers=6) as pool:
            self.assertEqual(sorted(pool.map(save, range(count))), list(range(count)))

        documents = list((self.user_root / "comfyart" / "workbench").glob("*.json"))
        self.assertEqual(len(documents), 1)
        payload = json.loads(documents[0].read_text(encoding="utf-8"))
        self.assertEqual(set(payload["projects"]), {"project-" + str(index) for index in range(count)})
        for index, path in enumerate(paths):
            self.assertTrue(path.is_dir())
            chosen = state.workspace_store.get_workspace("project-" + str(index), "alice")
            self.assertEqual(chosen["path"], str(path))
            self.assertTrue(chosen["chosen"])

    async def test_separate_processes_keep_all_project_updates(self):
        def run_worker(index):
            return subprocess.run([sys.executable, str(Path(__file__).resolve()),
                                   "--store-worker", str(self.user_root), str(self.root), str(index)],
                                  capture_output=True, text=True, timeout=20)

        with ThreadPoolExecutor(max_workers=4) as pool:
            results = await asyncio.to_thread(lambda: list(pool.map(run_worker, range(4))))
        for result in results:
            self.assertEqual(result.returncode, 0, result.stderr)
        for worker in range(4):
            for row in range(6):
                project = "process-" + str(worker) + "-" + str(row)
                workspace = state.workspace_store.get_workspace(project, "alice")
                self.assertTrue(workspace["chosen"], project)
                self.assertTrue(workspace["exists"], project)
                self.assertEqual(workspace["name"], project)

    async def test_failed_atomic_replace_preserves_the_previous_choice(self):
        before = self.root / "before-replace"
        after = self.root / "after-replace"
        before.mkdir()
        after.mkdir()
        state.workspace_store.choose_workspace("p", "alice", "Before", str(before))
        with patch.object(state.workspace_store.os, "replace", side_effect=PermissionError("fixture failure")):
            with self.assertRaises(state.workspace_store.WorkspaceError):
                await asyncio.to_thread(state.workspace_store.choose_workspace,
                                        "p", "alice", "After", str(after))
        self.assertEqual(state.workspace_store.get_workspace("p", "alice"),
                         {"name": "Before", "path": str(before), "exists": True, "chosen": True})
        self.assertEqual(list((self.user_root / "comfyart" / "workbench").glob("*.tmp")), [])

    async def test_corrupt_state_is_ignored_on_read_and_preserved_on_write(self):
        first = self.root / "corrupt-first"
        response, body = await self.choose(user="alice", path=str(first), create=True)
        self.assertEqual(response.status, 200, body)
        state_dir = self.user_root / "comfyart" / "workbench"
        state_file = next(state_dir.glob("*.json"))
        state_file.write_text("{broken", encoding="utf-8")

        self.assertEqual(state.workspace_store.get_workspace("project-a", "alice"),
                         {"name": "", "path": "", "exists": False, "chosen": False})
        second = self.root / "corrupt-second"
        response, body = await self.choose(user="alice", path=str(second), create=True)
        self.assertEqual(response.status, 200, body)
        self.assertTrue(body["saved"])
        self.assertNotEqual(state_file.read_text(encoding="utf-8"), "{broken")
        preserved = list(state_dir.glob("*.corrupt-*"))
        self.assertEqual(len(preserved), 1)
        self.assertEqual(preserved[0].read_text(encoding="utf-8"), "{broken")
        chosen = state.workspace_store.get_workspace("project-a", "alice")
        self.assertEqual(chosen["path"], str(second))

    async def test_state_uses_the_host_backend_url_and_offline_probe(self):
        response = await self.get_state()
        self.assertEqual(response.status, 200, await response.text())
        body = await response.json()
        self.assertEqual(body["backend"], {"url": "http://127.0.0.1:9123", "reachable": False,
                                           "version": "", "detail": "offline fixture"})
        self.assertFalse(body["agent_ready"])
        self.assertEqual(body["default_agent"], "")
        self.assertEqual(set(body), {"user", "project", "agents", "agent_ready",
                                     "default_agent", "backend", "workspace", "providers", "settings",
                                     "enabled", "agent_enabled", "mcp_enabled", "connection_ready",
                                     "selected_provider", "diagnostics"})
        self.assertFalse(body["agent_enabled"])
        self.assertFalse(body["mcp_enabled"])
        self.assertEqual(body["agents"], body["providers"])
        self.assertEqual(body["workspace"], {"name": "", "path": "", "exists": False, "chosen": False})

    async def test_agent_ready_requires_an_available_chat_transport(self):
        registry = host_registry
        settings = host_settings

        class Native:
            id = "dsh-workbench"
            label = "Native fixture"
            supports_branch = False
            available = True
            def capabilities(self):
                return registry.ProviderCaps()
            async def probe(self):
                return registry.ProviderStatus(available=self.available)
            async def list_models(self):
                return ["native-model"]
            def model_options(self):
                return []
            async def send(self, *_args):
                raise AssertionError("state must not send a turn")
            async def stop(self, *_args):
                raise AssertionError("state must not stop an Agent")

        native = Native()
        registry.register_provider(native)
        body = await (await self.get_state()).json()
        self.assertFalse(body["agent_ready"])
        self.assertTrue(body["connection_ready"])
        values = settings.all_settings()
        values.update({"enable-mcp": True, "enable-bot": True, "bot-provider": "dsh-workbench"})
        settings.write_json(settings._file(), values)
        body = await (await self.get_state()).json()
        self.assertTrue(body["agent_ready"])
        self.assertEqual(body["selected_provider"], "dsh-workbench")
        self.assertEqual(body["default_agent"], "dsh-workbench")

        native.available = False
        body = await (await self.get_state()).json()
        self.assertFalse(body["agent_ready"])
        self.assertFalse(body["connection_ready"])
        self.assertEqual(body["selected_provider"], "dsh-workbench")
        self.assertEqual(body["default_agent"], "")

    async def test_state_document_from_another_user_is_not_trusted(self):
        alice_dir = self.root / "alice-owned"
        bob_dir = self.root / "bob-owned"
        await self.choose(user="alice", path=str(alice_dir), create=True)
        await self.choose(user="bob", path=str(bob_dir), create=True)
        documents = {}
        for document_path in (self.user_root / "comfyart" / "workbench").glob("*.json"):
            payload = json.loads(document_path.read_text(encoding="utf-8"))
            documents[payload["user"]] = document_path
        documents["bob"].write_text(documents["alice"].read_text(encoding="utf-8"), encoding="utf-8")

        self.assertEqual(state.workspace_store.get_workspace("project-a", "bob"),
                         {"name": "", "path": "", "exists": False, "chosen": False})
        self.assertEqual(state.workspace_store.get_workspace("project-a", "alice")["path"],
                         str(alice_dir))

    async def test_deleted_chosen_directory_reports_chosen_history(self):
        target = self.root / "deleted-workspace"
        target.mkdir()
        response, body = await self.choose(path=str(target))
        self.assertEqual(response.status, 200, body)
        target.rmdir()

        workspace = (await (await self.get_state()).json())["workspace"]
        self.assertEqual(workspace, {"name": "Studio", "path": str(target),
                                     "exists": False, "chosen": True})
        response, body = await self.choose(path=str(target))
        self.assertEqual(response.status, 200, body)
        self.assertTrue(body["needs_confirmation"])
        self.assertFalse(body["created"])
        self.assertFalse(body["saved"])
        self.assertFalse(target.exists())

    async def test_unknown_user_is_forbidden_before_any_workspace_read(self):
        response = await self.client.post("/comfyart/workbench/workspace",
                                          json={"project": "p", "name": "n", "path": str(self.root / "x")},
                                          headers={"comfy-user": "mallory"})
        self.assertEqual(response.status, 403)
        self.assertIn("Unknown user", (await response.json())["error"])
        self.assertFalse(self.user_root.exists())

    async def test_workspaces_are_isolated_by_user_and_project(self):
        alice_dir = self.root / "alice-art"
        bob_dir = self.root / "bob-art"
        response, body = await self.choose(user="alice", name="Alice Studio", path=str(alice_dir), create=True)
        self.assertEqual(response.status, 200, body)
        response, body = await self.choose(user="bob", name="Bob Studio", path=str(bob_dir), create=True)
        self.assertEqual(response.status, 200, body)

        alice = (await (await self.get_state(user="alice")).json())["workspace"]
        bob = (await (await self.get_state(user="bob")).json())["workspace"]
        self.assertEqual(alice, {"name": "Alice Studio", "path": str(alice_dir),
                                 "exists": True, "chosen": True})
        self.assertEqual(bob, {"name": "Bob Studio", "path": str(bob_dir),
                               "exists": True, "chosen": True})
        self.assertNotEqual(alice["path"], bob["path"])

        other_project = (await (await self.get_state(project="project-b", user="alice")).json())["workspace"]
        self.assertEqual(other_project, {"name": "", "path": "", "exists": False, "chosen": False})
        anonymous = (await (await self.get_state(project="", user="alice")).json())["workspace"]
        self.assertEqual(anonymous, {"name": "", "path": "", "exists": False, "chosen": False})

    async def test_missing_directory_requires_confirmation_without_persisting(self):
        response, body = await self.choose()
        self.assertEqual(response.status, 200, body)
        self.assertEqual(body["name"], "Studio")
        self.assertTrue(body["needs_confirmation"])
        self.assertFalse(body["created"])
        self.assertFalse(body["exists"])
        self.assertFalse((self.root / "art-workspace").exists())
        self.assertFalse(self.user_root.exists())


class _Runtime:
    def __init__(self, status=None, error=None):
        self.status = status
        self.error = error

    async def probe(self):
        if self.error is not None:
            raise self.error
        return self.status


class _ChatRuntime(_Runtime):
    async def send(self, *_args, **_kwargs):
        return None

    async def stop(self, *_args, **_kwargs):
        return None


class AgentCatalogTests(unittest.IsolatedAsyncioTestCase):
    async def test_detected_cli_is_installed_but_never_chat_ready(self):
        version = subprocess.CompletedProcess([], 0, stdout="codex 1.2.3\n", stderr="")
        with patch.object(agents.shutil, "which", return_value="fixture-cli"), \
                patch.object(agents.subprocess, "run", return_value=version):
            rows = await agents.list_agents(lambda _name: None)
        codex = next(row for row in rows if row["id"] == "codex-cli")
        self.assertTrue(codex["installed"])
        self.assertEqual(codex["probe"], "version_ok")
        self.assertFalse(codex["chat_supported"])
        self.assertFalse(codex["available"])
        dsh = next(row for row in rows if row["id"] == "dsh-workbench")
        self.assertFalse(dsh["installed"])
        self.assertEqual(dsh["probe"], "not_registered")
        self.assertFalse(dsh["available"])

    async def test_cli_version_failure_does_not_hide_installation_or_enable_chat(self):
        version = subprocess.CompletedProcess([], 9, stdout="", stderr="fixture failure")
        with patch.object(agents.shutil, "which", return_value="fixture-cli"), \
                patch.object(agents.subprocess, "run", return_value=version):
            rows = await agents.list_agents(lambda _name: None)
        codex = next(row for row in rows if row["id"] == "codex-cli")
        self.assertTrue(codex["installed"])
        self.assertEqual(codex["probe"], "version_failed")
        self.assertFalse(codex["chat_supported"])
        self.assertFalse(codex["available"])

    async def test_probe_backend_parses_version_and_reports_failures(self):
        class Response:
            status = 200

            async def json(self, content_type=None):
                return {"system": {"comfyui_version": "0.3.9"}}

            async def __aenter__(self):
                return self

            async def __aexit__(self, *_args):
                return False

        class Session:
            def __init__(self):
                self.requested = ""
                self.timeout = None

            def get(self, url, timeout=None):
                self.requested = url
                self.timeout = timeout
                return Response()

            async def __aenter__(self):
                return self

            async def __aexit__(self, *_args):
                return False

        session = Session()
        result = await state.probe_backend("http://127.0.0.1:8188/", session_factory=lambda: session)
        self.assertEqual(result, {"url": "http://127.0.0.1:8188/", "reachable": True,
                                  "version": "0.3.9"})
        self.assertEqual(session.requested, "http://127.0.0.1:8188/system_stats")

        class RefusingSession:
            async def __aenter__(self):
                raise OSError("connection refused")

            async def __aexit__(self, *_args):
                return False

        offline = await state.probe_backend("http://127.0.0.1:8188",
                                            session_factory=lambda: RefusingSession())
        self.assertFalse(offline["reachable"])
        self.assertIn("connection refused", offline["detail"])

    async def test_ready_bridge_is_chat_ready_while_ready_probe_without_chat_is_not(self):
        ready = types.SimpleNamespace(available=True, version="bridge-v1", detail="connected")
        with patch.object(agents.shutil, "which", return_value=None):
            rows = await agents.list_agents(lambda _name: _ChatRuntime(ready))
        dsh = next(row for row in rows if row["id"] == "dsh-workbench")
        self.assertTrue(dsh["installed"])
        self.assertTrue(dsh["chat_supported"])
        self.assertTrue(dsh["available"])
        self.assertEqual(dsh["probe"], "ready")
        self.assertEqual(dsh["version"], "bridge-v1")

        with patch.object(agents.shutil, "which", return_value=None):
            rows = await agents.list_agents(lambda _name: _Runtime(ready))
        dsh = next(row for row in rows if row["id"] == "dsh-workbench")
        self.assertFalse(dsh["chat_supported"])
        self.assertFalse(dsh["available"])

    async def test_unavailable_or_failing_probe_stays_offline(self):
        offline = types.SimpleNamespace(available=False, version="", detail="bridge is not mounted")
        with patch.object(agents.shutil, "which", return_value=None):
            rows = await agents.list_agents(lambda _name: _ChatRuntime(offline))
            self.assertFalse(next(row for row in rows if row["id"] == "dsh-workbench")["available"])
            rows = await agents.list_agents(lambda _name: _ChatRuntime(error=OSError("pipe closed")))
        dsh = next(row for row in rows if row["id"] == "dsh-workbench")
        self.assertEqual(dsh["probe"], "error")
        self.assertFalse(dsh["available"])
        self.assertIn("pipe closed", dsh["detail"])


if __name__ == "__main__":
    if len(sys.argv) == 5 and sys.argv[1] == "--store-worker":
        user_root, workspace_root, worker = Path(sys.argv[2]), Path(sys.argv[3]), sys.argv[4]
        host_folders.get_user_directory = lambda: str(user_root)
        for row in range(6):
            project = "process-" + worker + "-" + str(row)
            state.workspace_store.choose_workspace(project, "alice", project,
                                                   str(workspace_root / project), create=True)
    else:
        unittest.main(verbosity=2)
