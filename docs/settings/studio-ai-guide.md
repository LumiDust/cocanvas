# 给 AI 的共绘 Studio 接手指南

任务从这里开始。先看 [AGENTS.md](../../AGENTS.md)，再执行 `git status -sb`、`git branch -vv`、`git remote -v`。桌面端只跟踪 LumiDust/cocanvas 的 `studio`，`main` 是另一条产品线。区分三个位置：

- `cocanvas-studio/` 是本仓库。React 画布负责组装请求，Tauri 提供本地能力，SQLite 保存项目。生成由独立的 ComfyUI 服务完成。
- 同级 `comfyUI/` 是这台工作机的制作目录，可选。查 `README.md`、`workflows/*-API.json`、`scripts/`。这里有素材、历史试验与快照，不要整体加入 Git。
- ComfyUI 安装目录持有实际模型、插件及用户工作流。导入共绘得到副本。改共绘副本不会更新原图，服务器换模型或更新图后需重新核对副本。

## 1. 部署并确定故障在哪一层

Windows 开发机准备 Node.js（本项目验证环境 22.23.1）、npm、Rust stable MSVC、Visual Studio C++ 构建工具、Windows SDK 和 WebView2。新机器在父目录执行：

```powershell
git clone --branch studio https://github.com/LumiDust/cocanvas.git cocanvas-studio
Set-Location cocanvas-studio
npm ci
npm run tauri dev
```

已有工作树先检查改动，勿重复克隆或覆盖。Tauri 会启动 Vite（默认 1420），不必再开第二个前端。只查布局可单跑 `npm run dev`。验证本地文件、网络桥、凭据和任务恢复用桌面端。需要安装包时在仓库根执行 `npm run tauri build`，默认检查 `src-tauri/target/release/bundle/`，在目标机安装后复测连接。单独 `npm run build` 只构建前端。配置见 [tauri.conf.json](../../src-tauri/tauri.conf.json)。

这台机器也可从桌面“共绘 Studio（开发验证）”启动，脚本在同级目录 `comfyUI/scripts/Start-CoCanvas.ps1`。启动失败查仓库 `.runtime/studio-dev.err.log`。绘世安装在 `C:\ComfyUI-aki-v3`，用绘世启动器启动 ComfyUI。备用脚本 `comfyUI/scripts/Start-ComfyUI.ps1` 与绘世二选一。其他机器可使用已有服务。先在 ComfyUI 单独跑通目标图，补齐模型和自定义节点，再接入共绘。

本机无鉴权时可做只读检查，不会排队：

```powershell
$base = 'http://127.0.0.1:8188'
(Invoke-RestMethod "$base/system_stats").system.comfyui_version
$q = Invoke-RestMethod "$base/queue"
$q.queue_running.Count
$q.queue_pending.Count
$info = Invoke-RestMethod "$base/object_info"
$info.PSObject.Properties.Name -contains 'TextEncodeQwenImage21'
```

最后一项只检查示例编码器。版本、队列可读仅说明接口可达。检查依赖通过后仍需实际生成并打开结果，才能确认显存、模型组合与输出链路。不要清空他人队列或重复启动服务。

## 2. 设置连接并导入

1. 打开“设置 → ComfyUI → 新建 ComfyUI 连接”。给连接起可辨识的名字，填服务根地址。本机填 `http://127.0.0.1:8188`，选无鉴权。反代如 `https://example.com/comfy` 要保留路径前缀，去掉网页参数和末尾的 `/prompt`。按服务选择 Bearer、自定义 Header 或查询参数。密钥仅填连接凭据栏，不写入工作流、命令记录或仓库。
2. 点“测试连接”。可以选“暂不添加”后创建连接，已有可用 checkpoint 时也可选基础文生图或参考图重绘模板并填服务器模型文件名。同一服务的图像、视频工作流共用连接。
3. **服务上已保存的图**用“扫描工作流”。读取 `/userdata?dir=workflows&recurse=true`、对应文件和 `/object_info`。检查名称、正向输入、参考数量和输出类型，再勾选导入。遇到子图、控件或连线无法还原，回原图导出 API JSON。
4. **本地文件**用“添加工作流 → 导入 API JSON”，选择文件或粘贴。API 图以节点 ID 为键，每个节点含 `class_type` 和 `inputs`。普通画布 JSON 含 `nodes/links`，优先扫描转换或在 ComfyUI 用 Save (API Format) 导出。接续和超分仅支持特定画布结构。不要直接提交画布 JSON 或把整个 HTTP 请求体当作图。
5. 在“配置工作流”核对名称、输出类型、参数、参考图顺序和结果节点。保存后点“检查连接与依赖”。回画布新建对应图片或视频节点，在模型选择器明确选中刚保存的工作流，接入所需素材，先跑一条小任务。

## 3. 改造实例：Qwen 2.1 双参考三视图

先“复制工作流”并改名。保留原图和原绑定，记录节点 ID。以下取自制作目录 `workflows/Qwen2.1-参考图人物三视图-正侧背-INT8-API.json`，其他导出版本须重新核对。高级设置中的工作流、绑定、输出是三个独立 JSON。工作流栏放完整 API 图，**绑定栏**示例为：

```json
{
  "prompt": { "nodeId": "7", "input": "prompt" },
  "seed": { "nodeId": "9", "input": "seed" },
  "width": { "nodeId": "8", "input": "width" },
  "height": { "nodeId": "8", "input": "height" },
  "images": [
    { "nodeId": "1", "input": "image" },
    { "nodeId": "2", "input": "image" }
  ]
}
```

输出栏填 `["16"]`，对应 SaveImage。节点 7 的 `images.image_1` 和 `images.image_2` 分别连到 `["1",0]` 和 `["2",0]`。画布上传替换的是 LoadImage 的文件名，编码器保留连线。节点 9 的 latent_image 来自节点 8。先用两张可区分的测试图确认顺序。

- **改为一张图**。在副本移除第二条编码器图片输入及第二项绑定，检查节点 2 无其他消费者后才删除。若仅需按连线数量变化，可先试自动伸缩。唯一的 Qwen 或 H3 参考编码器、服务声明的动态端口、每个 LoadImage 只直连该编码器时才适合自动改线。共享遮罩、布局或开关保留固定连线。固定槽位有默认文件时检查服务器文件仍在，避免误用旧素材。
- **保留原提示词规则**。沿采样器 positive 回溯，避开 negative。若原输入是连线，保留上游，在支持 StringConcatenate 的服务上把旧输出接到 string_a，画布绑定 string_b，再把拼接结果接回正向输入。字段名含点号时按完整键读取。固定尺寸或种子可取消相应绑定并核对实际请求。图片默认种子 0 在调用方未指定时会随机化，复现测试用非零固定值。
- **调整 LoRA**。在“LoRA 库”按服务器同步，核对底模。工作流配置中绑定已有加载节点，画布“LoRA 与采样设置”可单独停用或恢复内置 LoRA。用两个节点共享同一模板，验证改动只影响目标节点。
- **改视频**。核对视频保存节点、可下载文件及秒数到帧数的转换，避免重复乘帧率。专用接续或超分节点各接一条视频，超分可不填提示词。见[视频节点验收](../testing/video-workflow-nodes.md)和[超分验收](../testing/comfy-stock-video-upscale.md)。

## 4. 排障和代码入口

| 现象 | 优先核对 | 仓库内位置 |
| --- | --- | --- |
| 能打开网页，测试失败 | 桌面机到服务的地址、代理前缀、鉴权及 /system_stats、/queue | `src/components/settings/ComfyConnectionDialog.tsx`、`src/features/channels/application/comfyConnection.ts` |
| 能连接，扫描为空或提示缺节点 | /userdata 权限、工作流是否已保存、/object_info 中的类名及模型枚举 | `application/comfyDiscovery.ts`、`application/comfySavedGraph.ts`、`adapters/comfyui/preflight.ts` |
| 改了提示词或尺寸却没效果 | 画布选中的工作流 ID、实际正向链路、对应输入是否由上游控制 | `application/comfyWorkflows.ts`、`application/comfyWorkflowGraph.ts`、`src/components/settings/ComfyWorkflowConfigDialog.tsx` |
| 参考数量报错或 LoRA 串到别的节点 | 绑定顺序、最小与最大数量、共享连线、任务快照 | `application/comfyImageSlots.ts`、`application/loraBinding.ts`、`runtime/comfyExecution.ts` |
| 卡在提交或完成后无结果 | 比对 prompt_id、/history/{prompt_id} 的 outputs、保存节点 ID 和 /view 下载权限 | `adapters/comfyui/adapter.ts`、`runtime/comfyExecution.ts` |

表中短路径从 `src/features/channels/` 开始。先尝试修改副本绑定。只有现有功能无法表达新节点时再改代码，补最小脱敏图测试，覆盖发现、绑定、提交副本及原图不变。改可见文案同步 `src/i18n/locales/ui/comfy.{zh,en}.json`。

提交后断线先查队列和历史。已有 prompt_id 时按原任务恢复查询，下载失败先尝试恢复结果。没有收到 ID 时也可能已入队，不要自动重发 /prompt。新配置用新任务验证。回退时切回旧工作流，保留在途任务依赖的连接。

## 5. 验证与交接

```powershell
npm run build
npm test -- src/features/channels src/features/canvas/application src/components/settings/Comfy src/features/canvas/nodes/NodeLoraPicker.test.tsx src/features/canvas/composer/NodeComposer.referenceRemoval.test.tsx
# 涉及 Rust 时另跑
cargo check --manifest-path src-tauri/Cargo.toml
```

用新画布验证合法数量能生成并打开结果，超限或缺必填图时应在提交前提示，队列不新增任务。保存重开确认工作流可再次选择。交接时分别报告构建、自动化测试、服务连通、真实生成四项结果；缺少环境就写明未测。附分支、提交、脱敏后的工作流名和节点 ID、复现操作、预期与实际、回退方式。不要附带凭据、用户素材或完整任务历史。
