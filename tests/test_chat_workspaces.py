"""Real SQLite migrations and per-chat workspace snapshots; no ComfyUI runtime."""
import importlib.util
from contextlib import closing
import sqlite3
import sys
import tempfile
import types
import unittest
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[1] / "vendor/ComfyArt@2f7de453/api"
PACKAGE = "_cocanvas_chat_workspace_test"
parent = types.ModuleType(PACKAGE)
parent.__path__ = [str(SOURCE)]
sys.modules[PACKAGE] = parent
common = types.ModuleType(PACKAGE + "._common")
DATA = None
common.app_path = lambda *parts: str(Path(DATA).joinpath(*parts))
sys.modules[common.__name__] = common

def load(name):
    spec = importlib.util.spec_from_file_location(PACKAGE + "." + name, SOURCE / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module

db = load("db")
store = load("chat_store")

class WorkspaceSnapshots(unittest.TestCase):
    def setUp(self):
        global DATA
        self.temp = tempfile.TemporaryDirectory()
        DATA = self.temp.name
    def tearDown(self):
        for engine in db._engines.values():
            engine.dispose()
        db._engines.clear()
        self.temp.cleanup()
    def test_existing_database_gets_additive_columns_without_rewriting_chat(self):
        path = Path(DATA) / "data.db"
        with closing(sqlite3.connect(path)) as con:
            con.execute("CREATE TABLE comfyart_chats (id TEXT PRIMARY KEY,user TEXT,project TEXT,title TEXT,provider TEXT,resume_token TEXT,run_mode TEXT,pinned BOOLEAN,archived BOOLEAN,created_at FLOAT,updated_at FLOAT)")
            con.execute("INSERT INTO comfyart_chats VALUES ('old','u','p','Old conversation','dsh-workbench',NULL,'ask',0,0,1,1)")
            con.commit()
        chat = store.get_chat("old")
        self.assertEqual(chat["title"], "Old conversation")
        self.assertEqual(chat["workspace_path"], "")
        self.assertEqual(chat["workspace_name"], "")
        self.assertEqual(store.get_chat("old")["id"], "old")
    def test_new_conversation_keeps_chosen_workspace_after_metadata_updates(self):
        chat = store.create_chat(user="u",project="p",provider="dsh-workbench",workspace_path="E:/Film",workspace_name="Film",run_mode="ask")
        store.update_chat(chat["id"],title="New title")
        read = store.get_chat(chat["id"])
        self.assertEqual((read["workspace_path"],read["workspace_name"]),("E:/Film","Film"))
        self.assertEqual(read["run_mode"],"ask")
        self.assertEqual(store.list_chats("other","p"),[])

if __name__ == "__main__": unittest.main()
