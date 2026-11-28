# 双端原生会话与工作区

## 单一事实与本地投影

DSH 的 Session、归档状态和原生记录是事实来源；共绘的聊天索引只是把用户/项目绑定到确定的原生 Session，不把共绘历史重放到另一段任意 Desktop 会话。

实现涉及 [桥](../bridge/host.mjs)、[Python provider](../vendor/ComfyArt@2f7de453/bot/workbench_dsh.py)、[聊天路由](../vendor/ComfyArt@2f7de453/api/bot.py) 与 [工作区存储](../vendor/ComfyArt@2f7de453/bot/workspace_store.py)。

## 工作区

用户输入名称、绝对目录；未存在时明确确认创建。按用户+项目保存。新 DSH Chat 快照目录与名称，桥用 WorkspaceRegistry.create(path,title) 复用或注册工作区，再 attachSession。cwd 相同是 attach 的前置条件，不把已有原生 Session 改目录。

持久化同 id 已存在时先 stat，再 resume；原生 Agent 已活动时复用 ctx.agents.get(id)，不抢写锁、不卸载借来的 Agent。不声明“复制 cwd 就能创建 DSH 分组”。

## 显式归档与恢复

- GET /comfyart/bot/chats/{cid}/session：只读状态，不启动、不解档。
- POST /comfyart/bot/chats/{cid}/archive，严格布尔 archived：调用原生归档/恢复，成功后更新本地投影。
- 会话归档后保留可读历史，继续发送需明确恢复。
- 退出共绘或桥释放不自动归档；读消息、skills、重新检测不自动解档。

列表会读回当前已绑定会话的归档状态（有并发与超时上限），没有遍历 DSH 全部会话。归档条目仍在共绘列表中可被显式恢复。

## 历史同步

打开或点击“同步 DSH 记录”，通过 known-id 原生观察接口读回用户/助手文本；只读，不激活会话。文本投影有分页与大小预算，页面明确标记部分记录；系统提示词、思考内容与工具 payload 不透传。完整原生工具详情在 DSH 中查看。

共绘发起的活跃回合继续用自己的流式显示；空闲时读回原生文本，能看见 DSH 侧新增的对话。这里不是双端逐工具 UI 镜像，也不声称两端同时发送的每一个状态有无限期实时同步。

## 启动关系

共绘、ComfyUI、DSH 各自启动。共绘状态栏只检测并提醒，不拉起后两者。CLI 已安装与聊天已接入分开显示。新桥支持 bridge-v2 能力声明；运行旧桥时明确提示更新，保留原会话。

独立程序路由同时支持 /comfyart 和 /api/comfyart 前缀；身份继续来自当前本地用户，不把其它用户的项目配置/聊天索引串用。
