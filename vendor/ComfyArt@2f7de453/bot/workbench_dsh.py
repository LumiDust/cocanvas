"""ComfyArt Adapter for the already-mounted, full native DSH project Agent.

No CLI/profile launch, Web token discovery, native prompt copy or local-LLM fallback.
The connector dependency is the transport seam used by model-free Interface tests.
"""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import re
from typing import Any, Callable, Optional
from uuid import uuid4

from .providers import (AgentProvider, BotEvent, EmitFn, ProviderCaps,
                        ProviderStatus, TurnHandle, TurnRequest, TurnResult)

_VERSION = 1
_MAX_FRAME = 1024 * 1024
_PIPE = re.compile(r"^\\\\\.\\pipe\\dsh-comfyart-[a-f0-9]{24}$")


class WorkbenchBridgeError(RuntimeError):
    """A surfaced connection/protocol error, never a signal to switch providers."""


class _JsonlConnection:
    def __init__(self, *, file=None, reader=None, writer=None):
        self._file = file
        self._reader = reader
        self._writer = writer
        self._buffer = bytearray()
        self._lock = asyncio.Lock()
        self._closed = False

    async def send(self, request: dict) -> None:
        payload = (json.dumps(request, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf8")
        if len(payload) - 1 > _MAX_FRAME:
            raise WorkbenchBridgeError("DSH Bridge request exceeds the 1 MiB frame limit")
        async with self._lock:
            if self._file is not None:
                def write_all():
                    view = memoryview(payload)
                    while view:
                        count = self._file.write(view)
                        if not count:
                            raise WorkbenchBridgeError("DSH Bridge pipe closed during write")
                        view = view[count:]
                await asyncio.to_thread(write_all)
            else:
                self._writer.write(payload)
                await self._writer.drain()

    async def receive(self) -> Optional[dict]:
        while True:
            newline = self._buffer.find(b"\n")
            if newline >= 0:
                if newline > _MAX_FRAME:
                    raise WorkbenchBridgeError("DSH Bridge response exceeds the frame limit")
                line = bytes(self._buffer[:newline]).removesuffix(b"\r")
                del self._buffer[:newline + 1]
                if not line:
                    continue
                try:
                    event = json.loads(line.decode("utf8"))
                except (ValueError, UnicodeError) as exc:
                    raise WorkbenchBridgeError("DSH Bridge returned invalid UTF-8 JSONL") from exc
                if not isinstance(event, dict) or event.get("v") != _VERSION:
                    raise WorkbenchBridgeError("DSH Bridge protocol version mismatch")
                return event
            if len(self._buffer) > _MAX_FRAME:
                raise WorkbenchBridgeError("DSH Bridge response exceeds the frame limit")
            if self._file is not None:
                chunk = await asyncio.to_thread(self._file.read, 65536)
            else:
                chunk = await self._reader.read(65536)
            if not chunk:
                if self._buffer:
                    raise WorkbenchBridgeError("DSH Bridge connection ended inside a JSONL frame")
                return None
            self._buffer.extend(chunk)

    async def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        if self._file is not None:
            await asyncio.to_thread(self._file.close)
        else:
            self._writer.close()
            await self._writer.wait_closed()


async def _open_connection(descriptor: dict) -> _JsonlConnection:
    pipe = descriptor["pipe"]
    if os.name == "nt":
        if not _PIPE.fullmatch(pipe):
            raise WorkbenchBridgeError("Descriptor does not name a local Workbench pipe")
        # FileIO reads/writes can block on Windows pipes; they never run on aiohttp's loop.
        file = await asyncio.to_thread(open, pipe, "r+b", buffering=0)
        return _JsonlConnection(file=file)
    expected = Path(descriptor["workspace"]).resolve() / ".runtime"
    endpoint = Path(pipe)
    if not endpoint.is_absolute() or endpoint.parent.resolve() != expected:
        raise WorkbenchBridgeError("Descriptor does not name this workspace's local socket")
    reader, writer = await asyncio.open_unix_connection(pipe)
    return _JsonlConnection(reader=reader, writer=writer)


class WorkbenchDshProvider(AgentProvider):
    id = "dsh-workbench"
    label = "DSH完整项目助手"
    supports_branch = False

    def __init__(self, descriptor_path=None, *, connector=None):
        # descriptor_path is str/Path or a synchronous zero-argument setting callable.
        self._descriptor_path = descriptor_path
        self._connector = connector or _open_connection
        self._catalog: list[dict] = []
        self._active: dict[int, dict] = {}

    def capabilities(self) -> ProviderCaps:
        return ProviderCaps(stateful=True, tools="mcp", attachments=False, reference_context=True)

    def _read_descriptor(self) -> dict:
        source = self._descriptor_path() if callable(self._descriptor_path) else self._descriptor_path
        if not source:
            root = os.environ.get("COMFYART_WORKBENCH_ROOT")
            root_path = Path(root) if root else Path(__file__).resolve().parents[3]
            source = root_path / ".runtime" / "dsh-bridge.json"
        with Path(source).open("r", encoding="utf8") as file:
            text = file.read(65537)
        if len(text) > 65536:
            raise WorkbenchBridgeError("DSH Bridge descriptor exceeds its size limit")
        try:
            data = json.loads(text)
        except ValueError as exc:
            raise WorkbenchBridgeError("DSH Bridge descriptor is not JSON") from exc
        if (not isinstance(data, dict) or data.get("version") != _VERSION
                or not isinstance(data.get("pipe"), str)
                or not isinstance(data.get("workspace"), str)
                or not isinstance(data.get("preset"), str)
                or not isinstance(data.get("pid"), int) or data["pid"] <= 0
                or data.get("path", data.get("pipe")) != data.get("pipe")):
            raise WorkbenchBridgeError("DSH Bridge descriptor has an unsupported shape")
        if data["pipe"].startswith("\\\\") and not _PIPE.fullmatch(data["pipe"]):
            raise WorkbenchBridgeError("Descriptor must use a local same-user Workbench pipe")
        return data

    async def _connect(self):
        descriptor = await asyncio.to_thread(self._read_descriptor)
        return await self._connector(descriptor)

    async def _unary(self, op: str, **fields) -> dict:
        request = {"v": _VERSION, "id": str(uuid4()), "op": op, **fields}
        connection = None
        try:
            connection = await self._connect()
            await connection.send(request)
            event = await asyncio.wait_for(connection.receive(), timeout=10)
            if event is None:
                raise WorkbenchBridgeError("DSH Bridge disconnected before its response")
            if event.get("id") not in (request["id"], None):
                raise WorkbenchBridgeError("DSH Bridge response id mismatch")
            if event.get("event") == "error":
                raise WorkbenchBridgeError(str(event.get("code", "bridge_error")) + ": " + str(event.get("message", "DSH Bridge error")))
            if event.get("event") != op:
                raise WorkbenchBridgeError("DSH Bridge returned an unexpected event")
            return event
        finally:
            if connection is not None:
                await connection.close()

    async def probe(self) -> ProviderStatus:
        try:
            hello = await self._unary("hello")
            if hello.get("version") != _VERSION or not hello.get("capabilities", {}).get("nativeAgent"):
                raise WorkbenchBridgeError("Mounted Bridge does not expose the full native Agent Interface")
            caps = hello.get("capabilities", {})
            version = str(caps.get("version") or "bridge-v1")
            detail = "Connected to the resident native DSH project Bridge"
            if not caps.get("workspaces"):
                detail += "; workspace synchronization needs bridge-v2 (reload DSH manually)"
            if caps.get("sessionHistory") is False:
                detail += "; 原生历史读取尚未就绪（sessionHistory=false），工作区与归档能力单独检测"
            return ProviderStatus(available=True, version=version, logged_in=None, detail=detail)
        except (OSError, ValueError, WorkbenchBridgeError, asyncio.TimeoutError) as exc:
            return ProviderStatus(available=False, detail="DSH Bridge is not mounted or connected: " + str(exc))

    async def require_workspace_support(self) -> None:
        hello = await self._unary("hello")
        if not hello.get("capabilities", {}).get("workspaces"):
            raise WorkbenchBridgeError("当前 DSH 桥尚未加载工作区接口，请先手动重启 DSH 后重新检测；原会话保持不变。")

    async def native_skills(self, project_id: str, chat_id: str, mcp_endpoint: str,
                            resume_token: Optional[str] = None, workspace_path: str = "",
                            workspace_name: str = "") -> dict:
        fields = {"projectId": project_id, "chatId": chat_id, "mcpEndpoint": mcp_endpoint}
        if workspace_path:
            fields.update({"workspacePath": workspace_path, "workspaceName": workspace_name})
        if resume_token:
            fields["resume_token"] = resume_token
        return await self._unary("skills", **fields)

    async def session_state(self, project_id: str, chat_id: str) -> dict:
        return await self._unary("session_state", projectId=project_id, chatId=chat_id)

    async def native_history(self, project_id: str, chat_id: str) -> dict:
        return await self._unary("session_history", projectId=project_id, chatId=chat_id)

    async def set_archived(self, project_id: str, chat_id: str, archived: bool) -> dict:
        op = "archive" if archived else "unarchive"
        return await self._unary(op, projectId=project_id, chatId=chat_id)

    async def list_models(self) -> list[str]:
        response = await self._unary("models")
        rows = []
        for group in response.get("groups", []):
            for model in group.get("models", []):
                if not group.get("id") or not model.get("id"):
                    continue
                rows.append({"value": json.dumps([group["id"], model["id"]], ensure_ascii=False, separators=(",", ":")),
                             "label": str(model.get("name") or model["id"]),
                             "group": str(group["id"])})
        self._catalog = rows
        return [row["value"] for row in rows]

    def model_options(self) -> list[dict]:
        return [dict(row) for row in self._catalog]

    async def send(self, turn: TurnRequest, emit: EmitFn, handle: TurnHandle) -> TurnResult:
        project_id = getattr(turn, "project_id", "")
        if not project_id:
            return TurnResult(error="DSH Workbench requires the chat's project_id", resume_token=turn.resume_token)
        if turn.attachments:
            return TurnResult(error="DSH Workbench attachments require native DSH attachment admission", resume_token=turn.resume_token)
        request_id = getattr(turn, "request_id", "") or getattr(handle, "_workbench_request_id", "") or str(uuid4())
        handle._workbench_request_id = request_id
        request = {"v": _VERSION, "id": request_id, "op": "send",
                   "projectId": project_id, "chatId": turn.chat_id, "input": turn.user_text}
        if getattr(turn, "workspace_path", ""):
            request.update({"workspacePath": turn.workspace_path, "workspaceName": turn.workspace_name})
        if turn.resume_token:
            request["resume_token"] = turn.resume_token
        if turn.model:
            request["model"] = turn.model
        if turn.mcp_endpoint:
            request["mcpEndpoint"] = turn.mcp_endpoint
        context = getattr(turn, "context", None)
        if context is not None:
            request["context"] = context
        state = {"request": request, "sent": False, "cancelled": False}
        self._active[id(handle)] = state
        connection = None
        resume_token = turn.resume_token
        error = ""
        try:
            if handle.stop_requested:
                return TurnResult(resume_token=resume_token, aborted=True)
            connection = await self._connect()
            await connection.send(request)
            state["sent"] = True
            seen: set[int] = set()
            while True:
                event = await connection.receive()
                if event is None:
                    raise WorkbenchBridgeError("DSH Bridge connection closed before done; retry the same request_id to recover")
                if event.get("v") != _VERSION or event.get("id") not in (request_id, None):
                    raise WorkbenchBridgeError("DSH Bridge send response scope/id mismatch")
                seq = event.get("seq")
                if isinstance(seq, int):
                    if seq in seen:
                        continue
                    seen.add(seq)
                kind = event.get("event")
                if event.get("resume_token"):
                    resume_token = str(event["resume_token"])
                if kind == "accepted":
                    if handle.stop_requested and not state["cancelled"]:
                        await self.stop(handle)
                elif kind == "text_delta":
                    await emit(BotEvent(t="thinking" if event.get("channel") == "thinking" else "delta", text=str(event.get("text", ""))))
                elif kind == "tool_start":
                    tool_input = event.get("input")
                    await emit(BotEvent(t="tool_use", name=str(event.get("name", "")),
                                        input=tool_input if isinstance(tool_input, dict) else {"value": tool_input},
                                        id=str(event.get("callId", ""))))
                elif kind == "tool_result":
                    await emit(BotEvent(t="tool_result", name=str(event.get("name", "")),
                                        text=str(event.get("text", "")), id=str(event.get("callId", "")),
                                        is_error=event.get("is_error") is True))
                elif kind == "error":
                    error = str(event.get("code", "bridge_error")) + ": " + str(event.get("message", "DSH Bridge error"))
                    if not isinstance(seq, int):
                        return TurnResult(error=error, resume_token=resume_token, aborted=handle.stop_requested)
                elif kind == "done":
                    usage = event.get("usage")
                    return TurnResult(resume_token=resume_token, error=error or str(event.get("error") or ""),
                                      aborted=event.get("aborted") is True or handle.stop_requested,
                                      usage=usage if isinstance(usage, dict) else None)
                else:
                    raise WorkbenchBridgeError("DSH Bridge returned an unknown send event")
        except asyncio.CancelledError:
            await asyncio.shield(self.stop(handle))
            raise
        except (OSError, ValueError, WorkbenchBridgeError) as exc:
            return TurnResult(resume_token=resume_token, error=error or str(exc), aborted=handle.stop_requested)
        finally:
            self._active.pop(id(handle), None)
            if connection is not None:
                await connection.close()

    async def stop(self, handle: TurnHandle) -> None:
        handle.stop_requested = True
        state = self._active.get(id(handle))
        if not state or not state["sent"] or state["cancelled"]:
            return
        request = state["request"]
        try:
            await self._unary("cancel", projectId=request["projectId"], chatId=request["chatId"], requestId=request["id"])
            state["cancelled"] = True
        except WorkbenchBridgeError as exc:
            # A stop racing initial Agent composition is re-sent after accepted.
            if "request_not_owned" not in str(exc):
                raise
