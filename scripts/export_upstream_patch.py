#!/usr/bin/env python3
"""Export source/test edits against the hash-verified upstream; never include generated media or private state."""
import difflib
import hashlib
import json
from pathlib import Path
import tarfile
ROOT = Path(__file__).resolve().parents[1]
SKIP = {'node_modules', 'dist', '__pycache__', '.git', '.runtime', '.pytest_cache'}
def keep(name):
    parts = Path(name).parts
    return not any(p in SKIP for p in parts) and not name.startswith(('docs/media/', 'docs-site/images/')) and not name.lower().endswith(('.mp4', '.gif', '.png', '.jpg', '.woff', '.woff2', '.pyc'))
def main():
    lock = json.loads((ROOT / 'upstream.lock.json').read_text(encoding='utf-8'))
    archive = ROOT / 'vendor' / ('ComfyArt-' + lock['commit'][:8] + '.tgz')
    if hashlib.sha256(archive.read_bytes()).hexdigest() != lock['archiveSha256']:
        raise RuntimeError('Upstream archive checksum mismatch')
    source = ROOT / 'vendor' / ('ComfyArt@' + lock['commit'][:8])
    prefix = lock['rootPrefix'] + '/'
    original = {}
    with tarfile.open(archive, 'r:gz') as tar:
        for entry in tar:
            if entry.isfile() and entry.name.startswith(prefix):
                name = entry.name[len(prefix):]
                if keep(name):
                    original[name] = tar.extractfile(entry).read()
    current = {p.relative_to(source).as_posix(): p.read_bytes() for p in source.rglob('*') if p.is_file() and keep(p.relative_to(source).as_posix())}
    lines, changed = [], []
    for name in sorted(original.keys() | current.keys()):
        old, new = original.get(name, b''), current.get(name, b'')
        if old == new:
            continue
        try:
            before, after = old.decode('utf-8'), new.decode('utf-8')
        except UnicodeDecodeError:
            raise RuntimeError('Unexpected binary source edit: ' + name)
        changed.append(name)
        diff = difflib.unified_diff(before.splitlines(keepends=True), after.splitlines(keepends=True),
            fromfile='a/' + name if name in original else '/dev/null', tofile='b/' + name if name in current else '/dev/null')
        for line in diff:
            if line.endswith('\n'):
                lines.append(line)
            else:
                lines.extend([line + '\n', '\\ No newline at end of file\n'])
    out = ROOT / 'patches' / '0002-unified-dsh-workbench.patch'
    out.write_text(''.join(lines), encoding='utf-8', newline='\n')
    print(json.dumps({'patch': str(out), 'changed_files': changed, 'bytes': out.stat().st_size}, ensure_ascii=True, indent=2))
if __name__ == '__main__':
    main()
