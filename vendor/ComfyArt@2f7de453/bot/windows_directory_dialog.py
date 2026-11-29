"""Standalone modern Windows Shell folder dialog (stdlib only).

CLI: python -X utf8 <absolute script path> <existing absolute initial directory>
stdout is exactly one small UTF-8 JSON object; errors use a nonzero exit code.
No ComfyUI imports, shell commands, PowerShell, or process-global settings.
"""
from __future__ import annotations

import ctypes
import json
import os
import sys
import uuid

TITLE = "选择工作区目录"
OK_LABEL = "选择此文件夹"
CLSID_FILE_OPEN_DIALOG = "dc1c5a9c-e88a-4dde-a5a1-60f82a20aef7"
IID_FILE_OPEN_DIALOG = "d57c7288-d4ad-4768-be02-9d969532d960"
IID_SHELL_ITEM = "43826d1e-e718-42ee-bc55-a1e261c37bfe"
COINIT_APARTMENTTHREADED = 0x2
COINIT_DISABLE_OLE1DDE = 0x4
CLSCTX_INPROC_SERVER = 0x1
FOS_PICKFOLDERS = 0x20
FOS_FORCEFILESYSTEM = 0x40
FOS_PATHMUSTEXIST = 0x800
FOS_NOCHANGEDIR = 0x8
FOS_DONTADDTORECENT = 0x02000000
FOLDER_OPTIONS = (FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST
                  | FOS_NOCHANGEDIR | FOS_DONTADDTORECENT)
SIGDN_FILESYSPATH = 0x80058000
HRESULT_CANCELLED = 0x800704C7
HRESULT = ctypes.c_int32
DWORD = ctypes.c_uint32
VOID_P = ctypes.c_void_p


class GUID(ctypes.Structure):
    _fields_ = [("Data1", ctypes.c_uint32), ("Data2", ctypes.c_uint16),
                ("Data3", ctypes.c_uint16), ("Data4", ctypes.c_ubyte * 8)]

    @classmethod
    def parse(cls, value: str) -> GUID:
        return cls.from_buffer_copy(uuid.UUID(value).bytes_le)


def _check(hr: int) -> None:
    if hr & 0x80000000:
        raise OSError("Windows folder dialog failed (HRESULT 0x%08X)" % (hr & 0xffffffff))


def _call(pointer, index: int, restype, argtypes, *args):
    table = ctypes.cast(pointer, ctypes.POINTER(ctypes.POINTER(VOID_P))).contents
    method = ctypes.WINFUNCTYPE(restype, VOID_P, *argtypes)(table[index])
    return method(pointer, *args)


class WindowsShell:
    """Own the native ctypes/COM adapter; the orchestration also accepts a fake."""

    def __init__(self) -> None:
        self.ole32 = ctypes.WinDLL("ole32", use_last_error=True)
        self.shell32 = ctypes.WinDLL("shell32", use_last_error=True)
        self.user32 = ctypes.WinDLL("user32", use_last_error=True)
        self.ole32.CoInitializeEx.argtypes = [VOID_P, DWORD]
        self.ole32.CoInitializeEx.restype = HRESULT
        self.ole32.CoUninitialize.argtypes = []
        self.ole32.CoUninitialize.restype = None
        self.ole32.CoCreateInstance.argtypes = [ctypes.POINTER(GUID), VOID_P, DWORD,
                                               ctypes.POINTER(GUID), ctypes.POINTER(VOID_P)]
        self.ole32.CoCreateInstance.restype = HRESULT
        self.ole32.CoTaskMemFree.argtypes = [VOID_P]
        self.ole32.CoTaskMemFree.restype = None
        self.shell32.SHCreateItemFromParsingName.argtypes = [ctypes.c_wchar_p, VOID_P,
                                                            ctypes.POINTER(GUID),
                                                            ctypes.POINTER(VOID_P)]
        self.shell32.SHCreateItemFromParsingName.restype = HRESULT
        self.user32.GetForegroundWindow.argtypes = []
        self.user32.GetForegroundWindow.restype = VOID_P
        self.user32.GetWindowTextW.argtypes = [VOID_P, ctypes.c_wchar_p, ctypes.c_int]
        self.user32.GetWindowTextW.restype = ctypes.c_int

    def initialize(self) -> None:
        _check(self.ole32.CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE))

    def uninitialize(self) -> None:
        self.ole32.CoUninitialize()

    def release(self, pointer) -> None:
        if pointer:
            _call(pointer, 2, DWORD, [])

    def create_dialog(self):
        pointer = VOID_P()
        clsid, iid = GUID.parse(CLSID_FILE_OPEN_DIALOG), GUID.parse(IID_FILE_OPEN_DIALOG)
        hr = self.ole32.CoCreateInstance(ctypes.byref(clsid), None, CLSCTX_INPROC_SERVER,
                                         ctypes.byref(iid), ctypes.byref(pointer))
        if hr & 0x80000000:
            self.release(pointer)
            _check(hr)
        return pointer

    def options(self, dialog) -> int:
        value = DWORD()
        _check(_call(dialog, 10, HRESULT, [ctypes.POINTER(DWORD)], ctypes.byref(value)))
        return value.value

    def set_options(self, dialog, value: int) -> None:
        _check(_call(dialog, 9, HRESULT, [DWORD], value))

    def folder(self, path: str):
        pointer, iid = VOID_P(), GUID.parse(IID_SHELL_ITEM)
        hr = self.shell32.SHCreateItemFromParsingName(path, None, ctypes.byref(iid),
                                                     ctypes.byref(pointer))
        if hr & 0x80000000:
            self.release(pointer)
            _check(hr)
        return pointer

    def set_folder(self, dialog, folder) -> None:
        _check(_call(dialog, 12, HRESULT, [VOID_P], folder))

    def set_title(self, dialog, title: str) -> None:
        _check(_call(dialog, 17, HRESULT, [ctypes.c_wchar_p], title))

    def set_ok_label(self, dialog, label: str) -> None:
        _check(_call(dialog, 18, HRESULT, [ctypes.c_wchar_p], label))

    def foreground_window(self):
        # An HTTP request can outlive focus changes; never make an unrelated app modal.
        owner = self.user32.GetForegroundWindow()
        if not owner:
            return None
        caption = ctypes.create_unicode_buffer(512)
        self.user32.GetWindowTextW(owner, caption, len(caption))
        title = caption.value.casefold()
        return owner if any(name in title for name in ("共绘", "cocanvas", "comfyart")) else None

    def show(self, dialog, owner) -> int:
        return _call(dialog, 3, HRESULT, [VOID_P], owner)

    def result(self, dialog):
        pointer = VOID_P()
        hr = _call(dialog, 20, HRESULT, [ctypes.POINTER(VOID_P)], ctypes.byref(pointer))
        if hr & 0x80000000:
            self.release(pointer)
            _check(hr)
        return pointer

    def filesystem_path(self, item) -> str:
        display = VOID_P()
        try:
            _check(_call(item, 5, HRESULT, [DWORD, ctypes.POINTER(VOID_P)],
                         SIGDN_FILESYSPATH, ctypes.byref(display)))
            if not display:
                raise OSError("Windows folder dialog returned no filesystem path")
            return ctypes.wstring_at(display)
        finally:
            if display:
                self.ole32.CoTaskMemFree(display)


def choose_directory(initial_path: str, *, shell=None) -> dict:
    """Show a modern IFileOpenDialog folder picker; release every owned COM value."""
    if not isinstance(initial_path, str) or "\x00" in initial_path or not os.path.isabs(initial_path):
        raise ValueError("initial directory must be an existing absolute directory")
    if not os.path.isdir(initial_path):
        raise ValueError("initial directory must be an existing absolute directory")
    api = shell if shell is not None else WindowsShell()
    initialized = False
    dialog = folder = selected = None
    try:
        api.initialize()
        initialized = True
        dialog = api.create_dialog()
        api.set_options(dialog, api.options(dialog) | FOLDER_OPTIONS)
        folder = api.folder(initial_path)
        api.set_folder(dialog, folder)
        api.set_title(dialog, TITLE)
        api.set_ok_label(dialog, OK_LABEL)
        hr = api.show(dialog, api.foreground_window())
        if hr & 0xffffffff == HRESULT_CANCELLED:
            return {"selected": False, "path": None}
        _check(hr)
        selected = api.result(dialog)
        path = api.filesystem_path(selected)
        if not os.path.isabs(path) or not os.path.isdir(path):
            raise OSError("Windows folder dialog returned no existing absolute directory")
        return {"selected": True, "path": os.path.abspath(path)}
    finally:
        try:
            for pointer in (selected, folder, dialog):
                if pointer is not None:
                    api.release(pointer)
        finally:
            if initialized:
                api.uninitialize()


def main(argv=None, *, chooser=choose_directory, output=None) -> int:
    args = sys.argv[1:] if argv is None else argv
    sink = sys.stdout if output is None else output
    status = 0
    if len(args) != 1:
        answer, status = {"error": "expected one absolute initial directory"}, 2
    elif os.name != "nt":
        answer, status = {"error": "Windows folder dialog is not supported on this host"}, 1
    else:
        try:
            answer = chooser(args[0])
        except (OSError, ValueError):
            answer, status = {"error": "Windows folder dialog failed"}, 1
    sink.write(json.dumps(answer, ensure_ascii=False, separators=(",", ":")) + "\n")
    sink.flush()
    return status


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="strict")
    raise SystemExit(main())
