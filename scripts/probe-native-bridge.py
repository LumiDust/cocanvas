#!/usr/bin/env python3
"""Read-only Bridge Provider probe; no ComfyUI package init and no model turns."""
import argparse
import asyncio
from dataclasses import asdict
import importlib.util
import json
from pathlib import Path
import sys
import types

ROOT = Path(__file__).resolve().parents[1]
BOT = ROOT / 'vendor' / 'ComfyArt@2f7de453' / 'bot'

def load_provider():
    name = '_comfyart_native_probe_bot'
    package = types.ModuleType(name)
    package.__path__ = [str(BOT)]
    sys.modules[name] = package
    for child in ('providers', 'workbench_dsh'):
        spec = importlib.util.spec_from_file_location(name + '.' + child, BOT / (child + '.py'))
        module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = module
        spec.loader.exec_module(module)
    return module.WorkbenchDshProvider

async def probe(args):
    provider = load_provider()(descriptor_path=args.descriptor)
    status = await provider.probe()
    result = {'ok':status.available,'status':asdict(status),'modelRequests':0,'dshProcessesStarted':0}
    if status.available and args.models:
        result['models'] = await provider.list_models()
        result['modelOptions'] = provider.model_options()
    return result

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--descriptor')
    parser.add_argument('--models', action='store_true')
    parser.add_argument('--compile-only', action='store_true')
    args = parser.parse_args()
    if args.compile_only:
        targets = [BOT / 'workbench_dsh.py', ROOT / 'tests' / 'test_workbench_dsh.py', Path(__file__).resolve()]
        for target in targets:
            compile(target.read_text(encoding='utf8'), str(target), 'exec')
        result = {'ok':True,'compiled':len(targets),'pycacheWritten':False,'modelRequests':0}
    else:
        result = asyncio.run(probe(args))
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result['ok'] else 1

if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except (OSError, ValueError, RuntimeError) as error:
        print(json.dumps({'ok':False,'error':str(error)}, ensure_ascii=False), file=sys.stderr)
        raise SystemExit(1)
