#!/usr/bin/env python3
"""Install this repo's workflows and skills into a running ComfyArt project.

--dry-run only validates (workflow check / skill list); nothing is written.
Mutating steps are check -> install for workflows, list -> save -> read-back for skills.
"""
import argparse, json, pathlib, re, sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from mcp import ComfyArt

ROOT = pathlib.Path(__file__).resolve().parents[1]
# feature -> one assigned file at a time, so "default" names the one that must end up assigned.
WORKFLOWS = [
    ("assets/workflows/qwen21-turbo-t2i.generate.json", "generate", "WB-Qwen2.1-Turbo-8step", True),
    ("assets/workflows/qwen21-character-3view.generate.json", "generate", "WB-Qwen2.1-Character-3view", False),
    ("assets/workflows/h3-ref2va-5s.refVideo.json", "refVideo", "WB-H3-Ref2VA-5s", True),
]
SKILLS = [
    ("assets/skills/h3-ref2va-prompt.md", "WB H3 Ref2VA 提示词"),
    ("assets/skills/qwen-character-sheet.md", "WB Qwen2.1 角色三视图"),
]
FM = re.compile(r"^---\r?\n[\s\S]*?\r?\n---\r?\n?")


def body(path: pathlib.Path) -> str:
    return FM.sub("", path.read_text(encoding="utf-8"), count=1).strip()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base-url", default="http://127.0.0.1:8188")
    ap.add_argument("--project", required=True, help="ComfyArt project id with an open tab")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--skip-workflows", action="store_true")
    ap.add_argument("--skip-skills", action="store_true")
    a = ap.parse_args()

    api = ComfyArt(a.base_url, a.project)
    receipt = {"project": a.project, "dry_run": a.dry_run, "workflows": [], "skills": [], "failures": []}

    if not a.skip_workflows:
        for rel, feature, name, is_default in WORKFLOWS:
            graph = json.loads((ROOT / rel).read_text(encoding="utf-8"))
            try:
                check = api.call("custom_workflow", {"action": "check", "feature": feature, "workflow": graph})
                row = {"asset": rel, "feature": feature, "check": check}
                if check.get("ok") and not check.get("errors") and not a.dry_run:
                    row["install"] = api.call("custom_workflow", {"action": "install", "feature": feature,
                                                                  "name": name, "workflow": graph})
                receipt["workflows"].append(row)
                if not is_default and not a.dry_run:
                    default_name = next(w[2] for w in WORKFLOWS if w[1] == feature and w[3])
                    api.call("custom_workflow", {"action": "assign", "feature": feature, "file": f"{default_name}.json"})
                    row["restored_default"] = f"{default_name}.json"
            except Exception as e:  # noqa: BLE001 - report, do not abort the batch
                receipt["failures"].append({"asset": rel, "error": str(e)[:400]})

    if not a.skip_skills:
        try:
            existing = {s["name"]: s for s in api.call("skill", {"action": "list"})["skills"]}
        except Exception as e:  # noqa: BLE001
            existing = {}
            receipt["failures"].append({"skill": "list", "error": str(e)[:400]})
        for rel, name in SKILLS:
            text = body(ROOT / rel)
            try:
                if name in existing:
                    same = api.call("skill", {"action": "read", "name": name}).get("instructions") == text
                    receipt["skills"].append({"asset": rel, "name": name, "present": True, "identical": same})
                    if not same:
                        receipt["failures"].append({"skill": name, "error": "exists with different body; not overwritten"})
                    continue
                if a.dry_run:
                    receipt["skills"].append({"asset": rel, "name": name, "present": False, "would_save": True})
                    continue
                api.call("skill", {"action": "save", "name": name, "instructions": text})
                identical = api.call("skill", {"action": "read", "name": name}).get("instructions") == text
                receipt["skills"].append({"asset": rel, "name": name, "saved": True, "readback_identical": identical})
                if not identical:
                    receipt["failures"].append({"skill": name, "error": "read-back differs"})
            except Exception as e:  # noqa: BLE001
                receipt["failures"].append({"skill": name, "error": str(e)[:400]})

    print(json.dumps(receipt, ensure_ascii=False, indent=2))
    return 1 if receipt["failures"] else 0


if __name__ == "__main__":
    raise SystemExit(main())