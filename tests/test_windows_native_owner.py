"""The native picker may own its originating workbench, never another foreground app."""
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest

path=Path(__file__).resolve().parents[1]/'vendor/ComfyArt@2f7de453/bot/windows_directory_dialog.py'
spec=importlib.util.spec_from_file_location('native_owner_test_shell',path)
module=importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class NativeOwnerTests(unittest.TestCase):
    def owner_for(self,title):
        shell=module.WindowsShell.__new__(module.WindowsShell)
        def text(_window,buffer,_length):
            buffer.value=title
            return len(title)
        shell.user32=SimpleNamespace(GetForegroundWindow=lambda:123,GetWindowTextW=text)
        return shell.foreground_window()

    def test_workbench_window_is_an_owner(self):
        for title in ('共绘 CoCanvas','My film - CoCanvas','ComfyArt workspace'):
            with self.subTest(title=title):self.assertEqual(self.owner_for(title),123)

    def test_unrelated_or_unknown_foreground_window_is_not_an_owner(self):
        for title in ('Another application','', 'Terminal'):
            with self.subTest(title=title):self.assertIsNone(self.owner_for(title))

if __name__=='__main__':unittest.main()
