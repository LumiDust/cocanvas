# 共绘 · CoCanvas

> **Web 版暂停维护**　此分支保留旧版共创工作台及其历史，供查阅和回退。当前开发和发布以 [共绘 Studio 桌面端](https://github.com/LumiDust/cocanvas/tree/studio) 为主。部署和工作流接入请看 [Studio 指南](https://github.com/LumiDust/cocanvas/blob/studio/docs/settings/studio-ai-guide.md)。

独立运行、自带 Web 页面的共创工作台。把画布、素材、提示词、工作流提案与智能体对话放在同一个项目里；ComfyUI 和 DSH 都是可连接的外部能力，不是打开画布的前提。

基于 [ComfyArt](https://github.com/jtydhr88/ComfyArt) 的受管分支。分支源码已纳入此仓库，保留原有许可与 tldraw 提示；原生 DSH 预设、Skill 和工具不由共绘裁剪或替换。

## 快速启动（独立模式）

需要 Python 3.10+、Node.js 与 npm。Python 核心依赖只有 aiohttp、SQLAlchemy；图片/视频/PDF 处理需要对应可选库，缺包时会返回明确错误。

在仓库根目录执行：

```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
cd vendor/ComfyArt@2f7de453
npm ci
npm run build
cd ../..
python -m cocanvas --host 127.0.0.1 --port 8190 --data-dir .cocanvas --comfy-url http://127.0.0.1:8188
```

打开 <http://127.0.0.1:8190/comfyart/>。macOS/Linux 可用 `source .venv/bin/activate` 激活环境，后续命令相同。也可用 [启动脚本](scripts/run_cocanvas.py) 从任意目录启动并传入相同参数。

- 不启动 DSH、ComfyUI 或其它智能体进程，只检测并提醒；你自己决定何时启动。
- ComfyUI 离线时仍能编辑画布、保存项目、管理本地素材和选择工作区。生成相关请求返回明确的离线状态，不提交假任务。
- 顶部只显示同一配置的连接摘要；真正的配置仍在原“Agent 设置”和项目标题旁“项目与工作区”里。
- 默认只监听本机。生成后端用 `--comfy-url` 指定，离线不影响工作台启动。

> 已修改的分支源码就在 [vendor/ComfyArt@2f7de453](vendor/ComfyArt@2f7de453/)。正常安装不要运行 [fetch_upstream.py](scripts/fetch_upstream.py) 覆盖它；该脚本只用于获取 hash 校验过的上游基线。

## 工作区由你定义

在原项目标题旁打开“项目与工作区”，分别填写项目名称、工作区名称和绝对目录。路径旁的“选择目录”直接打开 Windows 原生文件夹窗口；磁盘、地址栏、系统新建文件夹、重命名与右键菜单均由 Windows 提供。确认后回填绝对路径，仍需点“保存更改”绑定工作区；取消只是不回填路径，系统窗口内已经执行的新建/重命名按 Windows 原生行为生效。非 Windows 主机保留手动输入路径。点“保存更改”时若目录不存在，先显示确认；点“创建目录并保存”才创建。修改任一输入都会废弃旧确认。

选择按当前用户与项目保存。新建 DSH 对话会快照工作区名称和目录，桥在 DSH 中注册或复用真实 Workspace 并挂入该原生 Session。已有对话保持其原来的目录，不因项目更换工作区而被迁移。工作区是智能体的工作目录；项目数据库和素材仍由 `--data-dir` 管理。

独立模式拥有自己的项目、聊天索引、设置和素材存储，不会擅自读写 ComfyUI 安装目录中的旧项目。需要旧内容时用页面导出/导入，不把两套存储混在一起。

## 接入 DSH（可选）

DSH 运行时需要加载本仓库的 [原生桥](bridge/host.mjs)，安装方法和协议见 [桥文档](bridge/protocol.md)。桥在现有 DSH 进程内挂完整预设，再追加项目级 MCP；喜鹊等模型网关仍由 DSH 配置。

在原“Agent 设置”中检测 DSH 桥描述文件、选择提供方与模型；未启用时也会列出检测目录。勾选 MCP 与 Agent 并保存后才激活；“检测草稿连接”不会保存或激活。保存后原侧栏、模型选择和摘要自动同步。

独立工作台默认 8190 端口；DSH 桥的 `mcpOrigins` 需显式允许 `http://127.0.0.1:8190`。桥更新后由你手动重启 DSH。旧版桥会提示待更新，不会把“仅设置 cwd”伪装为已完成工作区注册。

- 页面主对话与生成卡 AI 优化/改工作流共用当前项目 DSH 对话。
- 新建对话与复用已绑定的会话会区分；不会导入你正在使用的任意 DSH 聊天历史。
- “同步 DSH 记录”读回已绑定 Session 的原生用户/助手文本，工具细节保留在 DSH；归档与恢复都是显式动作。读消息、重新检测和退出共绘不会自动解档或归档。
- 桥尚未连接时只显示状态和原因；不会退回简化直连模型来冒充 DSH。
- Codex/Claude CLI 目前仅探测安装状态，显示“已安装，待适配”，不代表已经具备聊天通道。Codex app-server 资料只是后续适配参考。

## 提案与生成分开

描述：读卡 → 提案原/新对照 → 点“采用描述” → 只改文字，可撤销。

工作流：读取当前已保存的图 → 节点修改提案 → 校验 → 点“另存并使用” → 新文件绑定当前卡；原文件与全局槽位保持不变。优先提供输入编辑列表以保留其余连线。

提案阶段不提交生成。DSH 新对话默认 `ask`；实际出图/出片仍由独立的生成动作发起。后端需有工作流对应节点和权重，不自动下载或换模型。

## 可选：导入受管本机工作流

保持目标项目在共绘中打开、手动连接 ComfyUI 后，可使用 [资产安装器](scripts/install_assets.py) 先预演，再显式导入本仓库的三份工作流；它只读校验/安装，不提交生成。原有用户图不会被默认替换。

~~~bash
python scripts/install_assets.py --base-url http://127.0.0.1:8190 --project PROJECT_ID --dry-run
python scripts/install_assets.py --base-url http://127.0.0.1:8190 --project PROJECT_ID
~~~

## 验证与运维

```bash
python -m unittest discover -s tests -p "test_standalone*.py"
python tests/test_chat_workspaces.py
python -m unittest discover -s tests -p test_native_chat_api.py
python tests/test_workbench_dsh.py
node --test bridge/host.test.mjs
cd vendor/ComfyArt@2f7de453
python tests/test_workbench_state.py
npm run typecheck
npm run build
node --experimental-strip-types --experimental-vm-modules --test tests/workbench-assistant.test.mjs tests/workbench-state.test.ts
```

浏览器验收可运行 `SCREENSHOTS=0 CDP_URL=http://127.0.0.1:9228 node scripts/e2e-standalone-ui.mjs`（先手动开启隔离的 CDP 浏览器与离线配置的共绘）；交互13项，截图为可选证据，不提交GPU。

更多实测状态见 [STATUS](docs/STATUS.md)；架构见 [智能体](docs/architecture-agents.md)、[双端会话](docs/architecture-sessions.md)。

ComfyUI 插件兼容模式仍保留：先构建，再用 [deploy_fork.py](scripts/deploy_fork.py) 预演/部署。部署前需要由你停服；脚本保留备份和收据，支持 `--rollback <receipt>`，不覆盖用户数据或模型。独立运行不需要执行该部署脚本。

[comfyui_ctl.py](scripts/comfyui_ctl.py) 是单独的可选资源管理工具，共绘不会调用它来自动拉起、停止或卸载生成服务。

## 仓库结构

```text
cocanvas/                    独立 aiohttp host、存储和 ComfyUI 代理
vendor/ComfyArt@2f7de453/     受管分支前后端源码（非自动恢复的上游副本）
bridge/                     DSH 进程内项目桥与协议测试
assets/                     可选工作流与提示词资产
scripts/                    启动、回归、部署、上游补丁导出
patches/                    与固定上游版本的可审查差异
tests/                      独立运行、工作区、迁移与 provider 回归
```

## 许可

自有代码见 [MIT 许可](LICENSE)，上游许可清单见 [licenses](vendor/ComfyArt@2f7de453/licenses/)。tldraw 的生产使用条款独立于 MIT，本分支保留其原有行为与提示。权重需遵循各自条款；本仓库不分发权重、个人凭证、本地会话或生成媒体。
