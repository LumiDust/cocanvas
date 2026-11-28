# 现场记录（2026-11-28）

只记录跑过的、可复核的。数字来自真实调用，不是估算。

## 环境
- ComfyUI 0.37.1，端口 8188，原启动参数保留（`--cache-none --disable-smart-memory --listen 127.0.0.1,192.168.0.30`）。
- ComfyArt 1.3.1 @ `2f7de453…`，安装在 `custom_nodes/ComfyArt`，479 文件。
- 依赖隔离在独立目录：pypdfium2 5.15.2、rapidocr 3.10.0、pyclipper 1.4.0（`--no-deps`）。torch 2.9.1+cu130 / numpy 2.3.5 / onnxruntime 1.23.2 / cv2 4.13.0 全未变。
- DSH 侧：`@deepseek-ai/dsh-mcp-client` 以 `insert:` 写入 profile patch，serverName `comfyart`，重启后 44 工具注册。

## 共操（A）
空项目 `06bebaf4`：`add_text` → `focus` → `get_canvas`，selection 含同一 shape；`update_shapes` 改字后，`GET /comfyart/projects/<id>` 的 `document.store[ID].props.text`、重新导航后的 `get_canvas` 与页面 DOM 三处一致。生成工具调用 0。

## 接入（B）
- 喜鹊网关 `/v1/models` 24 个 ID 与 ComfyArt `bot/status` 完全一致；无工具文本探测返回预期串。
- Skill：两份派生包导入后 `skill read` 正文与源文件（去 frontmatter）逐字节一致。
- 工作流槽位：generate=Qwen2.1 Turbo 8 步（默认）+ 三视图（备选文件）；refVideo=H3-5s-Turbo-Ref2VA。三份 `check` 全绿、安装 warnings 为空。

## 生成与返工（C/D）
| 动作 | 耗时 | 产物 |
|---|---|---|
| 出图 1:1 | 17.0s | `Qwen21_Turbo_00001_.png` 1024×1024 |
| 同槽位改提示词 3:4 | 12.6s | `Qwen21_Turbo_00002_.png` 1024×1360 |
| 视频 5s + 1 参考图 | 88.1s | `output/video/H3_Performance_Test_20261128_Turbo_00002_.mp4` 1344×747 |

三次都是派发 → `wait_generation` → 画布回读确认。

## 回退
1. 队列空闲后停当前进程；2. `ComfyArt` 目录改名 `.disabled`（core `nodes.py:2369` 跳过该后缀），保留 `user/__comfyart` 项目数据；3. 用原始参数启回；4. 隔离依赖目录可直接删，无需卸载全局包；5. DSH 侧删除 `>>> comfyart-trial >>>` 块并重启。


## 原生 DSH 助手（未激活，需要一次重启）

- profile 里已插入 `comfyart-workbench-bridge`，name 用绝对路径（app-boot 会转成 file URL；`file:///` 字面量不在它的锚定分支里）。
- 未重启前：`.runtime/dsh-bridge.json` 不存在，``\\.\pipe\dsh-comfyart-*`` 不存在，页面 provider 明确报 “Bridge is not mounted”，不降级。
- 已给模块加落盘诊断：启动成功写 `.runtime/bridge-status.json` 的 `{stage:'listening',ok:true,pipe,pid}`，失败写 `{stage:'startup failed',code,message}`——重启后即使失败也能直接看到卡在哪一步。
- 收尾验收一条命令：`node scripts/e2e-dsh-assistant.mjs --project 06bebaf4`（未挂载时 exit 3 并给出原因；挂载后校验 hello.nativeAgent 与原生 Skill 目录非空）。

## 未验证
- 自定义 refVideo 经 MCP 选择（上游缺口，见 patches/0001）。
- 三视图工作流经 MCP 出图（只做到 check+install；内部尺寸硬编码 344×768 拼三格）。
- 多用户 `Comfy-User` 头场景。
