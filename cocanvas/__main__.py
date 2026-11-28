"""Run with: python -m cocanvas --host 127.0.0.1 --port 8190."""
from __future__ import annotations

import argparse
import logging

from aiohttp import web

from .app import create_app


def main(argv=None):
    parser = argparse.ArgumentParser(prog="cocanvas", description="共绘 CoCanvas 独立工作台；离线使用画布和项目，手动连接 ComfyUI/DSH。")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8190)
    parser.add_argument("--comfy-url", default="http://127.0.0.1:8188")
    parser.add_argument("--data-dir", default=None)
    parser.add_argument("--vendor-dir", default=None)
    parser.add_argument("--dist-dir", default=None)
    parser.add_argument("--max-upload-mb", type=int, default=128)
    parser.add_argument("--log-level", choices=("DEBUG", "INFO", "WARNING", "ERROR"), default="INFO")
    args = parser.parse_args(argv)
    if not 1 <= args.port <= 65535:
        parser.error("--port must be between 1 and 65535")
    logging.basicConfig(level=getattr(logging, args.log_level))
    try:
        app = create_app(data_dir=args.data_dir, comfy_url=args.comfy_url, port=args.port,
            vendor_dir=args.vendor_dir, dist_dir=args.dist_dir, max_upload_mb=args.max_upload_mb)
    except (ValueError, ImportError) as exc:
        parser.error(str(exc))
    print(f"共绘 CoCanvas: http://{args.host}:{args.port}/comfyart/", flush=True)
    print("画布和项目独立存储。ComfyUI / DSH 离线时请手动启动；本程序不拉起智能体。", flush=True)
    web.run_app(app, host=args.host, port=args.port)


if __name__ == "__main__":
    main()
