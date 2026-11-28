# 会话归属与双向管理（2026-11-29）

## 目标

画布里的 DSH 对话必须是 DSH 自己的会话，但两侧都能看见、都能归档；不新增第三套状态。

## 已实现（后端）

桥新增三个操作（bridge/host.mjs，需重启 DSH 加载）：

| op | 语义 |
|---|---|
| `session_state` | 返回 `{sessionId, archived}`，archived 直接读 `workspaceRegistry.archivedSessionIds` |
| `archive` | `workspaceRegistry.archiveSession(id,{stopActivity:true})` |
| `unarchive` | `workspaceRegistry.unarchiveSession(id)` |

创建会话前无条件先 `unarchiveSession`（失败忽略），所以被 DSH 侧归档过的对话再进画布会自动恢复；`archiveOnClose` 改为 opt-in，避免"关机即归档"把要复用的对话废掉。

Provider 增加 `session_state()` / `set_archived()`；API 增加：

- `GET  /comfyart/bot/chats/{cid}/session` → 会话 id 与归档状态
- `POST /comfyart/bot/chats/{cid}/archive` `{archived:boolean}` → 归档/恢复

已实测：路由可达；当前桥未重载，返回 `503 invalid_request: Unknown operation`（预期）。

## 尚未实现（下一步）

1. **画布侧 UI**：对话标题旁显示"已归档"并给一个归档/恢复开关，调用上面两个接口。
2. **启动自检**：页面加载时探 `/comfyart/bot/status`；`dsh-workbench` 不可用时显示横幅与原因（descriptor 缺失 / 管道拒绝 / 会话失效），并给"如何启动 DSH"的一步指引。
   - 浏览器不能直接拉起桌面进程；可行做法是 ComfyUI 侧加一个 `POST /comfyart/bot/dsh/launch`，用子进程启动 DSH 可执行文件并等待 descriptor 出现。需要确认允许这种自启（安全面：本机同用户、无参数注入）。
3. **默认工作区**：桥目前用 `<repo>/.workbench-sessions` 作为 session cwd。若要让对话出现在 DSH 某个固定工作区分组里，需要注册该目录为 Workspace（`workspaceRegistry` 的 create 接口尚未确认），否则仍会落在"未分组"。
4. **ComfyUI 自检**：ComfyUI 挂了页面也打不开，只能由外部（脚本/桌面快捷方式）检查并启动；`scripts/comfyui_ctl.py` 已具备 start/stop/free/watch。

## 数据流

```
DSH 会话状态（archivedSessionIds）= 唯一事实
        ↑ archive/unarchive
画布 API（bot/chats/{cid}/archive）→ 桥 op → workspaceRegistry
        ↑ session_state 读回
画布 UI 显示"已归档"；DSH 列表同源，天然一致
```
