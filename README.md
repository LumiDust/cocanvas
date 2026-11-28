# 共绘 · CoCanvas

一个可以独立运行、自带 Web 页面的共创工作台：画布、素材、工作流与智能体对话共享同一份项目状态。

技术上以 [ComfyArt](https://github.com/jtydhr88/ComfyArt) 为基座（fork + 补丁），智能体侧通过运行时适配器接入（DSH 原生桥为一等公民，CLI 类智能体可扩展），生成侧走本机已有的 ComfyUI 工作流。

## 为什么不是再造一个画布

ComfyArt 已经解决了最难的一半：一个真正的设计画布 + 一套 MCP（44 个工具），让外部 agent 能读写同一批 shape。我们要补的是**它和本机 ComfyUI 之间那段没接好的线**——现有工作流、提示词 Skill、喜鹊模型、H3 视频。

所以这个仓库是 **fork-with-patches + workbench 资产层**，不是重写：

- 上游固定 commit，用脚本拉取并校验 SHA-256，不把宣传视频塞进 git；
- 我们对上游的修改以 `patches/` 里的独立补丁存在，可审查、可回退；
- 三份工作流、两份 Skill 作为资产在本仓库受管；
- 安装、校验、回退都是脚本，不是手敲。

## 已实测到什么程度（2026-11-28）

| 关 | 结论 |
|---|---|
| A 共操 | 空项目里经 MCP 建文字 → 选中 → 改字；数据库快照、重开页面后的 `get_canvas` 与 DOM 三处一致 |
| B 接入 | 喜鹊 24 个模型真实目录进模型选择器；2 份派生 Skill 导入并回读一致；3 份现有图 `check`→`install` 全绿；原生 `mcp__comfyart__*` 44 工具注册 |
| C 生成 | 图像 17.0s（Qwen2.1 Turbo 8 步 INT8）、视频 88.1s（H3 5s） |
| D 返工 | 同槽位改提示词重出 12.6s，旧图保留 |

## 资源策略

ComfyUI 默认**跟着 agent 作业活**：DSH 关掉或重启，它一起走——这是有意的，不留后台进程占显卡。想让它活得更久才用 `start --detach`。

在这个默认之上给了三档释放手段，实测数字：空闲时 `free` 把显存从 2412 MiB 降到 2071 MiB，`stop` 再降到 1927 MiB（约等于桌面基线，说明模型确实卸载了）。真正吃显存的是生成中（本机峰值接近 11 GB 可用上限），所以 `watch` 的价值是**生成完自动把显存还给你**，而不是等你想起来手动关。

## 不做什么

- **不静默换模型**：任何图里没有的模型都不引入；缺就报错，不下载权重。
- **不自动生成**：写提示词 ≠ 已出图；出片要用户确认。
- **不改上游的许可证行为**：tldraw 生产授权是 ComfyArt 自己的条款（见 `licenses/tldraw-LICENSE.md`），本仓库不绕过。

## 结构

```
assets/workflows/   三份 API 格式图（Qwen Turbo / Qwen 三视图 / H3 Ref2VA）
assets/skills/      两份自包含提示词包（导入 ComfyArt 用）
docs/decisions.md   架构决策与理由
docs/STATUS.md      现场实测记录、边界、回退
patches/            对上游的补丁及验收条件
scripts/            拉取上游 / 安装资产 / 只读校验 / 资源控制 / 可回退部署 / 页面与助手回归
bridge/             DSH 进程内项目桥（完整预设 + 项目级 MCP）
upstream.lock.json  上游仓库、commit、归档 SHA-256、文件数
```

## 快速开始

```bash
# 1. 拉取并校验固定的上游源码（不进 git）
python scripts/fetch_upstream.py

# 2. 先只校验（要目标项目页开着）
python scripts/install_assets.py --project <PROJECT_ID> --dry-run

# 3. 真装：工作流 check→install，Skill save（已存在且一致则跳过）
python scripts/install_assets.py --project <PROJECT_ID>

# 4. 只读校验：服务/项目/槽位/Skill/队列
python scripts/verify.py --project <PROJECT_ID>

# 5. 用完释放资源（三档，按需要选一档就够）
python scripts/comfyui_ctl.py free            # 卸模型、放显存，服务还在
python scripts/comfyui_ctl.py watch           # 空闲 10 分钟自动 free，45 分钟自动 stop
python scripts/comfyui_ctl.py stop            # 直接停；队列忙会拒绝，除非 --force
python scripts/comfyui_ctl.py start           # 起服务（默认跟随调用方作业，DSH 关掉它也跟着走）
```

前置：ComfyUI 已装 ComfyArt（`custom_nodes/ComfyArt`）、`enable-mcp` 打开、目标项目页在浏览器里开着（画布命令由页面执行，没开页就超时）。



## 统一助手（同页，完整 DSH）

页面里的对话与生成卡按钮送到**同一个项目 DSH Agent**，不是另建一个直连模型的简化聊天：

- Agent 由 DSH 进程内桥（`bridge/host.mjs`）用原生 `agentPresets.mount` 挂**完整预设**，再追加项目级 MCP（`serverName=workbench`）。系统提示词、原生 Skill、文件工具一律保留，不套用旧适配那套禁用清单。
- 喜鹊只作底层模型网关；桥不接受 Web token、不复制系统提示词。
- 每个 `project+chat` 一个 session；重复 `request.id` 不会重复入队；新项目即新会话，**不冒充**已有 Desktop 聊天历史。
- 生成类工具仍走聊天既有 `run_mode=ask` 审批；实测新建 DSH chat 默认 `ask`。
- 未连上时明确失败：`GET /bot/chats/{cid}/skills` 返回 503 并给出原因，**不回退扁平 Skill 包**。

提案链路（都不触发生成、不覆盖原文件）：

```
generator(read)          → 读卡的描述与工作流
generator(propose_prompt)→ 存草稿到卡元数据，卡内对照
[用户点采用]              → 只改描述，可 Ctrl+Z
custom_workflow(read → propose → read_draft) → 节点差异
[用户点另存并使用]        → 新文件 + 卡级绑定，不改全局槽
```

验收与运维：

```bash
node scripts/repro-unified-ui.mjs        # 页面回归（本机工作流可选、AI 入口、零生成）
node scripts/e2e-dsh-assistant.mjs --project <PID>   # 桥挂载后：原生 Skill 目录与 session
python scripts/deploy_fork.py            # 预演部署；--apply 需先停服；--rollback <receipt>
```

## 已知缺口（都是实测出来的，不是猜的）

1. **自定义视频图在 MCP 侧选不中**：`src/models.ts:99` 是 `return video ? builtin : [...builtin, ...customModels()]`，视频只列内置。自定义 ID 只有 `custom:generate`/`custom:music`/`custom:model3d`。画布 UI 下拉可用，`generate_video` 无参数可选。补丁规格见 `patches/0001-video-custom-workflows.md`。
2. **`@prompt` 标在 linked 节点上会被静默重定向**：`textKey` 回退到「唯一剩余字符串输入」，Qwen 会写进 `negative_prompt`，H3 会写进 `ref_image_size`，而 `check` 仍返回 `errors: []`。验收必须带 linked 负向用例。
3. **自定义 refVideo 上限 2 图/1 视频/1 音频**，内置 r2v 是 9/3/3。两条路不能混写。
4. **同一项目多标签**会把旧页标 stale 并静默忽略命令——表现为 20s 超时。只留一个活动标签。

## 许可

本仓库自有代码 MIT（见 `LICENSE`）。上游 ComfyArt MIT，其 `licenses/tldraw-LICENSE.md` 对 tldraw 生产使用另有条款；本仓库只做本地试用与二次开发，不替上游承诺生产授权。资产里的 Qwen-Image 2.1 权重适用 Qwen Research License；MiniMax H3 权重适用其自身条款，商用前自行核对。