"""Owned native Session facts through the actual standalone HTTP routes, no DSH/model."""
import tempfile
import unittest
from pathlib import Path
from aiohttp.test_utils import TestClient, TestServer
from cocanvas import create_app

class NativeChatApi(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.app = create_app(data_dir=self.root / "data",comfy_url="http://127.0.0.1:65534")
        runtime = self.app["cocanvas.vendor"]
        module = runtime.load("bot")
        global bot_module
        bot_module = runtime.load("api.bot")
        types = runtime.load("bot.providers")
        class Native:
            id="dsh-workbench"
            label="Native fixture"
            archived=False
            legacy=False
            history_calls=0
            archive_calls=0
            before_history=None
            def capabilities(self):
                return types.ProviderCaps(stateful=True,reference_context=True)
            async def probe(self):
                return types.ProviderStatus(available=True,version="bridge-v2")
            async def require_workspace_support(self):
                if self.legacy: raise ValueError("legacy bridge requires workspace update")
            async def session_state(self,project,chat):
                return {"sessionId":"native-"+chat,"archived":self.archived}
            async def native_history(self,project,chat):
                self.history_calls+=1
                if self.before_history:
                    await self.before_history()
                return {"sessionId":"native-"+chat,"archived":self.archived,"limited":True,"title":"Native title", "messages":[{"id":"native:1","role":"user","text":"Desktop input","createdAt":"2026-11-29T00:00:00Z"},{"id":"native:2","role":"assistant","text":"Desktop answer"}]}
            async def stop(self,handle):
                return None
            async def set_archived(self,project,chat,value):
                self.archive_calls+=1
                self.archived=value
                return {"sessionId":"native-"+chat,"archived":value}
        self.native=Native()
        module.register_provider(self.native)
        self.client=TestClient(TestServer(self.app))
        await self.client.start_server()
        await self.client.put('/api/comfyart/settings',json={'enable-bot':True,'enable-mcp':True})
    async def asyncTearDown(self):
        await self.client.close()
        self.temp.cleanup()
    async def choose(self,path=None):
        path=path or self.root/'workspace-a'
        response=await self.client.post('/api/comfyart/workbench/workspace',json={'project':'p','name':'Film','path':str(path),'create':True})
        self.assertEqual(response.status,200,await response.text())
        return path
    async def create(self):
        response=await self.client.post('/api/comfyart/bot/chats',json={'project':'p','provider':'dsh-workbench'})
        self.assertEqual(response.status,200,await response.text())
        return (await response.json())['chat']
    async def test_new_chat_requires_chosen_workspace_and_compatible_bridge(self):
        response=await self.client.post('/api/comfyart/bot/chats',json={'project':'p','provider':'dsh-workbench'})
        self.assertEqual(response.status,409)
        await self.choose()
        self.native.legacy=True
        response=await self.client.post('/api/comfyart/bot/chats',json={'project':'p','provider':'dsh-workbench'})
        self.assertEqual(response.status,409)
        self.assertIn('legacy',await response.text())
    async def test_workspace_snapshot_stays_and_native_text_title_are_read_back(self):
        path=await self.choose();chat=await self.create()
        await self.choose(self.root/'workspace-b')
        response=await self.client.get('/api/comfyart/bot/chats/'+chat['id'])
        self.assertEqual(response.status,200,await response.text())
        data=await response.json()
        self.assertEqual(data['chat']['workspace_path'],str(path))
        self.assertEqual(data['chat']['title'],'Native title')
        self.assertEqual(data['native_sync']['source'],'dsh-native-text')
        self.assertTrue(data['native_sync']['limited'])
        self.assertEqual([m['blocks'][0]['text'] for m in data['messages']],['Desktop input','Desktop answer'])
        self.assertIsInstance(data['messages'][0]['created_at'],(int,float))
    async def test_native_archival_is_read_only_until_explicit_restore(self):
        await self.choose();chat=await self.create();self.native.archived=True
        response=await self.client.get('/api/comfyart/bot/chats?project=p&archived=1')
        self.assertTrue((await response.json())['chats'][0]['archived'])
        response=await self.client.get('/api/comfyart/bot/chats/'+chat['id'])
        self.assertTrue((await response.json())['chat']['archived'])
        self.assertEqual(self.native.archive_calls,0)
        response=await self.client.post('/api/comfyart/bot/chats/'+chat['id']+'/send',json={'text':'do not dispatch'})
        self.assertEqual(response.status,409)
        self.assertTrue(self.native.archived)
        response=await self.client.post('/api/comfyart/bot/chats/'+chat['id']+'/archive',json={'archived':False})
        self.assertEqual(response.status,200,await response.text())
        self.assertFalse(self.native.archived)
        self.assertFalse((await response.json())['chat']['archived'])
        self.assertEqual(self.native.archive_calls,1)
    async def test_turn_started_during_history_read_is_never_overwritten_by_stale_snapshot(self):
        await self.choose();chat=await self.create()
        async def start_turn():
            message=bot_module.chat_store.create_message(chat_id=chat["id"],role="assistant",blocks=[{"type":"text","text":"streaming"}],status="streaming")
            bot_module.ACTIVE_TURNS[chat["id"]]=type("Turn",(),{"message_id":message["id"],"blocks":[{"type":"text","text":"streaming"}]})()
        self.native.before_history=start_turn
        response=await self.client.get("/api/comfyart/bot/chats/"+chat["id"])
        data=await response.json()
        self.assertTrue(data["chat"]["busy"])
        self.assertEqual(data["native_sync"]["source"],"comfyart-local")
        self.assertTrue(any(block.get("text")=="streaming" for message in data["messages"] for block in message["blocks"]))
        self.assertEqual(data["native_sync"]["reason"],"turn_changed")
        bot_module.ACTIVE_TURNS.pop(chat["id"],None)

    async def test_archive_rejects_truthy_strings_and_other_users(self):
        await self.choose();chat=await self.create()
        for value in ('false',1,None):
            response=await self.client.post('/api/comfyart/bot/chats/'+chat['id']+'/archive',json={'archived':value})
            self.assertEqual(response.status,400)
        response=await self.client.post('/api/comfyart/bot/chats/'+chat['id']+'/archive',headers={'Comfy-User':'other'},json={'archived':True})
        self.assertEqual(response.status,404)
        self.assertEqual(self.native.archive_calls,0)

if __name__=='__main__':unittest.main()
