# DSH Workbench Bridge — JSONL v1

## Module / Interface

[host.mjs](<E:/dsh/workspace/comfyart-workbench/bridge/host.mjs>) is a Cordis namespace plugin (`name`, `inject`, `apply`). It runs **inside the existing DSH Host**, never boots a second Host and never reads BrowserAuth, cookies, credentials or system prompt. Config: `workspace` (absolute repo root), `desktopRuntimeRoot` (installed DSH root containing `node_modules`), optional `preset` (an existing complete preset; omitted follows `agentPresets.defaultId`).

Startup derives a local pipe name from current user + normalized repo path and publishes the non-secret descriptor at `REPO/.runtime/dsh-bridge.json`: `{version:1,pipe,path,pid,workspace,preset}`. Windows uses `\\.\pipe\dsh-comfyart-HASH` and `readableAll:false,writableAll:false`. No TCP listener. Disposal closes its sockets/server and cancels/drains/disposes only AgentHandles the Module created.

## Session placement and history hygiene

Canvas chats are real DSH Sessions, so they show up in the app's history unless handled. Two measures:

- every Session is created with `meta.cwd = <workspace>/.workbench-sessions` (override with config `sessionCwd`), so they group apart from project chats instead of mixing into the default workspace;
- when the Bridge itself tears down (`dispose`, i.e. DSH exit/reload) it archives the Sessions it owns through `workspaceRegistry.archiveSession(sessionId,{stopActivity:true})` when that service is available and `archiveOnClose` is not `false`; `resume` unarchives a Session first, so reopening an old canvas chat still works.

Archiving is best effort: a missing service or a refused call never blocks the Host.

## Requests

One UTF-8 JSON object per LF (CRLF accepted), at most 1 MiB per frame; fragmented reads and several frames per read are supported.

```json
{"v":1,"id":"stable-action-id","op":"send","projectId":"P1","chatId":"C1","input":"Refine this card","context":{"cardId":"K1"},"model":{"provider":"ROUTE","model":"MODEL"},"mcpEndpoint":"http://127.0.0.1:8188/comfyart/mcp?bot_chat=C1","resume_token":"OPAQUE"}
```

Ops: `hello`, `status`, `models`, `skills`, `send`, `cancel`. All use `v:1,id,op`. `send` and `skills` require projectId/chatId. `cancel` additionally uses `requestId` for an already-owned send, and projectId/chatId must match it. `status` only exposes this Module's records (optionally filter projectId/chatId), never enumerates native Host sessions.

`model` may also be the model-menu JSON string `[provider,model]`. Empty/omitted model preserves the Agent's original live default or recorded selection. Models come solely from `ctx.llm.listProviders/listModels`; no API-key inspection. Input/context are ordinary user content, never system sections. Attachments are not silently admitted as arbitrary native paths.

MCP is mounted after the original preset, via the official `dsh-mcp-client` namespace under scoped `serverName=workbench`. Default URL: `http://127.0.0.1:8188/comfyart/mcp?project=PID`. If mcpEndpoint is supplied it must be exactly loopback 127.0.0.1:8188, path `/comfyart/mcp`, without userinfo/fragment; only project/bot_chat query keys are allowed, present project must equal PID and present bot_chat must equal CID. This preserves BotChat `ask` approval. The official supervisor has explicit finite reconnect `{enabled:true,initialDelayMs:500,maxDelayMs:10000,maxAttempts:100}`; initial discovery is awaited and `failOnStartupError:true`. A chat's binding stays fixed for its Agent lifecycle; provide the intended endpoint on its first `skills`/`send` request.

## Events

Every response has `v:1,id,event`. Unary ops return `hello/status/models/skills/cancel`, or `error`. A send has monotonically increasing `seq` and emits:

- `accepted`: `sessionId,resume_token`, queue state. Receipt means queued, not completed; the early token also survives a later connection loss.
- `text_delta`: `text`, `channel` (`text`/`thinking`), native attemptId/revision/index where available.
- `tool_start`: `callId,name,input` (parsed JSON or raw argument text).
- `tool_result`: `callId,name,text,is_error`; only this owned Session's result.
- `error`: stable `code,message`; no stack, system/message, request/header, prompt assembly, replay state or model configuration dump.
- `done`: `sessionId,resume_token,usage,aborted,error?`.

On connection loss the turn remains owned and running. Reconnect with the **same id and same action payload** to replay its journal, never enqueue it twice. `resume_token` is validated recovery metadata, not part of action identity. Reusing an id with different scope/payload fails `request_id_conflict`. Replay has an explicit bounded journal and returns `replay_unavailable` if exceeded; even then the id is never executed again. Dedupe is Bridge-process lifetime, not a cross-process exactly-once claim. Busy sends serialize per project+chat; unrelated scopes run independently. Cancel only aborts the specified active request, or removes that request from the Bridge queue; it never cancels another chat or native Desktop Agent.

`resume_token` binds namespace/project/chat/session/preset. Live reconnect reuses the held AgentHandle. After Module disposal/reload, an explicit matching token uses native `ctx.agents.resume` and validates the persisted Session's cwd/preset before composition. Tokens never authorize adopting an arbitrary Desktop session. Persisted resume requires the Host's normal session persistence. Without a token this Module creates a fresh project-owned identity; no Desktop history is imported.

## Exact native seam

Installed 0.2.2-rc.5 source verified: `agentPresets.resolve(id?)`; `agents.create({sessionId,meta:{cwd,agentPreset},agentOptions,setup})`; `agents.resume({resumeSessionId,agentOptions,setup})`; `AgentHandle={agent,dispose():Promise<void>}`. Setup calls `installModelSelection(agentCtx)`, `await agentPresets.mount(agentCtx,id)` (its private retain/effect handles revision lifetime), then `await agentCtx.plugin(mcpNamespace,config)`. `agent.followup(createUserMessage({content,source:{kind:'user'}}))`; `agent.whenIdle()`; `agent.cancel({kind:'user'},{keepInbox:true})`. Event sources are scoped `agent/assistant-stream`, `agent/error`, and `session/event`, always checked by exact Agent/Session object identity. Native prompt, Skills, FS and agent-instructions are not replaced or disabled.

## Integration state

This file specifies the implementation Interface; deployment is parent-owned. Native Agent lifecycle/interface tests are mock-backed and execute no model/GPU. The actual Windows named pipe, fragmented/coalesced UTF-8 framing, atomic descriptor and Python-to-Node hello/models roundtrip were also exercised with a fake native registry; these read-only requests created zero Agents. The installed official module exports and immutable user-message constructor passed a pure import self-test. None of this establishes the existing Host's live preset/tool availability, MCP server reachability or cross-account Windows pipe ACL behavior. A first load needs an explicit Host profile insert at its top level (not inside an Agent preset), configured installed runtime root, existing complete preset, native persistence for cold resume, and the project MCP endpoint. No running Host/profile is edited by this work.

## Minimal Host profile insert (parent integration only)

The existing selected **default** is `agentPresets.defaultId` (includes `selectedDefault`). Omit `preset` to resolve that native default on each newly-created chat. If the selected Desktop chat uses a non-default existing preset, pass that known preset ID explicitly; this Module never reads/adopts that chat or copies its system prompt. Each project's model follows Host live defaults until its own native model selection is recorded.

```yaml
- insert:
    - id: comfyart-workbench-bridge
      name: 'file:///E:/dsh/workspace/comfyart-workbench/bridge/host.mjs'
      config:
        workspace: 'E:/dsh/workspace/comfyart-workbench'
        desktopRuntimeRoot: 'E:/dsh/desktop/resources/app/dsh'
        # preset: EXISTING_COMPLETE_PRESET_ID
```

Host startup is bounded at 15000 ms. Invalid runtime/workspace configuration, official-module import failure, or a pipe/listen/publication error is contained in this Module: `apply` logs `comfyart-workbench-bridge startup failed: CODE: MESSAGE`, starts owned cleanup and returns rather than rejecting the Host load. A late initialization still converges to cleanup; another instance's occupied pipe and descriptor are untouched. A missing descriptor then produces a visible unavailable Provider, not a second process or model fallback.

Exports: `name='comfyart-workbench-bridge'`, `inject=['agents','agentPresets','agentDefaultModel','llm']`, `apply(ctx,config):Promise<void>`; the implementation's test seam is `createProjectBridge(ctx,config,native)` plus `listenProjectBridge(bridge,{publishDescriptor?})`. Only the real plugin's default publication path is intended for deployment. Remove this insert to unload through Cordis; the disposer waits for in-flight pipe startup and closes only its own Agent handles. No patch to DSH installed source is required.

Python registration (performed by parent, not this Module):

```python
from .workbench_dsh import WorkbenchDshProvider
register_provider(WorkbenchDshProvider(descriptor_path=lambda: configured_descriptor_setting))
```

`descriptor_path` accepts str/Path or a zero-argument callable. Empty source uses `COMFYART_WORKBENCH_ROOT/.runtime/dsh-bridge.json`, otherwise the Adapter's repository root. `connector` is an optional async transport dependency for offline tests. `TurnRequest.project_id` and `request_id` must be supplied from the real chat/project and stable assistant message ID; `mcp_endpoint` is forwarded exactly. `supports_branch=False`, `attachments=False`: native attachment receipts/branch semantics are not fabricated. A missing descriptor or disconnection is an explicit error, never a local LLM fallback or a new DSH process.

## Reproduction / verification

```bash
node --check bridge/host.mjs
node --check scripts/probe-native-bridge.mjs
WORKBENCH_TEST_PYTHON=/absolute/path/to/python node --test bridge/host.test.mjs
python -B -m unittest discover -s tests -p test_workbench_dsh.py -v
python -B scripts/probe-native-bridge.py --compile-only
node scripts/probe-native-bridge.mjs --self-test --runtime-root E:/dsh/desktop/resources/app/dsh
# After parent mounts the insert, read-only checks (no model turn):
node scripts/probe-native-bridge.mjs --op hello
node scripts/probe-native-bridge.mjs --op status
# Creates/mounts only the dedicated project Agent; no model turn, requires live MCP:
node scripts/probe-native-bridge.mjs --op skills --project PID --chat CID --mcp-endpoint 'http://127.0.0.1:8188/comfyart/mcp?bot_chat=CID'
python -B scripts/probe-native-bridge.py --models
```

Limits: 1 MiB JSONL frame; 4096 retained request IDs per Bridge lifetime; 8 MiB replay journal per request (overflow is explicit, never re-executed). Cross-process action dedupe is not claimed; native Session persistence is required for cold resume. Live Skill *execution*, FS tools, model response, ComfyArt approval and service-restart reconnect need first-load verification by the integrator; this work did not run those actions.

Execution evidence (2026-11-28, Node v22.23.1, bundled Python): Node suite **15/15 passed, 0 skipped** with `DSH_DESKTOP_RUNTIME_ROOT` and `WORKBENCH_TEST_PYTHON` set; Python Provider suite **6/6 passed**; main Module/test/probe `node --check` passed; Python in-memory compilation passed for all 3 Python deliverables (`pycacheWritten:false`); official import self-test reported `networkRequests:0,modelRequests:0,profilesBooted:0,nativeAgentsCreated:0`; `git diff --check` passed. The namespace-plugin tests exercised contained bad-configuration startup and unload during actual pipe/descriptor startup; a separate occupied-pipe test preserved the first owner's descriptor byte-for-byte. Existing 61376 Host was not queried or reconfigured by these tests.

