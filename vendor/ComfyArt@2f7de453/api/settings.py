import ipaddress
from contextvars import ContextVar
from typing import Optional

from aiohttp import web

from ._common import app_path, error, json_body, read_json, routes, write_json

SETTINGS_SPEC: dict[str, object] = {
    "enable-mcp": False,
    "enable-bot": False,
    "bot-provider": "",
    "bot-model-claude-code": "",
    "bot-model-codex": "",
    "bot-model-qwen-code": "",
    "bot-model-deepseek-harness": "",
    "bot-model-dsh-workbench": "",
    "bot-dsh-bridge-descriptor": "",
    "bot-hermes-ssh-host": "",
    "bot-hermes-profile": "comfyart",
    "bot-model-hermes": "",
    "bot-local-llm-url": "",
    "bot-model-local-llm": "",
    "bot-enable-comfy-mcp": False,
    "bot-comfy-mcp-command": "",
    "ocr-engine": "local",
    "generation-backend": "local",
    "generation-target": "auto",
    "memory-enabled": True,
    "proactive-memory": False,
    "proactive-skills": False,
    "proactive-review": False,
    "proactive-daily": 5,
}

CHOICES: dict[str, tuple[str, ...]] = {"ocr-engine": ("local", "agent"), "generation-backend": ("local", "cloud")}

LOCAL_ONLY = ("enable-mcp", "enable-bot", "bot-enable-comfy-mcp", "bot-comfy-mcp-command", "bot-hermes-ssh-host", "bot-dsh-bridge-descriptor")


def _file() -> str:
    return app_path("settings.json")


DRAFT_SETTINGS: ContextVar[Optional[dict]] = ContextVar("comfyart_draft_settings", default=None)


def all_settings() -> dict:
    saved = read_json(_file(), {})
    values = {k: saved.get(k, default) for k, default in SETTINGS_SPEC.items()}
    draft = DRAFT_SETTINGS.get()
    if draft:
        values.update({k: value for k, value in draft.items() if k in SETTINGS_SPEC})
    return values


def get_setting(key: str):
    draft = DRAFT_SETTINGS.get()
    if draft and key in draft:
        return draft[key]
    return all_settings()[key]


def validate_draft(values: dict) -> None:
    """Reject the same shapes PUT /settings would reject, before any probe runs."""
    unknown = [key for key in values if key not in SETTINGS_SPEC]
    if unknown:
        raise ValueError("unknown settings: " + ", ".join(unknown))
    for key, value in values.items():
        if type(value) is not type(SETTINGS_SPEC[key]):
            raise ValueError(key + " must be a " + type(SETTINGS_SPEC[key]).__name__)
        if key in CHOICES and value not in CHOICES[key]:
            raise ValueError(key + " must be one of " + ", ".join(CHOICES[key]))


def local_only_error(request: web.Request, values: dict, current: dict) -> Optional[web.Response]:
    """Keep descriptor/command/activation drafts under the original settings rule."""
    if not ipaddress.ip_address(request.remote).is_loopback:
        blocked = [key for key in LOCAL_ONLY if key in values and values[key] != current[key]]
        if blocked:
            return error(", ".join(blocked) +
                         " can only be changed from the machine running ComfyUI", 403)
    return None


def mcp_enabled() -> bool:
    return bool(get_setting("enable-mcp"))


def bot_enabled() -> bool:
    return mcp_enabled() and bool(get_setting("enable-bot"))


def bot_disabled() -> web.Response:
    return error("the ComfyArt Agent is off: turn on MCP and the Agent in Agent settings", 403)


@routes.get("/comfyart/settings")
async def get_settings(_request: web.Request) -> web.Response:
    return web.json_response(all_settings())


@routes.put("/comfyart/settings")
async def put_settings(request: web.Request) -> web.Response:
    body = await json_body(request)
    try:
        validate_draft(body)
    except ValueError as exc:
        return error(str(exc), 400)
    current = all_settings()
    blocked = local_only_error(request, body, current)
    if blocked is not None:
        return blocked
    current.update(body)
    write_json(_file(), current)
    return web.json_response(current)
