# DSH Workbench Bridge：JSONL v1，能力版本 bridge-v2

## 宿主和安装

[host.mjs](host.mjs) 是现有 DSH Host 内的 Cordis 插件，不另起 Host，不复制系统提示词或读取认证信息。完整预设通过原生 agentPresets.mount 载入，项目 MCP 在其后挂载；文件工具、Skills 和原有上下文编排保持原生。

profile 顶层插入示例（替换本机绝对路径）：

~~~yaml
- insert:
    - id: comfyart-workbench-bridge
      name: E:/Projects/cocanvas/bridge/host.mjs
      config:
        workspace: E:/Projects/cocanvas
        desktopRuntimeRoot: E:/dsh/desktop/resources/app/dsh
        mcpOrigins:
          - http://127.0.0.1:8190
        # preset: EXISTING_COMPLETE_PRESET_ID
~~~

插件 name 使用绝对路径，不使用 file URL 字面量。省略 preset 跟随 DSH 的有效默认预设。配置/桥更新后由用户手动重新加载 DSH；共绘不启动或重启它。

桥发布非秘密 descriptor：REPO/.runtime/dsh-bridge.json，含 version=1、pipe/path、pid、workspace、preset；Windows pipe 仅当前用户可访问。启动诊断写入同目录 bridge-status.json，成功 stage=listening；失败带明确阶段和错误，不偷偷开第二个 Host。

## Interface

每 LF 一条 UTF-8 JSON，v=1、稳定 id、op；上限1MiB，支持fragmented/coalesced帧。

~~~json
{"v":1,"id":"stable-action-id","op":"send","projectId":"P1","chatId":"C1","workspacePath":"E:/Projects/Film","workspaceName":"Film","mcpEndpoint":"http://127.0.0.1:8190/comfyart/mcp?project=P1&bot_chat=C1","input":"Only propose a prompt edit"}
~~~

操作：hello、status、models、skills、send、cancel、session_state、session_history、archive、unarchive。hello 的 capabilities.version 是 bridge-v2；workspaces、sessionState、sessionHistory 按实际宿主能力返回，不因为模块存在就假设可用。

workspacePath 必须为绝对路径。新建时通过原生 WorkspaceRegistry.create(path,name) 注册/复用并 attachSession；Skills 使用该 Session 的实际 header.cwd。更改项目工作区不会迁移旧会话。

mcpEndpoint 必须为已允许的本机 HTTP origin/path，scope query 与项目/聊天一致。默认兼容8188；mcpOrigins 可显式增加8190或完整endpoint URL。增加白名单不改变旧fallback，独立工作台需传明确的8190 endpoint。项目MCP的连接和回连有超时预算；绑定不在一个活动Agent生命周期内偷偷更换。

## 身份、恢复和所有权

project+chat 派生确定Session id，resume_token绑定 namespace/project/chat/session/preset/cwd/endpoint。不接管任意 Desktop 会话，不重放整个网页历史。

恢复顺序：已活动的ctx.agents.get(id) → known-id Session/header/stat → resume已有持久化身份 → 仅缺失时create。已有Agent只借用，不重新挂preset、不取得第二个writer；桥释放仅dispose自己创建的handle。旧Session沿用原cwd，不能用attachSession迁移。

send id+payload在一个桥进程内去重/回放；重复id换payload报request_id_conflict；回放超预算报replay_unavailable而不重跑。这里不承诺跨进程exactly-once。

## 归档和历史

session_state/history只读，不create/resume，不解档，不枚举全局会话。归档的send/skills报session_archived；只有显式unarchive调用解档。bridge teardown不自动归档。

archive使用原生registry.archiveSession(id,{stopActivity:true})；unarchive使用原生恢复方法；状态成功后由HTTP层更新本地投影。

session_history返回sessionId、messages、title可选、archived、cursor、hasMore、limited、truncated、nextBeforeSeq、projection。消息只有稳定id/seq、role=user或assistant、text、可选createdAt。请求maxMessages默认100，上限200，beforeSeq可分页；每条32Ki字符、整页128Ki字符。limited=true表示这只是文本投影：不透传system、reasoning或原始tool payload，完整详情仍在DSH。

共绘当前是打开/返回页面/明确点击后同步的快照，不声称双端逐事件完整UI实时镜像。原生观察器总在finally释放。

## 流式发送

事件均含v/id/event。send按seq递增：accepted(sessionId,resume_token)、text_delta、tool_start、tool_result、error、done(usage,aborted,error可选)。取消仅作用于匹配requestId的本项目回合；不取消其它会话。

连接断开不等于任务结束；恢复需复用相同id与payload。错误返回稳定code/message，不输出堆栈、原始提示词装配或凭证。电脑交互能力不由桥另开一条通道，保持原生预设的原样能力。

## 验证与边界

[host.test.mjs](host.test.mjs) 覆盖workspace注册、真实cwd传给Skills、归档/恢复、同id持久化恢复、live借用、writer竞争、MCP origins、有限文本投影和owner-only清理。可用DSH_DESKTOP_RUNTIME_ROOT启用已安装官方模块加载测试，Python跨语言pipe测试需另设Python解释器。

原生可选服务通过官方 ctx.get(name) 查询，避免未声明依赖的属性访问异常吞掉读取；缺服务仍明确报告 unavailable，不新增硬依赖，也不启动查询索引。

这些测试不请求模型或GPU；也不替代重载后对真实宿主新工作区/归档操作的现场验收。共绘会检测旧能力版本并提示手动更新，而不是默默忽略用户所选工作区。
