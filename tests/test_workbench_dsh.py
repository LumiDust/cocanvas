"""Provider Interface tests: fake native pipe, no aiohttp/ComfyUI/model import."""
import asyncio
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import types
import unittest

ROOT = Path(__file__).resolve().parents[1]
BOT = ROOT / 'vendor' / 'ComfyArt@2f7de453' / 'bot'
PACKAGE = '_workbench_dsh_testbot'
package = types.ModuleType(PACKAGE)
package.__path__ = [str(BOT)]
sys.modules[PACKAGE] = package
def load(name):
    spec = importlib.util.spec_from_file_location(PACKAGE + '.' + name, BOT / (name + '.py'))
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module
providers = load('providers')
module = load('workbench_dsh')

class FakePipe:
    def __init__(self, responses):
        self.responses = list(responses)
        self.sent = []
        self.closed = False
    async def send(self, request):
        self.sent.append(request)
    async def receive(self):
        if not self.responses: return None
        value = self.responses.pop(0)
        value = dict(value)
        value.setdefault('v', 1)
        value.setdefault('id', self.sent[-1]['id'])
        return value
    async def close(self): self.closed = True

class ProviderTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='comfyart-bridge-test-')
        self.descriptor = Path(self.temp.name) / 'dsh-bridge.json'
        self.descriptor.write_text(json.dumps({'version':1,'pipe':r'\\.\pipe\dsh-comfyart-' + 'a'*24,'path':r'\\.\pipe\dsh-comfyart-' + 'a'*24,'pid':123,'workspace':str(ROOT),'preset':'complete'}),encoding='utf8')
    async def asyncTearDown(self): self.temp.cleanup()
    async def test_probe_uses_configured_descriptor_and_full_native_hello(self):
        pipe = FakePipe([{'event':'hello','version':1,'capabilities':{'nativeAgent':True,'scopedMcp':True}}])
        seen = []
        async def connector(descriptor):
            seen.append(descriptor)
            return pipe
        provider = module.WorkbenchDshProvider(descriptor_path=lambda: self.descriptor, connector=connector)
        status = await provider.probe()
        self.assertTrue(status.available)
        self.assertEqual(provider.id, 'dsh-workbench')
        self.assertEqual(provider.label, 'DSH完整项目助手')
        self.assertEqual(pipe.sent[0]['op'], 'hello')
        self.assertEqual(seen[0]['preset'], 'complete')
        self.assertTrue(pipe.closed)
        self.assertTrue(provider.capabilities().stateful)

    async def test_model_menu_is_native_registry_catalog_not_local_llm(self):
        pipe = FakePipe([{'event':'models','default':{'provider':'native','model':'original'},
                          'groups':[{'id':'native','name':'Native','models':[{'id':'original','name':'Original model'}]}]}])
        async def connector(_descriptor): return pipe
        provider = module.WorkbenchDshProvider(self.descriptor, connector=connector)
        self.assertEqual(await provider.list_models(), ['["native","original"]'])
        self.assertEqual(provider.model_options(), [{'value':'["native","original"]','label':'Original model','group':'native'}])
        self.assertEqual(pipe.sent[0]['op'], 'models')

    async def test_send_preserves_native_resume_request_identity_mcp_and_event_shapes(self):
        pipe = FakePipe([
            {'event':'accepted','seq':0,'sessionId':'native-project','resume_token':'native-resume'},
            {'event':'text_delta','seq':1,'text':'answer'},
            {'event':'text_delta','seq':1,'text':'answer'},
            {'event':'text_delta','seq':2,'channel':'thinking','text':'reasoning'},
            {'event':'tool_start','seq':3,'callId':'call-1','name':'skill','input':{'name':'codebase-design'}},
            {'event':'tool_result','seq':4,'callId':'call-1','name':'skill','text':'loaded','is_error':False},
            {'event':'done','seq':5,'resume_token':'native-resume','usage':{'inputTokens':3,'outputTokens':2},'aborted':False},
        ])
        async def connector(_descriptor): return pipe
        provider = module.WorkbenchDshProvider(self.descriptor, connector=connector)
        turn = providers.TurnRequest(chat_id='C1', user_text='user task', project_id='P1', request_id='assistant-stable-id',
                                    resume_token='old-native-resume', model='["native","original"]',
                                    mcp_endpoint='http://127.0.0.1:8188/comfyart/mcp?bot_chat=C1',
                                    history=[{'role':'system','content':'not replayed'}])
        events = []
        async def emit(event): events.append(event)
        result = await provider.send(turn, emit, providers.TurnHandle())
        self.assertEqual(result.error, '')
        self.assertEqual(result.resume_token, 'native-resume')
        self.assertEqual(result.usage, {'inputTokens':3,'outputTokens':2})
        self.assertEqual([event.t for event in events], ['delta','thinking','tool_use','tool_result'])
        self.assertEqual(events[2].id, 'call-1')
        self.assertEqual(pipe.sent, [{'v':1,'id':'assistant-stable-id','op':'send','projectId':'P1','chatId':'C1','input':'user task',
                                    'resume_token':'old-native-resume','model':'["native","original"]',
                                    'mcpEndpoint':'http://127.0.0.1:8188/comfyart/mcp?bot_chat=C1'}])
        self.assertNotIn('not replayed', json.dumps(pipe.sent))
        self.assertTrue(pipe.closed)

    async def test_disconnect_is_an_explicit_error_and_keeps_resume_without_fallback(self):
        pipe = FakePipe([{'event':'accepted','seq':0,'sessionId':'native-project','resume_token':'recoverable'}])
        connections = []
        async def connector(descriptor):
            connections.append(descriptor)
            return pipe
        provider = module.WorkbenchDshProvider(self.descriptor, connector=connector)
        async def emit(_event): pass
        result = await provider.send(providers.TurnRequest(chat_id='C1', user_text='task', project_id='P1',request_id='retry-me'), emit, providers.TurnHandle())
        self.assertIn('closed before done', result.error)
        self.assertEqual(result.resume_token, 'recoverable')
        self.assertEqual(len(connections), 1)
        self.assertTrue(pipe.closed)

    async def test_stop_is_scoped_to_the_handle_and_does_not_block_another_chat(self):
        class WaitingPipe(FakePipe):
            def __init__(self):
                super().__init__([])
                self.started = asyncio.Event()
                self.finish = asyncio.Event()
                self.reads = 0
            async def receive(self):
                self.reads += 1
                if self.reads == 1:
                    self.started.set()
                    return {'v':1,'id':self.sent[-1]['id'],'event':'accepted','seq':0,'sessionId':'owned'}
                await self.finish.wait()
                return {'v':1,'id':self.sent[-1]['id'],'event':'done','seq':1,'aborted':False,'resume_token':'token'}
        first, second = WaitingPipe(), WaitingPipe()
        cancel = FakePipe([{'event':'cancel','accepted':True}])
        pipes = [first, second, cancel]
        async def connector(_descriptor): return pipes.pop(0)
        provider = module.WorkbenchDshProvider(self.descriptor, connector=connector)
        handles = [providers.TurnHandle(), providers.TurnHandle()]
        async def emit(_event): pass
        task_a = asyncio.create_task(provider.send(providers.TurnRequest(chat_id='CA',user_text='a',project_id='PA',request_id='req-a'),emit,handles[0]))
        await first.started.wait()
        task_b = asyncio.create_task(provider.send(providers.TurnRequest(chat_id='CB',user_text='b',project_id='PB',request_id='req-b'),emit,handles[1]))
        await second.started.wait()
        await provider.stop(handles[0])
        self.assertEqual(cancel.sent[0]['op'], 'cancel')
        self.assertEqual({key:cancel.sent[0][key] for key in ('projectId','chatId','requestId')}, {'projectId':'PA','chatId':'CA','requestId':'req-a'})
        self.assertFalse(handles[1].stop_requested)
        self.assertFalse(task_b.done())
        first.finish.set()
        result_a = await task_a
        self.assertTrue(result_a.aborted)
        self.assertFalse(task_b.done())
        second.finish.set()
        self.assertFalse((await task_b).aborted)

    async def test_missing_descriptor_reports_unavailable_without_starting_dsh(self):
        provider = module.WorkbenchDshProvider(Path(self.temp.name) / 'absent.json')
        status = await provider.probe()
        self.assertFalse(status.available)
        self.assertIn('not mounted or connected', status.detail)

    async def test_legacy_bridge_cannot_silently_claim_native_workspace_registration(self):
        pipe = FakePipe([{'event':'hello','version':1,'capabilities':{'nativeAgent':True}}])
        async def connector(_descriptor): return pipe
        provider = module.WorkbenchDshProvider(self.descriptor, connector=connector)
        with self.assertRaisesRegex(module.WorkbenchBridgeError, "工作区接口"):
            await provider.require_workspace_support()
        pipe.responses = [{'event':'hello','version':1,'capabilities':{'nativeAgent':True,'workspaces':True,'version':'bridge-v2'}}]
        self.assertEqual((await provider.probe()).version, 'bridge-v2')
        pipe.responses = [{'event':'hello','version':1,'capabilities':{'workspaces':True}}]
        await provider.require_workspace_support()

    async def test_missing_optional_history_is_visible_without_disabling_workspace_chat(self):
        pipe = FakePipe([{'event':'hello','version':1,'capabilities':{'nativeAgent':True,'workspaces':True,'sessionHistory':False,'version':'bridge-v2'}}])
        async def connector(_descriptor): return pipe
        provider = module.WorkbenchDshProvider(self.descriptor, connector=connector)
        status = await provider.probe()
        self.assertTrue(status.available)
        self.assertEqual(status.version, 'bridge-v2')
        self.assertIn('sessionHistory=false', status.detail)
        pipe.responses = [{'event':'hello','version':1,'capabilities':{'nativeAgent':True,'workspaces':True,'sessionHistory':True,'version':'bridge-v2'}}]
        self.assertNotIn('sessionHistory=false', (await provider.probe()).detail)

    async def test_workspace_snapshot_is_forwarded_for_new_turn_and_skills(self):
        pipe = FakePipe([{'event':'done','seq':0}])
        async def connector(_descriptor): return pipe
        provider = module.WorkbenchDshProvider(self.descriptor, connector=connector)
        async def emit(_event): pass
        turn = providers.TurnRequest(chat_id='C', user_text='hi', project_id='P', workspace_path='E:/Film',workspace_name='Film')
        await provider.send(turn,emit,providers.TurnHandle())
        self.assertEqual(pipe.sent[0]['workspacePath'],'E:/Film')
        self.assertEqual(pipe.sent[0]['workspaceName'],'Film')
        pipe.responses = [{'event':'skills','skills':[]}]
        await provider.native_skills('P','C','http://127.0.0.1:8190/comfyart/mcp?bot_chat=C',workspace_path='E:/Film',workspace_name='Film')
        self.assertEqual(pipe.sent[-1]['workspacePath'],'E:/Film')

    async def test_archive_and_history_queries_use_scoped_ops_without_waking_chat(self):
        pipe = FakePipe([{'event':'session_state','archived':True}])
        async def connector(_descriptor): return pipe
        provider = module.WorkbenchDshProvider(self.descriptor, connector=connector)
        self.assertTrue((await provider.session_state('P','C'))['archived'])
        pipe.responses = [{'event':'unarchive','archived':False}]
        await provider.set_archived('P','C',False)
        pipe.responses = [{'event':'session_history','messages':[]}]
        await provider.native_history('P','C')
        self.assertEqual([r['op'] for r in pipe.sent],['session_state','unarchive','session_history'])
        self.assertTrue(all(r['projectId']=='P' and r['chatId']=='C' for r in pipe.sent))

if __name__ == '__main__': unittest.main()
