"""Exercise the actual python -m cocanvas process with an unreachable backend.

Starts and stops only CoCanvas. No ComfyUI, DSH, agent session, browser or model is
started. The temporary data directory survives the tested CoCanvas restart.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile

import aiohttp


async def smoke(port):
    repo = Path(__file__).resolve().parents[1]
    with socket.socket() as unavailable:
        unavailable.bind(("127.0.0.1", 0))
        backend = f"http://127.0.0.1:{unavailable.getsockname()[1]}"
    logs, checks = [], {}
    with tempfile.TemporaryDirectory(prefix="cocanvas-cli-smoke-") as directory:
        command = [sys.executable, "-m", "cocanvas", "--host", "127.0.0.1", "--port", str(port),
                   "--comfy-url", backend, "--data-dir", str(Path(directory) / "data"), "--log-level", "WARNING"]
        base = f"http://127.0.0.1:{port}"
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=15)) as session:
            for generation in (1, 2):
                process = subprocess.Popen(command, cwd=repo, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                    text=True, encoding="utf-8", env={**os.environ, "PYTHONUTF8": "1"})
                try:
                    for attempt in range(100):
                        if process.poll() is not None:
                            raise RuntimeError("CoCanvas exited before readiness: " + process.communicate()[0])
                        try:
                            async with session.get(base + "/health") as response:
                                if response.status == 200:
                                    health = await response.json()
                                    break
                        except (aiohttp.ClientError, asyncio.TimeoutError):
                            pass
                        await asyncio.sleep(0.1)
                    else:
                        raise RuntimeError("CoCanvas did not become ready within 10 seconds")
                    checks[f"boot_{generation}"] = health["mode"]
                    assert health["agents_auto_start"] is False
                    if generation == 1:
                        async with session.get(base + "/comfyart/") as response:
                            assert response.status == 200, await response.text()
                            assert "<html" in (await response.text()).lower()
                            checks["frontend"] = response.status
                        async with session.put(base + "/api/comfyart/projects/smoke", json={"name": "offline smoke", "snapshot": {"document": {"store": {"shape:smoke": {"x": 41}}}}, "covers": []}) as response:
                            assert response.status == 200, await response.text()
                            checks["project_save"] = response.status
                        async with session.post(base + "/api/userdata/comfyart%2Fcli.json?overwrite=true", data='{"offline":true}') as response:
                            assert response.status == 200, await response.text()
                            checks["userdata_save"] = response.status
                        async with session.post(base + "/api/prompt", json={"prompt": {}}) as response:
                            result = await response.json()
                            assert response.status == 503 and result["submitted"] is False
                            checks["offline_generation"] = {"status": response.status, "submitted": result["submitted"], "manual_start_required": result["manual_start_required"]}
                        async with session.get(base + "/api/ws") as response:
                            assert response.status == 503
                            checks["offline_generation_ws"] = response.status
                        async with session.get(base + "/api/comfyart/workbench/state?project=smoke") as response:
                            state = await response.json()
                            assert response.status == 200 and state["backend"]["reachable"] is False
                            checks["workbench"] = {"status": response.status, "reachable": state["backend"]["reachable"]}
                    else:
                        async with session.get(base + "/api/comfyart/projects/smoke") as response:
                            restored = await response.json()
                            assert restored["document"]["store"]["shape:smoke"]["x"] == 41
                            checks["project_restore_after_process_restart"] = response.status
                        async with session.get(base + "/api/comfyart/userdata/comfyart%2Fcli.json") as response:
                            assert await response.json(content_type=None) == {"offline": True}
                            checks["userdata_restore_after_process_restart"] = response.status
                finally:
                    if process.poll() is None:
                        process.terminate()
                    try:
                        output, _ = await asyncio.to_thread(process.communicate, timeout=10)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        output, _ = await asyncio.to_thread(process.communicate)
                    logs.append(output[-3000:])
        return {"python": sys.executable, "command": command, "backend": backend, "checks": checks, "processes_stopped": True, "startup_log_tail": logs}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8191)
    args = parser.parse_args()
    print(json.dumps(asyncio.run(smoke(args.port)), ensure_ascii=True, indent=2))


if __name__ == "__main__":
    main()
