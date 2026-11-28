# ComfyArt ↔ DSH 项目 Agent 接口核查（历史研究）

> 本文保留2026-11-28的只读研究与旧HTTP路径证据；当前发布实现、工作区/归档/历史同步规则以 [bridge-v2协议](../bridge/protocol.md)、[当前状态](STATUS.md) 和 [双端会话架构](architecture-sessions.md) 为准。

核查时间：2026-11-28，安装版本 0.2.2-rc.5。目标 Host：`http://127.0.0.1:61376`。

实施交接决策：后续由 DSH 进程内项目 owner 使用 ctx.agents、完整既有 preset 与每项目 scoped MCP，对 ComfyArt 暴露同用户 private named pipe。这样既沿用现有 Host，又避开 Desktop 内存 launch token 的交付问题。本契约中的 HTTP/Remote 是本轮已核事实与可运行只读探针，不代表 named pipe 已实现或已实测；后者由实施 owner 另行验收。
本轮只读核查、离线 Client 自检及 HTTP GET；未启动 profile、未创建 Session、未发 prompt、未调用生成工具，未变更服务或配置。

## 1. 最短路径与已证实的缺口

**选现有 Host 的原生 Session/Inbox Interface，ComfyArt 做一个 Host Adapter；主对话和生成卡操作共用项目绑定的同一个 sessionId。** 模型仍由 DSH Agent loop 执行，不让 ComfyArt 直连模型 provider，也不继续调用 MCP-only overlay。

这条路径有两个独立条件：

1. **原生 Agent 能力**：Host 的创建流程解析既有 Agent preset，挂载完整 preset，再以 Host 的 AgentOptions 建 Agent。调用者应省略 agentPreset 以沿用当前默认，或显式传经过核对的既有 preset ID；不要另造只含 MCP 的 preset。[创建与组合](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js#L229-L269>)、[Agent 创建](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js#L417-L431>)。
2. **项目 ComfyArt 工具绑定**：公开 session/create **只有 workspaceId/cwd/sessionId/agentPreset，没有 mcpServers/setup/annotations 参数**。现有 ComfyArt MCP URL 则含 `?bot_chat=CHAT_ID`。单改 cwd 或 provider 名，并不会把这个 URL 安装到目标 Agent。[wire 类型](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/typert.host.js#L3639-L3643>)、[MCP URL](<E:/dsh/workspace/comfyart-workbench/vendor/ComfyArt@2f7de453/api/bot_turns.py#L22-L23>)。

若既有 preset 已挂载正确的项目 MCP，接入工作可留在 ComfyArt Adapter。若尚未挂载，**还需要一个 DSH 侧项目桥 Module，或预先安装的项目 preset** 来绑定 scoped MCP；这是后续实施项，本轮没有实现。Host 内部 setup 回调是 composition 的实现细节，不是远端可提交的函数。MCP manager 的公开管理面管全局 plane，preset 内的 dsh-mcp-client 才是可独立作用域的 Adapter。[全局/作用域区别](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-mcp-manager/README.md#L28-L32>)、[独立 Agent scope](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-mcp-client/README.md#L147-L149>)。

**因此，已核出的 Host Interface 是可用的完整 Agent 接缝；“零 DSH 改动即可逐项目附加 ComfyArt MCP”尚无对应公开参数。**

## 2. 认证：owner、生成、受支持入口

| 项目 | 证据支持的契约 |
|---|---|
| launch token owner | `@deepseek-ai/dsh-client-connection` 的 BrowserAuth；按 root processOwner 维护 WeakMap，每个 owner 首次生成 32 随机字节，随后在该 owner 生命周期内复用。[token 状态](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-client-connection/src/browser-auth.ts#L14-L22>)、[生成函数](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-client-connection/src/browser-auth.ts#L61-L66>) |
| token 保存 | launch token 是进程内私有成员，不是配置键或磁盘 token 文件。`authenticatedUrl(baseUrl)` 把它写入返回 URL 的 `?token=...`，不对 token 本身作磁盘持久化。[BrowserAuth](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-client-connection/src/browser-auth.ts#L206-L247>) |
| 已有配置键 | Connection 的 `recovery`、`trustedHosts`、`cookieMaxAgeDays`、`maxRequestBodyBytes`；此 schema 无 token 键。[ConnectionConfig](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-client-connection/src/index.ts#L99-L116>) |
| 易混淆的 secret | `client-connection/browser-session` 是持久化 Cookie **签名 secret**，不是 launch token。官方契约说明由 credentials provider 保存；本轮未读取该记录，更未用它签造 Cookie。[认证说明](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-client-connection/README.md#L41-L45>) |
| Desktop 启动引用 | Host 的 `ctx.connection.authenticatedUrl(...)` 经 IPC `ready.url` 给 Electron；主进程以该 URL 正常换 Cookie，并在内存保留。[Host ready](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js#L515-L519>)、[Desktop 消费](<E:/dsh/desktop/resources/app/lib/main.js#L20545-L20556>) |
| Desktop 公共 boot | 返回 injections 和 streamBaseUrl；已读实现没有返回 launch token。[boot handler](<E:/dsh/desktop/resources/app/lib/main.js#L20822-L20829>) |
| API 连接入口 | `GET /connect?token=...&interactions=none` 或 `answer`，302 返回 API Cookie 和 `Location: ./api/remote.mux`；默认 none。[connect 实现](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-client-connection/lib/index.js#L498-L538>) |
| HTTP/WS 认证 | HTTP 和 WebSocket 使用同一 API Cookie；Authorization-header token 不是此入口的契约。Cookie 绑定 authority，Node 接入必须保持同一 hostname/port。[认证与 API Peer](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-client-connection/README.md#L41-L51>) |
| API Peer 生命周期 | API WebSocket 附着一个 Peer；socket 关闭后该 Cookie 的后续 HTTP 失效。连接恢复需正常重新建立 API 连接，保留项目 sessionId；不要重建业务 Session 来掩盖连接丢失。[API Peer](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-client-connection/README.md#L49-L51>) |

当前提供的是干净 Host URL，裸 GET /、/connect、/api/skills/list、/api/session/state 实测均为 **401**。本轮没有认证材料可从已证实的公开磁盘引用读取；已核范围显示 Desktop token 由启动 IPC 传递并留在内存。结论仅覆盖以上 owner 和启动路径，不把未知的外部 activeHost 管理器臆测成磁盘 token 文件。后续可以由官方应用自身交付一次性连接入口，或让项目桥 Module 在已启动 Host 内运行；无需为取 token 读取账号、云 key、SSH key 或 Cookie 库。

## 3. 官方 Node Remote Client：已运行而非手写 Mux

[可运行探针](<E:/dsh/workspace/comfyart-workbench/scripts/probe-dsh-bridge.mjs>) 真实装配：

```js
const ctx = new Context();
new TypertRegistry(ctx);
installConnection(ctx, {
  interactions: 'none', // 只读探针；完整交互 Adapter 用 answer
  transport: {
    fetch: authenticatedFetch,       // 解析相对 URL，附同一 API Cookie
    createWebSocket: authenticatedWs,// 同一 API Cookie
    streamBaseUrl: hostOrigin,
  },
});
Gateway.apply(ctx);
await ctx.remote.$mount(SessionRemote.default);
await ctx.remote.$mount(PresetRemote.default);
const roster = await ctx.remote.agentPresets.list();
const skills = await ctx.remote.skills.list({ sessionId });
// 最后 await ctx.fiber.dispose() 释放 Client，不关闭 Host。
```

导入入口：`@deepseek-ai/dsh-client-connection/client`、`@deepseek-ai/dsh-api-gateway/client` 都有真实 Node 分支；Session 和 preset 使用各自 `/remote` 的默认 TYPERT_REMOTE。**不要在 Node 导入 Session 的 /client**：本安装那个入口是 browser ModuleLoader bundle。

证据：[Node exports](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-api-gateway/package.json#L21-L25>)、[Connection transport 类型](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-client-connection/src/client/index.ts#L84-L142>)、[Gateway Client 安装](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-api-gateway/lib/client.node.js#L1425-L1471>)、[Session /remote](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/package.json#L29-L39>)。

探针用安装目录的 createRequire 解析依赖，不安装依赖，不 boot DSH。只放行 agentPresets/list、agentPresets/read、skills/list、session/state、session/projections；代码中没有 Session 创建、prompt、工具执行或模型请求。只读 RPC 虽使用 POST，其业务语义仍是查询。

### 实跑结果

```text
node --check scripts/probe-dsh-bridge.mjs
exit 0

node scripts/probe-dsh-bridge.mjs --self-test
ok=true, officialClient=true
skills/list argumentNames=[request]
agentPresets/list argumentNames=[]
networkRequests=0, profilesBooted=0, modelRequests=0

node scripts/probe-dsh-bridge.mjs --url http://127.0.0.1:61376/
GET / -> 401, authenticationSupplied=false
liveNativeSkills=not-verified, liveNativeTools=not-verified
```

如已有由应用正常提供的连接 URL，可由进程内已配置环境 `DSH_BRIDGE_APP_URL` 传入，探针只在内存做 /connect 交换；已有合适 Cookie 可经 `DSH_BRIDGE_COOKIE` 传入（不读取 Cookie 库）。变量值不进命令参数、日志或文档。`--session-id DEDICATED_ID` 只查询明确专属 Session；不枚举任何聊天。未给专属 ID 时最多查询 preset roster。

## 4. 确切业务参数、传输与生命周期

以下是未来实施调用示例，不是本轮执行记录。

### 创建、绑定、提交

```ts
// 仅首次建立项目绑定时调用，创建的是新项目 Agent，不是原 Desktop 聊天。
const made = await remote.session.create({
  cwd: PROJECT_ABSOLUTE_DIR,
  // agentPreset: EXISTING_VERIFIED_PRESET_ID, // 省略时按 Host 当前默认解析
});
// 或使用已登记 Workspace 的 workspaceId；workspaceId 与 cwd 二选一。
// 将 made.value.sessionId 持久化为 project -> dshSessionId。

await remote.session.prompt({
  requestId: STABLE_ACTION_ID,
  sessionId: PROJECT_DSH_SESSION_ID,
  mode: 'queue', // 主对话、生成卡均进入同一 Inbox；明确打断才选 steer
  content: [{ type: 'text', text: ACTION_TEXT_WITH_CARD_AND_WORKFLOW_ID }],
  clientTimeZone: 'Asia/Shanghai',
});
// 返回 {accepted:true} 仅是收件确认，不是任务完成。
```

[创建约束/Workspace 附着](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js#L724-L755>)、[prompt wire](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/typert.host.js#L3803-L3807>)。

同一个 requestId 在同一个 Session 被去重，队列操作形成的历史也参与查重；超时后确认状态或按同一 requestId 重送，不生成新 ID 造成双份任务。queue 调 followup，steer 调 steer；原生 Inbox 负责调度。[收件与去重](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js#L889-L976>)。

普通 unary 使用 `POST /api/NAMESPACE/METHOD`。官方 Client 产生以下 envelope，调用者只使用 typed 方法：

```json
{"type":"client-request","rpcId":"CORRELATION_ID","method":"session/prompt","payload":{"args":{"request":{"requestId":"ACTION_ID","sessionId":"PROJECT_SESSION_ID","mode":"queue","content":[{"type":"text","text":"TASK"}]}}}}
```

返回 `{type:'server-response',rpcId,result:{ok:true,value}}` 或 `result:{ok:false,error:{code,message,details}}`。[RPC envelope](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-client-connection/lib/index.js#L607-L642>)、[官方发送器](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-client-connection/src/client/rpc.ts#L34-L64>)。

### 订阅、恢复、完成、停止

- 生成流由官方 Gateway 统一在 `/api/remote.mux` 多路复用，使用 `remote.session.follow({address:{kind:'session',sessionId},assistantStream:true,activate:true})`；完整业务 Adapter 可使用 answer 模式的 RemoteJournalStream 做 follow-before-page、连续 seq 检查和断线修复，不手写 Mux framing。只读探针不调用 activate:true。[流契约](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-api-gateway/README.md#L41-L45>)、[SessionFollowRequest/Frame](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/typert.host.js#L3675-L3679>)。
- follow 首项 snapshot 给 header/cursor/records/projections/assistantStream，随后 event 或 cursorless assistant-stream。已提交 seq 与 attemptId/revision/index 是去重/重组标识；瞬时 chunk 和 durable assistant/message 不应双重追加。首项可能携带既有快照，和“完成一个新动作”不是同义。[状态流说明](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/README.md#L60-L65>)。
- `prompt.accepted` 不是完成事件；以 turn/end 和 requestId 对应的 durable user/source 及原生状态决定动作归属。同项目最好先采用单动作队列仲裁，避免把任意 assistant/message 认作某张卡的结果。[收件回执](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/README.md#L62-L65>)。
- `session.cancel({sessionId})` 取消该 Session 当前活动 turn，保留 pending Inbox；它不是“只取消某张卡 requestId”。在主对话和卡共用 Agent 时，UI 先确认当前执行归属。[取消](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js#L4175-L4181>)。
- 释放 Client 的流与 socket，不调用 ACP 的每 turn session/close；Host Agent/持久 Session 由 Host 管理。冷恢复由 prompt 的 resolveAgent 路径触发，项目映射保留 sessionId，连接失败不新建替代 Session。[prompt 解析](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js#L889-L891>)。
- 完整交互 Adapter 的 `interactions:'answer'` 需接原生 approval/request、user-questions/request；本探针是 none，因此不作为完整交互验收。[forwarded 事件](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-api-remotes/src/remote-events.ts#L27-L57>)。

## 5. Skill、工具、系统指令的保持程度

| 内容 | 保持路径 | 当前核验级别 |
|---|---|---|
| 原生 Skill loader | 同 Host/preset 保留 dsh-skill、dsh-skill-filesystem、dsh-tool-skill；skill 完整正文经原生工具加载并进该 Session 工具历史 | 工具原理、原生 skill 调用已在本核查任务使用；目标项目 Session 的 authenticated skills/list 尚未执行 |
| Skill 目录 | skills/list 按 Session 的 cwd/preset 选择 registry，冷 Session 查询不创建 Agent；只返回 user-invocable 元数据，不等于模型工具目录 | 已读实现，离线 Client 真实调用通过；目标 Host roster 未认证验证 |
| 项目/用户指令 | Host 自己按 cwd 运行 agent-instructions，不由 ComfyArt 字符串模拟；目录变化会加载适用链，默认各链 65,536-byte 上限 | 已读契约；未来项目实际内容未读取、未逐字比较 |
| 系统 prompt | 继续由原 preset 的 prompt sections、Host/home patches 与 Agent loop 组合；ComfyArt 只提交普通业务用户输入 | 结构保持有代码证据；具体 preset/实时插件取值等价性未验，未声称与原聊天逐字一致 |
| 原生工具 | Host 创建使用完整 preset，避开旧 MCP-only overlay；MCP 是增量工具，不替换原生 tools | 每个实际 preset 的有效工具仍需在专属 Session 验收；skills/list 只证明目录，不证明 skill 工具可调用 |
| 上下文 | 同 project -> sessionId 的 Inbox、历史、压缩/持久化均由 DSH 持有；主聊天与卡共用该身份 | 不复制、读取或冒称共享任何原 Desktop 私人聊天 |

证据：[Skill 模型体验](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-tool-skill/README.md#L28-L61>)、[skills/list 实现](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js#L3157-L3233>)、[指令链](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-agent-instructions/README.md#L28-L40>)、[preset 版本绑定](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-agent-preset-registry/README.md#L56-L62>)。

后续验收顺序：读指定 preset roster/read 元数据 → 对明确专属 Session 读 skills/list 和 projections → 由原生运行时工具目录/受控无生成任务验证 skill、OPS、subagent 等实际可见性 → 比较有效 prompt section 身份或摘要。只读元数据通过前，不把静态 YAML 行当作 live 工具已激活。

## 6. 与 ComfyArt UI 的最少改点（未实施）

1. **一个 Host Adapter seam**：替换 deepseek-harness provider 的启动/传输部分；保留 AgentProvider 的 send/stop 与 BotEvent Interface。主对话和卡优化都进入这一 Adapter，不另开喜鹊直连分支。[provider Interface](<E:/dsh/workspace/comfyart-workbench/vendor/ComfyArt@2f7de453/bot/providers.py#L21-L84>)。
2. **一个项目绑定**：`projectId -> {hostOrigin,dshSessionId,presetId,comfyMcpBinding}`；已有 chat.resume_token 可暂承载 dshSessionId，但多 UI chat 共一个项目时由项目表作唯一身份，不让卡另建 Session。[现有持久化](<E:/dsh/workspace/comfyart-workbench/vendor/ComfyArt@2f7de453/bot/turns.py#L143-L150>)。
3. **一个事件 Adapter**：DSH text-delta → BotEvent(delta)，reasoning-delta → thinking，tool/call → tool_use，tool/result → tool_result，usage → TurnResult.usage。以 callId 和 attempt/seq 去重；instant chunk 与 durable 结算分开处理。现有 apply_event 与前端 turn_* handlers 可继续用。[原有归约](<E:/dsh/workspace/comfyart-workbench/vendor/ComfyArt@2f7de453/bot/turns.py#L51-L77>)、[前端处理](<E:/dsh/workspace/comfyart-workbench/vendor/ComfyArt@2f7de453/src/bot.ts#L255-L264>)。
4. **一个卡动作入口**：卡按钮发送普通项目任务（operation/cardId/workflowId/当前版本/选中数据），结果写回由业务 Adapter 校验卡和工作流版本后应用；共享完整 Agent 不等于任意模型文本直接覆盖工作流。本轮没有添加该入口。
5. **一个 scoped MCP 绑定点**：保留完整 preset，再为该项目挂 ComfyArt MCP URL。若工具仍固定到 A chat 或全局默认，B 项目即使改 cwd 仍可能操作 A；须显式绑定及独立身份测试，不靠工具名或 provider 名推断。

旧路径实际禁用 bash/fs/skill/subagent/agent-instructions 等，且逐 turn 使用 --profile + --patch；只换显示名仍会走该实现。证据：[禁用项与 overlay](<E:/dsh/workspace/comfyart-workbench/vendor/ComfyArt@2f7de453/bot/deepseek_harness_runtime.py#L17-L28>)、[实际 launch](<E:/dsh/workspace/comfyart-workbench/vendor/ComfyArt@2f7de453/bot/deepseek_harness.py#L59-L66>)。本轮未修改它。

## 7. 次选完整 ACP/SDK profile：已知与未验

- 官方 `dsh --profile sdk` 是完整 base-backed SDK stdio 路径；shipped base 确有 tool-fs、agent-instructions、skill-filesystem、tool-skill、tool-subagent 等行。[base 原生项](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-base/cordis.patch.yml#L281-L319>)、[subagent 行](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-base/cordis.patch.yml#L386-L402>)。这些是静态组合证据，**本轮未 boot、未认定 live 工具已验证**。
- JSON-RPC 使用 initialize → session/prompt 或 session/query → session.event/status → session/wait → shutdown；profile 保留持久化和工具，Session.resume 读历史、不重放为新通知。审批和提问由客户端原生处理。[SDK 契约](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-sdk-jsonrpc-server/README.md#L28-L40>)、[SDK lifecycle](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-sdk-jsonrpc-server/README.md#L74-L87>)。
- 它是独立 profile/process/context，并非 Desktop preset/会话的克隆；安装的自定义插件、home patch 和有效 persona 仍需实际对照。当前 shipped SDK patch 明确改 system-prompt 的 personaPrefix，并关闭模型标题与 HMR，仅据“同 provider”尚不足以断言系统 prompt 逐字相同。[实际 SDK patch](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-sdk-app/cordis.patch.yml#L1-L26>)。
- ACP 可传 mcpServers 并 resume，但标准面不含 DSH 交互展示/完整 history replay；ComfyArt 当前 overlay 额外禁用了原生能力。选择完整 ACP 需要移除这种缩减，并实测保留原生 skill 工具；不是改 provider 名。[ACP matrix](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-acp/README.md#L58-L82>)。
- `sdk-minimal` 默认缺少 filesystem tools、skills、workspace instructions 等，不是本目标。[minimal 实际范围](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-sdk-minimal/README.md#L79-L83>)。
- Desktop CLI profile guard 已核实，整个核查没有尝试绕行；独立 fallback 应用受支持的 sdk/acp profile。[CLI guard](<E:/dsh/desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh/lib/bin-CwxESKe-.js#L35>)。

## 8. 本轮交付与证据边界

只新增本契约和[只读探针](<E:/dsh/workspace/comfyart-workbench/scripts/probe-dsh-bridge.mjs>)。未变更 vendor、Host、profile、服务或项目配置；未读取账号凭据、无关聊天、系统 Cookie 库。未新建 Session，也未执行任何图像/视频/模型生成。

已完成的是：实际 wire/owner/生命周期核查、官方 Node Client 的离线可运行装配、现有 Host 的未认证 GET 状态。剩余验收明确是：正常应用连接材料的交付、目标专属 Session/preset 的 live Skill/工具验证、项目 scoped MCP 绑定 seam。无需仅凭猜测把这些说成必须重启或另造简化 LLM。
