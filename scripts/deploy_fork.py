#!/usr/bin/env python3
"""Plan/apply/roll back only the ComfyArt plugin code. User data and models stay outside the swap."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import sys
from datetime import datetime, timezone
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
SKIP = {'node_modules', '__pycache__', '.git', '.pytest_cache', 'tests'}
def files(root):
    return sorted(p for p in root.rglob('*') if p.is_file() and not any(x in SKIP for x in p.relative_to(root).parts) and p.suffix != '.pyc')
def digest(root):
    h = hashlib.sha256()
    for p in files(root):
        h.update(p.relative_to(root).as_posix().encode()); h.update(b'\0'); h.update(hashlib.sha256(p.read_bytes()).digest())
    return h.hexdigest()
def port_open(port):
    with socket.socket() as s:
        s.settimeout(1)
        return s.connect_ex(('127.0.0.1', port)) == 0
def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    os.replace(tmp, path)
def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--comfy-root', default='C:/ComfyUI-aki-v3')
    ap.add_argument('--port', type=int, default=8188)
    ap.add_argument('--apply', action='store_true', help='default only plans; service must be stopped to apply')
    ap.add_argument('--rollback', type=Path)
    a = ap.parse_args()
    target = (Path(a.comfy_root) / 'ComfyUI' / 'custom_nodes' / 'ComfyArt').absolute()
    if target.is_symlink():
        raise RuntimeError('The installed plugin is a link; inspect ownership before replacing it')
    if a.rollback:
        receipt = json.loads(a.rollback.read_text(encoding='utf-8'))
        backup = Path(receipt['backup'])
        if Path(receipt['target']).absolute() != target or backup.parent != target.parent or not backup.name.endswith('.disabled'):
            raise RuntimeError('Rollback receipt does not belong to this plugin')
        if port_open(a.port):
            raise RuntimeError('Stop the ComfyUI service before rollback')
        if not backup.is_dir():
            raise RuntimeError('Original backup is missing')
        if target.exists() and digest(target) != receipt['source_digest']:
            raise RuntimeError('Installed code changed after deployment; preserve it before rollback')
        retired = target.parent / ('ComfyArt.retired-' + uuid4().hex[:10] + '.disabled')
        if target.exists():
            os.replace(target, retired)
        os.replace(backup, target)
        receipt.update(status='rolled_back', retired=str(retired))
        save(a.rollback, receipt)
        print(json.dumps({'status': 'rolled_back', 'target': str(target)}, ensure_ascii=True))
        return 0
    lock = json.loads((ROOT / 'upstream.lock.json').read_text(encoding='utf-8'))
    source = ROOT / 'vendor' / ('ComfyArt@' + lock['commit'][:8])
    required = ('__init__.py', 'api/providers.py', 'bot/workbench_dsh.py', 'dist/index.html')
    for name in required:
        if not (source / name).is_file():
            raise RuntimeError('Build input missing: ' + name)
    if not (source / 'licenses' / 'tldraw-LICENSE.md').is_file():
        raise RuntimeError('The upstream license inventory must remain intact')
    before = digest(target) if target.is_dir() else None
    after = digest(source)
    plan = {'target': str(target), 'source': str(source), 'source_digest': after,
            'previous_digest': before, 'files': len(files(source)), 'running': port_open(a.port),
            'user_data_unchanged': True, 'models_unchanged': True, 'detached_process': False}
    if not a.apply:
        print(json.dumps({'status': 'plan', **plan}, ensure_ascii=True, indent=2)); return 0
    if plan['running']:
        raise RuntimeError('Stop the ComfyUI service before applying plugin code')
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ') + '-' + uuid4().hex[:6]
    stage = target.parent / ('ComfyArt.stage-' + stamp + '.disabled')
    backup = target.parent / ('ComfyArt.before-workbench-' + stamp + '.disabled')
    receipt_path = ROOT / 'receipts' / ('deploy-' + stamp + '.json')
    receipt = {**plan, 'backup': str(backup), 'upstream_commit': lock['commit'], 'status': 'preparing'}
    save(receipt_path, receipt)
    try:
        shutil.copytree(source, stage, ignore=shutil.ignore_patterns(*SKIP, '*.pyc'))
        if digest(stage) != after:
            raise RuntimeError('Staged code digest differs from the built source')
        if target.exists():
            os.replace(target, backup)
        try:
            os.replace(stage, target)
        except Exception:
            if backup.exists() and not target.exists():
                os.replace(backup, target)
            raise
        receipt['status'] = 'applied'; save(receipt_path, receipt)
    except Exception:
        receipt['status'] = 'failed'; save(receipt_path, receipt)
        if stage.exists():
            shutil.rmtree(stage)
        raise
    print(json.dumps({'status': 'applied', 'receipt': str(receipt_path), 'backup': str(backup), 'files': plan['files']}, ensure_ascii=True))
    return 0
if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except Exception as e:
        print(json.dumps({'status': 'error', 'error': str(e)}, ensure_ascii=True), file=sys.stderr)
        raise SystemExit(2)
