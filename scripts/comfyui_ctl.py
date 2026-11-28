#!/usr/bin/env python3
"""Own ComfyUI's lifetime so the machine's GPU is not held hostage.

Levers, cheapest first:
  free    unload models and release VRAM, keep the server running
  watch   auto-free after --free-after idle minutes, auto-stop after --stop-after
  stop    terminate the process tree (refuses while the queue is busy unless --force)
  start   launch; by default it lives inside the caller's job (dies with DSH, which is
          the requested default). --detach only when you want it to outlive the agent.

Exit codes: 0 ok, 2 precondition failed (queue busy / port state), 3 not running.
"""
import argparse, json, os, pathlib, subprocess, sys, time, urllib.request

OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def http(url: str, body: dict | None = None, timeout: int = 15):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"},
                                 method="POST" if body is not None else "GET")
    with OPENER.open(req, timeout=timeout) as r:
        raw = r.read()
    return json.loads(raw) if raw else {}


def base(port: int) -> str:
    return f"http://127.0.0.1:{port}"


def vram() -> dict | None:
    try:
        out = subprocess.run(["nvidia-smi", "--query-gpu=memory.used,memory.total", "--format=csv,noheader"],
                             capture_output=True, text=True, timeout=10).stdout.strip().splitlines()
        used, total = out[0].split(",")
        return {"used_mib": int(used.strip().split()[0]), "total_mib": int(total.strip().split()[0])}
    except Exception:  # noqa: BLE001 - nvidia-smi may be absent
        return None


def listener_pid(port: int) -> int | None:
    try:
        out = subprocess.run(["netstat", "-ano"], capture_output=True, text=True, timeout=15).stdout
    except Exception:  # noqa: BLE001
        return None
    for line in out.splitlines():
        if f":{port} " in line and "LISTENING" in line:
            return int(line.split()[-1])
    return None


def queue_state(port: int) -> dict:
    q = http(base(port) + "/queue")
    return {"running": len(q.get("queue_running", [])), "pending": len(q.get("queue_pending", []))}


def cmd_status(a) -> int:
    pid = listener_pid(a.port)
    row = {"port": a.port, "pid": pid, "vram": vram()}
    if pid:
        try:
            row["queue"] = queue_state(a.port)
            stats = http(base(a.port) + "/system_stats")
            row["devices"] = [{"name": d.get("name"), "vram_free": d.get("vram_free")} for d in stats.get("devices", [])]
        except Exception as e:  # noqa: BLE001
            row["error"] = str(e)[:200]
    print(json.dumps(row, indent=2))
    return 0 if pid else 3


def cmd_free(a) -> int:
    before = vram()
    http(base(a.port) + "/free", {"unload_models": True, "free_memory": True}, timeout=30)
    # The flags are consumed by the prompt loop; give it a moment to actually unload.
    time.sleep(a.settle)
    after = vram()
    print(json.dumps({"before": before, "after": after,
                      "freed_mib": (before["used_mib"] - after["used_mib"]) if before and after else None}, indent=2))
    return 0


def cmd_stop(a) -> int:
    pid = listener_pid(a.port)
    if not pid:
        print(json.dumps({"stopped": False, "reason": "not running", "port": a.port}))
        return 3
    state = queue_state(a.port)
    if (state["running"] or state["pending"]) and not a.force:
        print(json.dumps({"stopped": False, "reason": "queue busy", "queue": state}))
        return 2
    before = vram()
    subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], capture_output=True, text=True, timeout=30)
    for _ in range(20):
        if not listener_pid(a.port):
            break
        time.sleep(0.5)
    after = vram()
    print(json.dumps({"stopped": not listener_pid(a.port), "pid": pid, "before": before, "after": after,
                      "freed_mib": (before["used_mib"] - after["used_mib"]) if before and after else None}, indent=2))
    return 0 if not listener_pid(a.port) else 2


def cmd_start(a) -> int:
    root = pathlib.Path(a.comfy_root)
    python = a.python or str(root / "python" / "python.exe")
    main_py = root / "ComfyUI" / "main.py"
    if not pathlib.Path(python).exists() or not main_py.exists():
        print(json.dumps({"started": False, "reason": "missing python or main.py", "root": str(root)}))
        return 2
    env = dict(os.environ)
    env["COMFYART_WORKBENCH_ROOT"] = str(pathlib.Path(__file__).resolve().parents[1])
    if a.overlay:
        env["PYTHONPATH"] = os.pathsep.join([a.overlay, env.get("PYTHONPATH", "")]).rstrip(os.pathsep)
    argv = [python, "-s", str(main_py), "--port", str(a.port), "--listen", a.listen,
            "--cache-none", "--disable-smart-memory"]
    if not a.no_assets:
        # Without this the canvas reference picker says the asset library is off.
        argv.append("--enable-assets")
    if a.detach:
        logdir = root / "logs"
        logdir.mkdir(exist_ok=True)
        flags = subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0
        log = (logdir / "comfyui-workbench.log").open("a", encoding="utf-8", buffering=1)
        proc = subprocess.Popen(argv, cwd=str(root), env=env, stdin=subprocess.DEVNULL, stdout=log,
                                stderr=subprocess.STDOUT, creationflags=flags, close_fds=True,
                                start_new_session=os.name != "nt")
        print(json.dumps({"started": True, "detached": True, "pid": proc.pid, "log": str(logdir / "comfyui-workbench.log")}))
        return 0
    # Attached: this process IS the server, so it dies with the caller's job tree by design.
    os.chdir(root)
    os.execvpe(python, argv, env)
    return 0


def cmd_watch(a) -> int:
    last_active = time.time()
    freed = False
    while True:
        if not listener_pid(a.port):
            print(json.dumps({"watch": "server gone", "at": time.strftime("%H:%M:%S")}))
            return 3
        state = queue_state(a.port)
        if state["running"] or state["pending"]:
            last_active = time.time()
            freed = False
        idle_min = (time.time() - last_active) / 60
        if not freed and idle_min >= a.free_after:
            http(base(a.port) + "/free", {"unload_models": True, "free_memory": True}, timeout=30)
            freed = True
            print(json.dumps({"watch": "freed vram", "idle_min": round(idle_min, 1), "vram": vram()}))
        if idle_min >= a.stop_after:
            print(json.dumps({"watch": "stopping after idle", "idle_min": round(idle_min, 1)}))
            a.force = False
            return cmd_stop(a)
        time.sleep(a.interval)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("action", choices=["status", "free", "start", "stop", "watch"])
    ap.add_argument("--port", type=int, default=8188)
    ap.add_argument("--comfy-root", default=r"C:\ComfyUI-aki-v3")
    ap.add_argument("--python", default="")
    ap.add_argument("--overlay", default="")
    ap.add_argument("--listen", default="127.0.0.1,192.168.0.30")
    ap.add_argument("--detach", action="store_true", help="only for start: outlive the caller")
    ap.add_argument("--no-assets", action="store_true", help="only for start: leave --enable-assets off")
    ap.add_argument("--force", action="store_true", help="only for stop: ignore a busy queue")
    ap.add_argument("--settle", type=float, default=6.0, help="seconds to wait after free before measuring")
    ap.add_argument("--interval", type=float, default=30.0)
    ap.add_argument("--free-after", type=float, default=10.0, help="idle minutes before unloading models")
    ap.add_argument("--stop-after", type=float, default=45.0, help="idle minutes before stopping")
    a = ap.parse_args()
    return {"status": cmd_status, "free": cmd_free, "start": cmd_start,
            "stop": cmd_stop, "watch": cmd_watch}[a.action](a)


if __name__ == "__main__":
    raise SystemExit(main())
