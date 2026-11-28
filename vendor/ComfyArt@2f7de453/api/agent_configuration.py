"""Read-only Agent configuration facts shared by the original settings and canvas.

Detection is independent of saved activation. Only probe/catalog methods run here;
collecting configuration never sends a turn, creates an Agent session, or writes a
draft setting. Draft values live in a ContextVar for the duration of one request.
"""
from __future__ import annotations

import asyncio
from copy import copy

from ..bot import agents as cli_detection
from ..bot.providers import ProviderStatus, list_providers
from .settings import DRAFT_SETTINGS, all_settings, validate_draft

DEFAULT_PROVIDER = "dsh-workbench"
MODEL_SETTING = "bot-model-{}"
PENDING_PROVIDERS = {"codex": "codex", "claude-code": "claude"}


async def _pending_cli(provider_id: str, row: dict) -> dict:
    """An installed CLI stays a detection fact, never an available chat transport."""
    detected = await asyncio.to_thread(cli_detection._probe_cli, PENDING_PROVIDERS[provider_id])
    row.update({
        "installed": detected["installed"],
        "chat_supported": False,
        "available": False,
        "probe": "pending_adapter",
        "version": detected["version"],
        "detail": detected["detail"],
        "models": [],
    })
    row.pop("model_options", None)
    return row


async def _provider_rows() -> list[dict]:
    rows = []
    for registered in list_providers():
        # Probe/catalog caches belong to this observation, not a concurrent draft or turn.
        provider = copy(registered)
        if provider.id in PENDING_PROVIDERS:
            row = {"id": provider.id, "label": provider.label, "kind": "cli",
                   "command": PENDING_PROVIDERS[provider.id], "logged_in": None,
                   "stateful": False, "attachments": False, "reference_context": False,
                   "branch": False}
            rows.append(await _pending_cli(provider.id, row))
            continue
        try:
            status = await provider.probe()
        except Exception as exc:
            status = ProviderStatus(available=False, detail="probe failed: " + str(exc))
        caps = provider.capabilities()
        chat_supported = all(callable(getattr(provider, name, None)) for name in ("send", "stop"))
        row = {
            "id": provider.id,
            "label": provider.label,
            "available": bool(status.available) and chat_supported,
            "version": status.version,
            "logged_in": status.logged_in,
            "detail": status.detail,
            "stateful": caps.stateful,
            "attachments": caps.attachments,
            "reference_context": caps.reference_context,
            "branch": provider.supports_branch,
            "installed": True,
            "chat_supported": chat_supported,
            "probe": "ready" if status.available else "unavailable",
            "models": [],
        }
        try:
            row["models"] = await provider.list_models()
            options = provider.model_options()
            if options:
                row["model_options"] = options
        except Exception as exc:
            row["model_diagnostic"] = "model catalog unavailable: " + str(exc)
        rows.append(row)
    return rows


def _choices(row: dict) -> list[str]:
    values = [option.get("value") for option in row.get("model_options") or []]
    return [str(value) for value in values if value] or list(row.get("models") or [])


def _validate_model(values: dict, rows: list[dict], selected: str) -> list[dict]:
    diagnostics = []
    for row in rows:
        key = MODEL_SETTING.format(row["id"])
        if key not in values:
            continue
        saved = str(values[key] or "").strip()
        choices = _choices(row)
        if saved and choices and saved not in choices:
            diagnostics.append({
                "setting": key, "provider": row["id"], "code": "stale_model",
                "message": "The saved " + row["label"] + " model is no longer offered. Pick a model again.",
            })
        elif row["id"] == selected and row["available"] and not choices:
            diagnostics.append({
                "setting": key, "provider": row["id"], "code": "model_catalog_empty",
                "message": "No model catalog is available for " + row["label"] + " yet.",
            })
    return diagnostics


async def _collect(values: dict) -> dict:
    rows = await _provider_rows()
    # An offline bridge is a fact, not permission to switch runtimes or models.
    default_agent = next((row["id"] for row in rows
                          if row["id"] == DEFAULT_PROVIDER and row["available"]), "")
    selected = str(values["bot-provider"] or "").strip() or DEFAULT_PROVIDER
    selected_row = next((row for row in rows if row["id"] == selected), None)
    connected = bool(selected_row and selected_row["available"])
    agent_enabled = bool(values["enable-bot"])
    mcp_enabled = bool(values["enable-mcp"])
    enabled = agent_enabled and mcp_enabled
    diagnostics = _validate_model(values, rows, selected)
    if selected and selected_row is None:
        diagnostics.append({"setting": "bot-provider", "provider": selected, "code": "unknown_provider",
                            "message": "The selected provider is not registered on this machine."})
    elif selected and not connected:
        detail = str(selected_row.get("detail") or "The selected provider is not connected.")
        diagnostics.append({"setting": "bot-provider", "provider": selected, "code": "provider_unavailable",
                            "message": detail[:240]})
    if selected == "local-llm" and not str(values["bot-local-llm-url"] or "").strip():
        diagnostics.append({"setting": "bot-local-llm-url", "provider": selected, "code": "local_llm_endpoint_missing",
                            "message": "Local LLM needs an endpoint URL before it can answer."})
    model_ready = not any(item["provider"] == selected and item["code"] in {
        "stale_model", "model_catalog_empty", "local_llm_endpoint_missing"} for item in diagnostics)
    return {
        "providers": rows,
        "settings": values,
        "enabled": enabled,
        "agent_enabled": agent_enabled,
        "mcp_enabled": mcp_enabled,
        "connection_ready": connected,
        "agent_ready": bool(enabled and connected and model_ready),
        "selected_provider": selected,
        "default_agent": default_agent,
        "diagnostics": diagnostics,
    }


async def _observe(values: dict) -> dict:
    token = DRAFT_SETTINGS.set(dict(values))
    try:
        return await _collect(values)
    finally:
        DRAFT_SETTINGS.reset(token)


async def collect_agent_configuration() -> dict:
    return await _observe(all_settings())


async def probe_agent_configuration(draft: dict) -> dict:
    """Probe one validated draft without persisting it or touching Agent state."""
    validate_draft(draft)
    values = dict(all_settings())
    values.update(draft)
    return await _observe(values)
