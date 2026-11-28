#!/usr/bin/env python3
"""Fetch and verify the pinned ComfyArt archive, then extract code-only files.

Network is used once. The archive hash in upstream.lock.json is authoritative:
a mismatch aborts before anything is extracted.
"""
import hashlib, json, pathlib, sys, tarfile, urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]
LOCK = json.loads((ROOT / "upstream.lock.json").read_text(encoding="utf-8"))
VENDOR = ROOT / "vendor"
SKIP_DIRS = ("docs/media/", "docs-site/images/")
SKIP_EXT = (".mp4", ".gif")


def sha256(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def download(target: pathlib.Path) -> None:
    if target.exists() and sha256(target) == LOCK["archiveSha256"]:
        print(f"archive present and verified: {target}")
        return
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_suffix(".part")
    print(f"downloading {LOCK['archive']}")
    with urllib.request.urlopen(LOCK["archive"], timeout=120) as r, tmp.open("wb") as out:
        while chunk := r.read(1 << 20):
            out.write(chunk)
    digest = sha256(tmp)
    if digest != LOCK["archiveSha256"]:
        tmp.unlink()
        sys.exit(f"sha256 mismatch: {digest} != {LOCK['archiveSha256']}")
    tmp.replace(target)


def keep(name: str) -> bool:
    rel = name.split("/", 1)[1] if "/" in name else name
    if not rel or rel.startswith("/") or ".." in rel.split("/"):
        return False
    if any(rel.startswith(d) for d in SKIP_DIRS):
        return False
    return not rel.lower().endswith(SKIP_EXT)


def extract(archive: pathlib.Path) -> pathlib.Path:
    out = VENDOR / f"ComfyArt@{LOCK['commit'][:8]}"
    if out.exists() and any(out.iterdir()):
        print(f"already extracted: {out}")
        return out
    prefix = LOCK["rootPrefix"]
    kept = 0
    with tarfile.open(archive) as tar:
        members = [m for m in tar.getmembers() if m.name.startswith(prefix + "/") and keep(m.name)]
        for m in members:
            if m.issym() or m.islnk():
                continue
            tar.extract(m, path=VENDOR, filter="data")
            kept += 1
    src = VENDOR / prefix
    if src != out:
        src.replace(out)
    print(f"extracted {kept} files -> {out}")
    return out


def main() -> None:
    archive = VENDOR / f"ComfyArt-{LOCK['commit'][:8]}.tgz"
    download(archive)
    out = extract(archive)
    receipt = {
        "repo": LOCK["repo"], "commit": LOCK["commit"], "version": LOCK["version"],
        "archive_sha256": LOCK["archiveSha256"], "source": str(out),
        "skipped": list(SKIP_DIRS), "note": "docs media excluded; dist/ and source kept",
    }
    (ROOT / "receipts").mkdir(exist_ok=True)
    (ROOT / "receipts" / "fetch.json").write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(receipt, indent=2))


if __name__ == "__main__":
    main()
