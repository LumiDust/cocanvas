"""Test-only driver: operate a native picker owned by an explicitly supplied parent PID."""
from __future__ import annotations
import argparse
import ctypes
from ctypes import wintypes
import json
import time

parser=argparse.ArgumentParser()
parser.add_argument('--owner-pid',type=int,required=True)
parser.add_argument('--action',choices=('cancel','choose','inspect','wait-closed'),required=True)
parser.add_argument('--timeout',type=float,default=20)
args=parser.parse_args()
if args.owner_pid<=0:
    parser.error('owner-pid must identify the isolated test host')
u=ctypes.WinDLL('user32',use_last_error=True)
k=ctypes.WinDLL('kernel32',use_last_error=True)
nt=ctypes.WinDLL('ntdll')
CALLBACK=ctypes.WINFUNCTYPE(wintypes.BOOL,wintypes.HWND,wintypes.LPARAM)
u.EnumWindows.argtypes=[CALLBACK,wintypes.LPARAM]
u.EnumChildWindows.argtypes=[wintypes.HWND,CALLBACK,wintypes.LPARAM]
u.GetWindowThreadProcessId.argtypes=[wintypes.HWND,ctypes.POINTER(wintypes.DWORD)]
u.GetWindowTextW.argtypes=[wintypes.HWND,wintypes.LPWSTR,ctypes.c_int]
u.GetClassNameW.argtypes=[wintypes.HWND,wintypes.LPWSTR,ctypes.c_int]
u.GetDlgItem.argtypes=[wintypes.HWND,ctypes.c_int];u.GetDlgItem.restype=wintypes.HWND
u.IsWindowEnabled.argtypes=[wintypes.HWND]
u.PostMessageW.argtypes=[wintypes.HWND,wintypes.UINT,wintypes.WPARAM,wintypes.LPARAM]
k.OpenProcess.argtypes=[wintypes.DWORD,wintypes.BOOL,wintypes.DWORD];k.OpenProcess.restype=wintypes.HANDLE
k.CloseHandle.argtypes=[wintypes.HANDLE]
class PBI(ctypes.Structure):
    _fields_=[('Reserved1',ctypes.c_void_p),('PebBaseAddress',ctypes.c_void_p),('Reserved2',ctypes.c_void_p*2),('UniqueProcessId',ctypes.c_size_t),('InheritedFromUniqueProcessId',ctypes.c_size_t)]
nt.NtQueryInformationProcess.argtypes=[wintypes.HANDLE,ctypes.c_ulong,ctypes.c_void_p,ctypes.c_ulong,ctypes.POINTER(ctypes.c_ulong)]
nt.NtQueryInformationProcess.restype=ctypes.c_long

def parent(pid):
    handle=k.OpenProcess(0x1400,False,pid)
    if not handle:return 0
    try:
        data=PBI();size=ctypes.c_ulong()
        return int(data.InheritedFromUniqueProcessId) if nt.NtQueryInformationProcess(handle,0,ctypes.byref(data),ctypes.sizeof(data),ctypes.byref(size))==0 else 0
    finally:k.CloseHandle(handle)

def owned(pid):
    for _ in range(8):
        if pid==args.owner_pid:return True
        if not pid:return False
        pid=parent(pid)
    return False

def label(hwnd,kind=False):
    buffer=ctypes.create_unicode_buffer(512)
    (u.GetClassNameW if kind else u.GetWindowTextW)(hwnd,buffer,len(buffer))
    return buffer.value

def find():
    found=[]
    @CALLBACK
    def visit(hwnd,_):
        if label(hwnd)=='选择工作区目录' and label(hwnd,True)=='#32770':
            pid=wintypes.DWORD();u.GetWindowThreadProcessId(hwnd,ctypes.byref(pid))
            if owned(pid.value):found.append((hwnd,pid.value))
        return True
    u.EnumWindows(visit,0)
    return found[0] if found else None

if args.action=='wait-closed':
    end=time.monotonic()+args.timeout
    while time.monotonic()<end:
        if find() is None:
            print(json.dumps({'closed':True,'owner':args.owner_pid}));raise SystemExit(0)
        time.sleep(.05)
    raise SystemExit('Owned native picker remained open after client disconnect')

end=time.monotonic()+args.timeout
row=None
while time.monotonic()<end:
    row=find()
    if row and u.GetDlgItem(row[0],1) and u.IsWindowEnabled(u.GetDlgItem(row[0],1)):break
    time.sleep(.05)
if not row:raise SystemExit('No native picker belonging to the isolated host appeared')
hwnd,pid=row
classes=set();texts=[]
@CALLBACK
def child(hwnd,_):
    classes.add(label(hwnd,True))
    value=label(hwnd)
    if value in ('新建文件夹','选择此文件夹','取消','取消(&C)','Cancel'):texts.append(value)
    return True
# The native frame precedes its async Explorer view; observe the view, not a delay.
while time.monotonic()<end:
    classes.clear();texts.clear();u.EnumChildWindows(hwnd,child,0)
    if 'DirectUIHWND' in classes or 'DUIViewWndClassName' in classes:break
    time.sleep(.05)
result={'pid':pid,'owner':args.owner_pid,'windowClass':label(hwnd,True),'title':label(hwnd),'shellControls':sorted(classes),'systemCommands':texts,'action':args.action}
try:
    if args.action=='cancel':
        assert u.PostMessageW(hwnd,0x0111,2,0)
    elif args.action=='choose':
        button=u.GetDlgItem(hwnd,1)
        assert button and u.IsWindowEnabled(button)
        assert u.PostMessageW(button,0x00F5,0,0)
    time.sleep(.3)
    print(json.dumps(result,ensure_ascii=False))
except BaseException:
    u.PostMessageW(hwnd,0x0111,2,0)
    raise
