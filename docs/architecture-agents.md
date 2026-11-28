# 智能体运行时架构（2026-11-29）

## 结论先说

画布不再假设"智能体 = DSH"。它先问一句"这台机器上谁能跑对话"，再从里面挑一个。
DSH 只是其中一个适配器；本机已装 Codex CLI 0.163.0，可以直接当第二个。

## 运行时注册表（已实现）

`GET /comfyart/bot/agents` 实测返回：

```json
{"agents":[
 {"id":"dsh-workbench","kind":"dsh","available":true,"version":"bridge-v1",
  "detail":"Connected to the resident native DSH project Bridge"},
 {"id":"codex-cli","kind":"cli","command":"codex","available":true,"version":"codex-cli 0.163.0"},
 {"id":"claude-cli","kind":"cli","command":"claude","available":false,"detail":"claude is not on PATH"}
],"default":"dsh-workbench"}
```

探测逻辑在 `bot/agents.py`：DSH 走桥的 `hello`；CLI 走 `shutil.which` + `--version`，8 秒超时，失败不外抛。
新增运行时只需加一条 spec + 一个 transport，页面不受影响。

## 工作区由用户定（不做隐式默认）

和 DSH「新建工作区」一个语义：用户在画布上选一个目录作为会话工作区，画布把它作为会话 cwd 传下去。
- 已存在的目录：直接可用
- 不存在的目录：页面提示"是否创建"，确认后 mkdir，再作为工作区
- 不自动把任何目录注册成工作区；DSH 侧看到的就是普通会话 cwd

这意味着画布侧要存一个「本项目的 agent + 工作区」配置，而不是写死 `<repo>/.workbench-sessions`。

## 独立运行形态

目标：这个分支仓库自己就是一个可运行程序，自带 web 页面，不再依赖"必须是 ComfyUI 插件"。

分层：

```
comfyart-server（aiohttp）
  ├─ 静态页面 dist/
  ├─ 现有 api/* 路由（bot/chats、mcp、canvas 命令）
  └─ /api/* 反代到 ComfyUI（可用 COMFY_URL 指定）
```

三种启动方式都要支持：ComfyUI 插件内、独立进程（`python -m <pkg>`）、未来桌面壳。
需要 ComfyUI 的能力（出图、workflow）通过 HTTP 调，不再直接 import ComfyUI 模块。

## 顺序

1. 运行时选择：页面顶部显示可用运行时与版本，未可用时给出具体原因（已完成探测，待接 UI）
2. 工作区选择：项目配置持久化 + 目录不存在时提示创建
3. 独立 server：抽出 aiohttp app，静态托管 + /api 反代
4. 第二运行时：Codex CLI 适配器（非交互 exec 或 app-server 协议），验证同一套提案链路

## 安全边界

- 画布不自行拉起任意进程；"请求启动"只在用户点击后执行，且命令与参数都来自固定白名单
- CLI 运行时的工作目录只允许用户显式选择过的路径
