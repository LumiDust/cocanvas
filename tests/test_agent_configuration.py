"""Original Agent settings/status routes, exercised through the standalone host.

Provider registry and bridge transport are external adapters; no Agent turn or GPU
work is dispatched. These tests cover the same HTTP interface the original UI uses.
"""
import asyncio
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import warnings

from aiohttp.test_utils import TestClient, TestServer
from cocanvas import create_app


class AgentConfigurationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="agent-configuration-")
        self.root = Path(self.temp.name)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", category=UserWarning)
            self.app = create_app(data_dir=self.root / "data", comfy_url="http://127.0.0.1:65534")
        self.runtime = self.app["cocanvas.vendor"]
        self.settings = self.runtime.load("api.settings")
        self.registry = self.runtime.load("bot.providers")
        types = self.registry

        class Native:
            id = "dsh-workbench"
            label = "Native DSH fixture"
            supports_branch = False
            turns = 0

            def capabilities(self):
                return types.ProviderCaps(stateful=True, attachments=False, reference_context=True)

            async def probe(self):
                return types.ProviderStatus(available=True, version="bridge-v2", detail="Connected fixture")

            async def list_models(self):
                return ['["deepseek-account","native-default"]']

            def model_options(self):
                return [{"value": '["deepseek-account","native-default"]',
                         "label": "Native default", "group": "deepseek-account"}]

            async def send(self, *_args):
                self.turns += 1
                raise AssertionError("configuration must not dispatch a turn")

            async def stop(self, *_args):
                raise AssertionError("configuration must not start or stop an Agent")

        self.native = Native()
        self.registry_patch = patch.dict(self.registry._REGISTRY, {self.native.id: self.native}, clear=True)
        self.registry_patch.start()
        async def offline(url):
            return {"url": url, "reachable": False, "version": ""}
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", category=UserWarning)
            self.app["comfyart.backend_probe"] = offline
        self.client = TestClient(TestServer(self.app))
        await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close()
        self.registry_patch.stop()
        self.temp.cleanup()

    async def save(self, **settings):
        response = await self.client.put("/api/comfyart/settings", json=settings)
        self.assertEqual(response.status, 200, await response.text())
        return await response.json()

    async def status(self):
        response = await self.client.get("/api/comfyart/bot/status")
        self.assertEqual(response.status, 200, await response.text())
        return await response.json()

    async def test_disabled_agent_still_reports_connected_provider_and_native_models(self):
        await self.save(**{"enable-mcp": False, "enable-bot": False, "bot-provider": "dsh-workbench"})
        body = await self.status()
        self.assertEqual([row["id"] for row in body["providers"]], ["dsh-workbench"])
        native = body["providers"][0]
        self.assertTrue(native["available"])
        self.assertEqual(native["model_options"], [{
            "value": '["deepseek-account","native-default"]',
            "label": "Native default", "group": "deepseek-account"}])
        self.assertFalse(body["enabled"])
        self.assertFalse(body["mcp_enabled"])
        self.assertFalse(body["agent_enabled"])
        self.assertTrue(body["connection_ready"])
        self.assertFalse(body["agent_ready"])
        self.assertEqual(body["selected_provider"], "dsh-workbench")
        self.assertEqual(self.native.turns, 0)


    async def test_draft_probe_uses_unsaved_flags_without_persisting_or_starting_agent(self):
        saved = await self.save(**{"enable-mcp": False, "enable-bot": False,
                                    "bot-provider": "dsh-workbench"})
        saved_file = Path(self.settings._file())
        before = saved_file.read_bytes()
        response = await self.client.post("/api/comfyart/bot/probe", json={"settings": {
            "enable-mcp": True, "enable-bot": True,
            "bot-model-dsh-workbench": '["deepseek-account","native-default"]'}})
        self.assertEqual(response.status, 200, await response.text())
        probed = await response.json()
        self.assertTrue(probed["agent_ready"])
        self.assertTrue(probed["settings"]["enable-bot"])
        self.assertEqual(saved_file.read_bytes(), before)
        self.assertEqual(self.settings.all_settings(), saved)
        self.assertFalse((await self.status())["agent_ready"])
        self.assertEqual(self.native.turns, 0)

    async def test_pending_cli_only_checks_installation_not_the_old_chat_adapter(self):
        module = self.runtime.load("bot.agents")
        calls = []
        class OldCli(type(self.native)):
            id = "codex"
            label = "Codex"
            async def probe(self):
                calls.append("old-chat-probe")
                raise AssertionError("Do not probe the latent Codex chat adapter")
            async def list_models(self):
                calls.append("old-chat-models")
                raise AssertionError("Do not inspect the latent Codex chat adapter")
        class OldClaude(OldCli):
            id = "claude-code"
            label = "Claude Code"
        self.registry.register_provider(OldCli())
        self.registry.register_provider(OldClaude())
        detected = {"installed": True, "probe": "version_ok", "version": "codex 1.0", "detail": "Detected on PATH"}
        with patch.object(module, "_probe_cli", return_value=detected):
            body = await self.status()
        self.assertEqual(calls, [])
        for provider_id in ("codex", "claude-code"):
            with self.subTest(provider=provider_id):
                row = next(row for row in body["providers"] if row["id"] == provider_id)
                self.assertTrue(row["installed"])
                self.assertFalse(row["available"])
                self.assertFalse(row["chat_supported"])
                self.assertEqual(row["probe"], "pending_adapter")
        self.assertNotIn("codex-cli", [row["id"] for row in body["providers"]])
        self.assertNotIn("claude-cli", [row["id"] for row in body["providers"]])


    async def test_saved_activation_flags_are_explicit_and_readiness_requires_both(self):
        for mcp, agent, ready in [(False, False, False), (False, True, False),
                                  (True, False, False), (True, True, True)]:
            with self.subTest(mcp=mcp, agent=agent):
                saved = await self.save(**{"enable-mcp": mcp, "enable-bot": agent,
                                            "bot-provider": "dsh-workbench"})
                body = await self.status()
                self.assertEqual(body["settings"], saved)
                self.assertEqual(body["mcp_enabled"], mcp)
                self.assertEqual(body["agent_enabled"], agent)
                self.assertTrue(body["connection_ready"])
                self.assertEqual(body["agent_ready"], ready)
                self.assertEqual(body["enabled"], ready)

    async def test_unavailable_saved_selection_does_not_fall_back_to_another_provider(self):
        await self.save(**{"enable-mcp": True, "enable-bot": True, "bot-provider": "removed-provider"})
        body = await self.status()
        self.assertEqual(body["selected_provider"], "removed-provider")
        self.assertFalse(body["connection_ready"])
        self.assertFalse(body["agent_ready"])
        self.assertTrue(any(row["code"] == "unknown_provider" for row in body["diagnostics"]))

    async def test_stale_selected_model_keeps_connection_but_blocks_agent_readiness(self):
        await self.save(**{"enable-mcp": True, "enable-bot": True, "bot-provider": "dsh-workbench",
                            "bot-model-dsh-workbench": '["removed-group","gone"]'})
        body = await self.status()
        self.assertTrue(body["connection_ready"])
        self.assertFalse(body["agent_ready"])
        self.assertEqual(body["settings"]["bot-model-dsh-workbench"], '["removed-group","gone"]')
        self.assertIn({"setting": "bot-model-dsh-workbench", "provider": "dsh-workbench", "code": "stale_model"},
                      [{key: row[key] for key in ("setting", "provider", "code")} for row in body["diagnostics"]])

    async def test_status_agents_and_workbench_use_the_same_catalog_even_when_disabled(self):
        await self.save(**{"enable-mcp": False, "enable-bot": False, "bot-provider": "dsh-workbench"})
        status = await self.status()
        responses = await asyncio.gather(self.client.get("/api/comfyart/bot/agents"),
                                         self.client.get("/api/comfyart/workbench/state?project=p"))
        for response in responses:
            self.assertEqual(response.status, 200, await response.text())
            body = await response.json()
            self.assertEqual(body["providers"], status["providers"])
            self.assertEqual(body["agents"], status["providers"])
            for key in ("settings", "selected_provider", "agent_enabled", "mcp_enabled",
                        "connection_ready", "agent_ready", "default_agent", "diagnostics"):
                self.assertEqual(body[key], status[key], key)
        self.assertEqual(self.native.turns, 0)


    async def test_custom_descriptor_draft_reads_native_registry_without_mutating_saved_provider(self):
        provider_type = self.runtime.load("bot.workbench_dsh").WorkbenchDshProvider
        calls = []
        class Connection:
            async def send(self, request):
                self.request = request
                calls.append(request["op"])
            async def receive(self):
                base = {"v": 1, "id": self.request["id"], "event": self.request["op"]}
                if self.request["op"] == "hello":
                    return {**base, "version": 1, "capabilities": {"nativeAgent": True, "workspaces": True}}
                if self.request["op"] == "models":
                    return {**base, "groups": [{"id": "fixture-native", "models": [
                        {"id": "native-only", "name": "Model from native registry"}]}]}
                raise AssertionError("Configuration may only read hello/models")
            async def close(self):
                pass
        async def connect(descriptor):
            self.assertEqual(descriptor["workspace"], str(self.root))
            return Connection()
        native = provider_type(descriptor_path=lambda: self.settings.get_setting("bot-dsh-bridge-descriptor"),
                               connector=connect)
        self.registry.register_provider(native)
        await self.save(**{"enable-mcp": False, "enable-bot": False, "bot-provider": "dsh-workbench",
                            "bot-dsh-bridge-descriptor": str(self.root / "missing-saved.json")})
        before = Path(self.settings._file()).read_bytes()
        descriptor_path = self.root / "custom-descriptor.json"
        descriptor_path.write_text(json.dumps({"version": 1, "pid": 1, "preset": "fixture",
                                              "workspace": str(self.root), "pipe": "fixture-pipe"}), encoding="utf8")
        response = await self.client.post("/api/comfyart/bot/probe", json={"settings": {
            "bot-dsh-bridge-descriptor": str(descriptor_path), "enable-mcp": True, "enable-bot": True}})
        self.assertEqual(response.status, 200, await response.text())
        body = await response.json()
        self.assertTrue(body["connection_ready"])
        self.assertTrue(body["agent_ready"])
        self.assertEqual(body["providers"][0]["model_options"], [{
            "value": '["fixture-native","native-only"]', "label": "Model from native registry", "group": "fixture-native"}])
        self.assertEqual(calls, ["hello", "models"])
        self.assertEqual(native.model_options(), [])
        self.assertEqual(Path(self.settings._file()).read_bytes(), before)
        self.assertFalse((await self.status())["connection_ready"])

    async def test_concurrent_drafts_and_saved_status_keep_settings_and_catalogs_isolated(self):
        settings = self.settings
        types = self.registry
        class ContextNative(type(self.native)):
            catalog = []
            async def probe(self):
                value = settings.get_setting("bot-dsh-bridge-descriptor")
                await asyncio.sleep(0)
                return types.ProviderStatus(available=True, version=value)
            async def list_models(self):
                value = settings.get_setting("bot-dsh-bridge-descriptor")
                await asyncio.sleep(0)
                self.catalog = [{"value": value, "label": value, "group": "native"}]
                return [value]
            def model_options(self):
                return list(self.catalog)
        native = ContextNative()
        self.registry.register_provider(native)
        await self.save(**{"bot-provider": "dsh-workbench", "bot-dsh-bridge-descriptor": "saved"})
        async def draft(value):
            response = await self.client.post("/api/comfyart/bot/probe", json={"settings": {
                "bot-dsh-bridge-descriptor": value}})
            self.assertEqual(response.status, 200, await response.text())
            return await response.json()
        bodies = await asyncio.gather(draft("draft-a"), draft("draft-b"), self.status())
        for body, expected in zip(bodies, ["draft-a", "draft-b", "saved"]):
            self.assertEqual(body["settings"]["bot-dsh-bridge-descriptor"], expected)
            self.assertEqual(body["providers"][0]["version"], expected)
            self.assertEqual(body["providers"][0]["models"], [expected])
        self.assertEqual(native.model_options(), [])
        self.assertEqual(settings.get_setting("bot-dsh-bridge-descriptor"), "saved")

    async def test_invalid_drafts_fail_before_probing_and_leave_settings_unchanged(self):
        saved = await self.save(**{"enable-mcp": False, "enable-bot": False})
        for draft in (["not-an-object"], {"unknown-setting": True}, {"enable-bot": "yes"},
                      {"bot-dsh-bridge-descriptor": 23}, {"ocr-engine": "missing"}):
            with self.subTest(draft=draft):
                response = await self.client.post("/api/comfyart/bot/probe", json={"settings": draft})
                self.assertEqual(response.status, 400, await response.text())
                self.assertIn("error", await response.json())
        self.assertEqual(self.settings.all_settings(), saved)
        self.assertEqual(self.native.turns, 0)


    async def test_empty_provider_stays_on_dsh_when_other_registered_runtime_is_ready(self):
        types = self.registry
        class OfflineDsh(type(self.native)):
            async def probe(self):
                return types.ProviderStatus(available=False, detail="Bridge disconnected")
        class OtherRuntime(type(self.native)):
            id = "hermes"
            label = "Other installed runtime"
        self.registry.register_provider(OfflineDsh())
        self.registry.register_provider(OtherRuntime())
        await self.save(**{"enable-mcp": True, "enable-bot": True, "bot-provider": ""})
        body = await self.status()
        self.assertEqual(body["selected_provider"], "dsh-workbench")
        self.assertEqual(body["default_agent"], "")
        self.assertFalse(body["connection_ready"])
        self.assertFalse(body["agent_ready"])
        self.assertEqual(body["settings"]["bot-provider"], "")
        self.assertTrue(any(row["code"] == "provider_unavailable" and row["provider"] == "dsh-workbench"
                            for row in body["diagnostics"]))

    async def test_local_llm_is_never_implicit_and_only_becomes_ready_when_explicitly_selected(self):
        class Local(type(self.native)):
            id = "local-llm"
            label = "Local fixture"
        self.registry._REGISTRY.clear()
        self.registry.register_provider(Local())
        await self.save(**{"enable-mcp": True, "enable-bot": True, "bot-provider": "",
                            "bot-local-llm-url": "http://fixture.invalid/v1"})
        implicit = await self.status()
        self.assertEqual(implicit["selected_provider"], "dsh-workbench")
        self.assertFalse(implicit["connection_ready"])
        self.assertFalse(implicit["agent_ready"])
        await self.save(**{"bot-provider": "local-llm"})
        explicit = await self.status()
        self.assertEqual(explicit["selected_provider"], "local-llm")
        self.assertTrue(explicit["connection_ready"])
        self.assertTrue(explicit["agent_ready"])


    async def test_draft_descriptor_retains_original_local_only_setting_constraint(self):
        from aiohttp import web
        saved = await self.save(**{"bot-dsh-bridge-descriptor": "saved-descriptor"})
        with patch.object(web.BaseRequest, "remote", "198.51.100.25"):
            response = await self.client.post("/api/comfyart/bot/probe", json={"settings": {
                "bot-dsh-bridge-descriptor": "remote-draft"}})
        self.assertEqual(response.status, 403, await response.text())
        self.assertEqual(self.settings.all_settings(), saved)


    async def test_missing_native_default_catalog_keeps_connection_but_not_agent_ready(self):
        class EmptyCatalog(type(self.native)):
            async def list_models(self):
                return []
            def model_options(self):
                return []
        self.registry.register_provider(EmptyCatalog())
        await self.save(**{"enable-mcp": True, "enable-bot": True, "bot-provider": ""})
        body = await self.status()
        self.assertEqual(body["selected_provider"], "dsh-workbench")
        self.assertTrue(body["connection_ready"])
        self.assertFalse(body["agent_ready"])
        self.assertTrue(any(row["code"] == "model_catalog_empty" and
                            row["setting"] == "bot-model-dsh-workbench" for row in body["diagnostics"]))


if __name__ == "__main__":
    unittest.main()
