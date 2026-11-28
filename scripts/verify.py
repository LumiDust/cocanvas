#!/usr/bin/env python3
"""Read-only verification: server, canvas, slot assignments, skills, queue.

Exit 0 only when every check passes. Nothing here generates or mutates.
"""
import argparse, json, pathlib, sys, urllib.request

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from mcp import ComfyArt

EXPECT = {"generate": {"WB-Qwen2.1-Turbo-8step", "DSH-Qwen2.1-Turbo-8step-INT8"},
          "refVideo": {"WB-H3-Ref2VA-5s", "H3-Performance-5s-Turbo-Ref2VA"}}
SKILLS = ["WB H3 Ref2VA 提示词", "WB Qwen2.1 角色三视图"]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base-url", default="http://127.0.0.1:8188")
    ap.add_argument("--project", required=True)
    a = ap.parse_args()

    api = ComfyArt(a.base_url, a.project)
    checks, ok = {}, True

    info = api.call("server_info")
    checks["server"] = info
    ok &= info.get("app") == "ComfyArt"

    canvas = api.call("get_canvas")
    checks["shapes"] = len(canvas.get("shapes", []))

    feats = {f["id"]: f for f in api.call("custom_workflow", {"action": "list"})["features"]}
    checks["assigned"] = {k: feats.get(k, {}).get("assigned") for k in EXPECT}
    for feature, names in EXPECT.items():
        assigned = (feats.get(feature, {}).get("assigned") or "")
        if assigned.removesuffix(".json") not in names:
            ok = False
            checks[f"missing_{feature}"] = sorted(names)

    have = {s["name"] for s in api.call("skill", {"action": "list"})["skills"]}
    checks["skills_present"] = [s for s in SKILLS if s in have]
    if len(checks["skills_present"]) != len(SKILLS):
        ok = False

    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(a.base_url.rstrip("/") + "/queue", timeout=15) as r:
        queue = json.load(r)
    checks["queue"] = {"running": len(queue.get("queue_running", [])), "pending": len(queue.get("queue_pending", []))}

    print(json.dumps({"ok": bool(ok), "checks": checks}, ensure_ascii=False, indent=2))
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())