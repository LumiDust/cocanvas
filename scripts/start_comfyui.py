#!/usr/bin/env python3
"""Start ComfyUI detached so a DSH restart does not take it down.

A background job owned by the agent process dies with that process. This launcher
uses DETACHED_PROCESS, so the server keeps running (and keeps its GPU memory) while
agents come and go. Logs go to <comfy-root>/logs/comfyui-workbench.log.
"""
import argparse, os, pathlib, subprocess, sys

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--comfy-root", default=r"C:\ComfyUI-aki-v3")
    ap.add_argument("--python", default="")
    ap.add_argument("--overlay", default="", help="extra sys.path entry, e.g. isolated deps dir")
    ap.add_argument("--port", type=int, default=8188)
    ap.add_argument("--listen", default="127.0.0.1,192.168.0.30")
    ap.add_argument("--cache-none", action="store_true", default=True)
    a = ap.parse_args()

    root = pathlib.Path(a.comfy_root)
    python = a.python or str(root / "python" / "python.exe")
    main_py = root / "ComfyUI" / "main.py"
    if not pathlib.Path(python).exists() or not main_py.exists():
        return f"missing python or main.py under {root}" and 2

    env = dict(os.environ)
    if a.overlay:
        env["PYTHONPATH"] = os.pathsep.join([a.overlay, env.get("PYTHONPATH", "")]).rstrip(os.pathsep)

    logdir = root / "logs"
    logdir.mkdir(exist_ok=True)
    log = (logdir / "comfyui-workbench.log").open("a", encoding="utf-8", buffering=1)

    flags = 0
    if os.name == "nt":
        flags = subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
    argv = [python, "-s", str(main_py), "--port", str(a.port), "--listen", a.listen]
    if a.cache_none:
        argv.append("--cache-none")
    argv.append("--disable-smart-memory")

    proc = subprocess.Popen(argv, cwd=str(root), env=env, stdin=subprocess.DEVNULL,
                            stdout=log, stderr=subprocess.STDOUT, creationflags=flags,
                            close_fds=True, start_new_session=(os.name != "nt"))
    print(f"started pid={proc.pid} log={logdir / 'comfyui-workbench.log'}")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
