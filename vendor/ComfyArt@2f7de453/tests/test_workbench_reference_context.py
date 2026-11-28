"""Actual bot HTTP route -> WorkbenchDshProvider.send -> injected native pipe.
Uses existing ComfyUI import stubs, aiohttp and unittest; never loads GPU models.
"""
import ast
import asyncio
import json
from pathlib import Path
import sys
import tempfile
import types
import unittest

ROOT = Path(__file__).resolve().parents[1]
package = types.ModuleType('ComfyArt')
package.__path__ = [str(ROOT)]
sys.modules['ComfyArt'] = package
# This bot route fixture does not exercise document OCR/PDF. Keep missing optional
# ComfyUI packages absent from starting models: only import-time symbols are filled.
def _optional(name, **attrs):
    if name not in sys.modules:
        from importlib.util import find_spec
        if find_spec(name) is None:
            module = types.ModuleType(name)
            for key, value in attrs.items():
                setattr(module, key, value)
            sys.modules[name] = module
_optional('pypdfium2', PdfDocument=type('PdfDocument', (), {}), PdfiumError=type('PdfiumError', (Exception,), {}))
_optional('rapidocr', RapidOCR=type('RapidOCR', (), {'__init__': lambda self, *a, **k: None}))
# Reuse only the existing test fixture's bootstrap, before its pytest fixtures.
fixture_path = ROOT / 'tests/conftest.py'
fixture = ast.parse(fixture_path.read_text(encoding='utf8'), filename=str(fixture_path))
bootstrap = []
for node in fixture.body:
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == 'fresh_user_dir':
        break
    if isinstance(node, ast.Import) and any(alias.name == 'pytest' for alias in node.names):
        continue
    if isinstance(node, ast.ImportFrom) and (node.module or '').startswith('ComfyArt'):
        continue
    bootstrap.append(node)
exec(compile(ast.Module(body=bootstrap, type_ignores=[]), str(fixture_path), 'exec'), {'__file__': str(fixture_path)})

def _load_api():
    import importlib.util as loader
    api_pkg = types.ModuleType('ComfyArt.api')
    api_pkg.__path__ = [str(ROOT / 'api')]
    sys.modules['ComfyArt.api'] = api_pkg
    loaded = {}
    for name in ['_common', 'db', 'settings', 'chat_store', 'bot_send', 'workbench_context', 'bot_turns']:
        target = f'ComfyArt.api.{name}'
        if target in sys.modules:
            loaded[name] = sys.modules[target]
            continue
        spec = loader.spec_from_file_location(target, ROOT / 'api' / (name + '.py'))
        module = loader.module_from_spec(spec)
        sys.modules[target] = module
        spec.loader.exec_module(module)
        loaded[name] = module
    turns = loaded['bot_turns']
    # The parent route currently imports a public alias that this module names privately.
    # This bridge keeps the actual route under test without editing parent Python.
    if not hasattr(turns, 'mcp_endpoint'):
        turns.mcp_endpoint = turns._mcp_endpoint
    target = 'ComfyArt.api.bot'
    spec = loader.spec_from_file_location(target, ROOT / 'api' / 'bot.py')
    bot_api = loader.module_from_spec(spec)
    sys.modules[target] = bot_api
    spec.loader.exec_module(bot_api)
    return bot_api, loaded['settings'], loaded['bot_turns']

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
import folder_paths
from server import PromptServer
bot_api, settings, bot_turns = _load_api()
ACTIVE_TURNS, QUEUED = bot_turns.ACTIVE_TURNS, bot_turns.QUEUED
from ComfyArt.bot import register_provider
from ComfyArt.bot.workbench_dsh import WorkbenchDshProvider


class NativePipe:
    def __init__(self):
        self.sent = []
        self.reads = 0

    async def send(self, message):
        self.sent.append(message)

    async def receive(self):
        self.reads += 1
        request = self.sent[-1]
        if request['op'] == 'hello':
            return {'v': 1, 'id': request['id'], 'event': 'hello', 'version': 1,
                    'capabilities': {'nativeAgent': True, 'scopedMcp': True, 'workspaces': True, 'version':'bridge-v2'}}
        return {'v': 1, 'id': request['id'], 'event': 'done', 'seq': self.reads,
                'resume_token': 'native-fixture', 'aborted': False}

    async def close(self):
        pass


class ReferenceContextApiTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='workbench-reference-http-')
        self.root = Path(self.temp.name)
        folder_paths.STATE['base'] = self.root
        current = settings.all_settings()
        current.update({'enable-mcp': True, 'enable-bot': True})
        settings.write_json(settings.app_path('settings.json'), current)
        ACTIVE_TURNS.clear()
        QUEUED.clear()
        app = web.Application()
        app.router.add_routes(PromptServer.instance.routes)
        self.client = TestClient(TestServer(app))
        await self.client.start_server()
        self.binary_preparation = bot_api.send_core.prepare_attachments

    async def asyncTearDown(self):
        bot_api.send_core.prepare_attachments = self.binary_preparation
        ACTIVE_TURNS.clear()
        QUEUED.clear()
        await self.client.close()
        from ComfyArt.api import db
        for engine in list(getattr(db, '_engines', {}).values()):
            engine.dispose()
        self.temp.cleanup()

    async def test_canvas_references_cross_actual_api_send_as_metadata_only(self):
        descriptor = self.root / 'native.json'
        pipe_path = r'\\.\pipe\dsh-comfyart-' + 'a' * 24
        descriptor.write_text(json.dumps({'version': 1, 'pipe': pipe_path, 'path': pipe_path,
                                         'pid': 123, 'workspace': str(self.root), 'preset': 'complete'}), encoding='utf8')
        pipes = []

        async def connector(_descriptor):
            pipe = NativePipe()
            pipes.append(pipe)
            return pipe

        provider = WorkbenchDshProvider(descriptor, connector=connector)
        self.assertFalse(provider.capabilities().attachments)
        self.assertTrue(provider.capabilities().reference_context)
        register_provider(provider)

        async def forbidden_binary_preparation(*_args, **_kwargs):
            raise AssertionError('reference_context must not read or prepare binary attachments')

        bot_api.send_core.prepare_attachments = forbidden_binary_preparation
        from ComfyArt.bot.workspace_store import choose_workspace
        chosen = self.root / 'chosen-workspace'
        choose_workspace('project-a', 'default', 'HTTP fixture', str(chosen), create=True)
        response = await self.client.post('/comfyart/bot/chats', json={'project': 'project-a', 'provider': provider.id})
        self.assertEqual(response.status, 200, await response.text())
        chat = (await response.json())['chat']
        ref = {'id': 'shape:reference', 'src': '/api/view?filename=not-read.png&type=input', 'name': 'pose', 'kind': 'image'}
        response = await self.client.post(f"/comfyart/bot/chats/{chat['id']}/send", json={
            'text': 'Describe the canvas reference, proposal only.', 'refs': [ref],
            'kits': [{'name': 'palette', 'description': 'blue', 'images': ['file:///never-read.png']}],
            'docs': [{'src': 'file:///never-read.md', 'name': 'brief'}],
            'context': '{"id":"shape:card-a","workflow":{"file":"Ref2VA.json"}}',
        })
        self.assertEqual(response.status, 200, await response.text())
        for _ in range(100):
            messages = await (await self.client.get(f"/comfyart/bot/chats/{chat['id']}")).json()
            if messages['messages'] and all(m['status'] != 'streaming' for m in messages['messages']):
                break
            await asyncio.sleep(.01)
        self.assertEqual(messages['messages'][-1]['status'], 'done', messages)
        send = next(message for pipe in pipes for message in pipe.sent if message['op'] == 'send')
        self.assertNotIn('attachments', send)
        for value in ['shape:reference', 'not-read.png', 'never-read.md', 'Canvas reference metadata', 'view_canvas', 'Ref2VA.json']:
            self.assertIn(value, send['input'])
        self.assertEqual(send['projectId'], 'project-a')
        self.assertEqual(send['chatId'], chat['id'])
        self.assertEqual(send['workspacePath'], str(chosen))
        self.assertEqual(send['workspaceName'], 'HTTP fixture')


if __name__ == '__main__':
    unittest.main()
