# ComfyArt 同页 Agent / 视频生成卡：红色复现

## 结果

**原版实际部署已稳定复现，退出码 1（RED），无源码修复。**

与用户参考一致，先在全新独立项目通过界面创建一个空视频生成器，再点击「参考生视频」：

- 当前模型 pill 显示 **MiniMax H3 / 未安装**，pill 自身的 DOM 属性为 **disabled=false**。
- 点击模型 pill 后，菜单实际存在，但内容是空的：
  ```html
  <div class="ca-menu ca-models"></div>
  ```
- 模型选项数量为 **0**。因此准确表述是「H3 选项缺席」，而非「某个 H3 option 的 disabled=true」。
- 当前生成卡的 AI 优化按钮匹配数量为 **0**。
- 空描述下生成按钮 disabled=true；这是单独记录的状态，不把它当作模型选项被禁用的证据。

## 文件与执行命令

- [可独立运行的回归脚本](<../scripts/repro-unified-ui.mjs>)
- [原版实测 JSON](<../receipts/unified-ui-baseline.json>)
- [最终实测截图](<../receipts/unified-ui-baseline.png>)

工作目录：`E:/dsh/workspace/comfyart-workbench`。实际执行的单条测试命令：

```bash
node scripts/repro-unified-ui.mjs
```

脚本直接使用已装 Node 22.23.1 的 WebSocket/fetch，零 npm 安装；默认连接 CDP `http://127.0.0.1:9224` 与应用 `http://127.0.0.1:8188/comfyart/`。
支持环境变量 `CDP_URL` / `COMFYART_URL`；测试不启动浏览器或 ComfyUI。

退出码：0 = 所有 UI 契约与隔离检查通过；1 = 契约红色；2 = 驱动/环境故障。此处最终结果是 1，不是 2。

## 连续复跑

最终脚本保持不变，两次运行均产生同样三项语义失败；随机项目与 shape ID 只用于每次隔离。

| 运行 | 独立 project | generatorID | 结果 |
|---|---|---|---|
| 第一次参考生视频复现 | `20f42839` | `shape:HjntiqWGPH9n9M5o8g0ft` | RED / 1 |
| 第二次（最终证据） | `eae8c3ec` | `shape:qIXKUW4XL8iKhyzV4nKyG` | RED / 1 |

最终运行：2026-11-28 21:34:18.137–21:34:39.052（UTC+8），**20.915 秒**。

实际红色输出（省略重复展开的模式列表与 target 列表，其完整值见 JSON）：

```text
[RED] unified-ui regression
project=eae8c3ec generator=shape:qIXKUW4XL8iKhyzV4nKyG
model=MiniMax H3 (missing from options)
PASS isolated-project: "http://127.0.0.1:8188/comfyart/?project=eae8c3ec&new=1"
PASS reference-video-mode: 参考生视频 selected=true
PASS one-empty-generator: {"count":1,"prompt":""}
FAIL h3-option-selectable: null
FAIL h3-not-marked-missing: {"option":null,"selectedText":"MiniMax H3未安装"}
FAIL prompt-optimize-control: []
PASS no-generation-or-installation: {"prompt":0,"installation":0,"otherPost":2,"protectedWrite":0}
PASS own-target-closed: true
PASS existing-target-urls-preserved: true
blocked={"prompt":2,"installation":2,"otherPost":2,"protectedWrite":0}
appAttempts={"prompt":0,"installation":0,"otherPost":2,"protectedWrite":0}
```

### 变绿条件

断言读取实际 DOM，不是固定红色快照：

1. 模型菜单中存在可点击的 MiniMax H3 选项（disabled=false、aria-disabled 不是 true）。脚本在选项出现后还会实际点击它。
2. 选中 H3 后模型 pill 与选项均不带「未安装 / Not installed」。
3. 所选生成卡有 AI 描述优化按钮（文本/title/aria-label 包含优化、optimize、enhance prompt，或 `data-testid="optimize-prompt"`）。
4. 空生成器、参考模式、零生成/安装请求、独立项目、target 清理检查仍通过。

修复后的绿灯尚待后续部署复测；本任务保持原版红色。完整 DSH 系统指令、原生 Skill 执行、工作流读改另存的行为须由后续端到端验收覆盖，本测试不以按钮出现替代这些能力的验证。

## 页面选择器与实测事件

所有四次点击均通过 CDP `Input.dispatchMouseEvent`，页面 capture listener 记录 `isTrusted=true`。没有调用应用私有 createGenerator/generate 方法，没有向 store 注入 shape。

| 步骤 | 选择器 / 匹配规则 | 实测 |
|---|---|---|
| 打开底部生成类型 | `.ca-dock .ca-split__chev` | trusted 点击 |
| 创建空视频卡 | `.ca-menu__item`，文本 `视频生成S` | 一个新 generator，prompt 空字符串 |
| 参考生视频 | `.ca-gen__modes button`，文本 `参考生视频` | `data-on="true"` |
| 当前 shape ID | `.ca-gen-card` 最近的 `[data-shape-id]` | `shape:qIXKUW4XL8iKhyzV4nKyG` |
| 描述编辑器 | `.ca-gen__prompt` | 空字符串 |
| 模型 pill | `.ca-gen__pill`，文本匹配 MiniMax H3 | `MiniMax H3未安装`；disabled=false |
| 模型菜单 | `.ca-models` | 空容器 present=true |
| 模型选项 | `.ca-models .ca-menu__item` | 0 项；H3 选项 null |
| 优化入口 | `.ca-gen button` 的可访问名称/标题/文本及显式 testid | 0 项 |
| 生成入口（仅观测） | `.ca-gen__send` | disabled=true，未点击 |

重要驱动细节：全局 `.ca-split__chev` 首项属于左上角对话操作，不是底部生成菜单，最终脚本用 `.ca-dock` 祖先消除歧义；打开的模型菜单可以合法为空，所以等菜单容器，而不是把「等不到选项」误判为测试驱动错误。

## 已观测事件对应的源码导航

以下索引仅对齐真实界面事件和数据流；红色复现建立后才阅读模型筛选链路。未进行根因干预实验。

1. 「视频生成」按钮： [Dock.tsx:54](<../vendor/ComfyArt@2f7de453/src/ui/Dock.tsx#L54>) 的 `gen(true)` → `createGenerator(editor, true)`，点击菜单入口位于 [Dock.tsx:137–138](<../vendor/ComfyArt@2f7de453/src/ui/Dock.tsx#L137-L138>)。
2. 创建并选中生成卡： [generate.ts:55–67](<../vendor/ComfyArt@2f7de453/src/generate.ts#L55-L67>) 的 `createGenerator(editor: Editor, video = false, props: Partial<GeneratorShape['props']> = {}, focus = true, from?: [number, number]): TLShapeId`。关键链路为 `const workflow = props.workflow || agentModels(video)[0].id` → `editor.createShape(...)` → `editor.select(id)`。
3. 参考模式： [GenPanel.tsx:255](<../vendor/ComfyArt@2f7de453/src/ui/GenPanel.tsx#L255>) 的点击设置 `videoMode: 'refs'`；当前卡模型列表来自 [GenPanel.tsx:50](<../vendor/ComfyArt@2f7de453/src/ui/GenPanel.tsx#L50>) 的 `installedModels(!!shape && isVideo(shape.props.workflow))`。
4. 模型数据与候选列表： [models.ts:65–66](<../vendor/ComfyArt@2f7de453/src/models.ts#L65-L66>) 声明 H3；[models.ts:97–106](<../vendor/ComfyArt@2f7de453/src/models.ts#L97-L106>) 为 `installedModels` / `agentModels`；文件存在性数据加载位于 [models.ts:85–89](<../vendor/ComfyArt@2f7de453/src/models.ts#L85-L89>)。
5. pill 与菜单分开渲染： [GenSettings.tsx:55–70](<../vendor/ComfyArt@2f7de453/src/ui/GenSettings.tsx#L55-L70>)。pill 的 tag 取决于 `!isInstalled(model.id, runOn)`，菜单项取决于 `models.map(...)`。选项点击原本走 `onPick(m.id)` → [GenPanel.tsx:283](<../vendor/ComfyArt@2f7de453/src/ui/GenPanel.tsx#L283>) 的 `update({ workflow: id })`。本次菜单空，实际事件链停在打开菜单。
6. 描述框和底部动作在 [GenPanel.tsx:264–286](<../vendor/ComfyArt@2f7de453/src/ui/GenPanel.tsx#L264-L286>)。本次 DOM 中没有优化按钮，因此没有优化点击或 LLM 调用。

原版与已部署 [GenPanel 源文件](<C:/ComfyUI-aki-v3/ComfyUI/custom_nodes/ComfyArt/src/ui/GenPanel.tsx>) 在复现前后抽查 SHA-256 均为：
`761b881ff56df6eb216711b925764e6c8e9ac0c2615bbf26d326b16820eb2344`。

## 加载前拦截、计数与项目隔离

- 在唯一自建 target 的 `about:blank` 阶段安装 `Fetch.enable`（Request stage，所有 URL），并 bypass Service Worker；随后才 `Page.navigate`。
- 所有 POST prompt 路径（含 `/prompt`、`/api/prompt`）立即 `Fetch.failRequest(... BlockedByClient)`。安装/模型下载类 POST 同样 fail，其他 POST 也采取 fail-closed。
- 加载完成后在同源页面发四个带 `X-UI-Repro-Guard-Probe: 1` 的空业务自检请求，各命中一次 fail；不是仅凭 fetch 报错推断拦截工作。
- 自检计数：prompt **2**，installation/download **2**。业务请求计数按 header 与自检区分，不依赖时序。
- 真实 UI 的 prompt POST **0**，install/download POST **0**；这两类成功放行均为 **0**。
- 另外 block **2** 个真实 POST：`/api/comfyart/mcp_page` 与 `/api/comfyart/projects/eae8c3ec/versions`。前者没有发布诊断页为 MCP 当前页，后者没有创建诊断项目版本。
- 唯一放行的写请求是独立项目的 `PUT /api/comfyart/projects/eae8c3ec` 自动保存；未向原项目写入。
- 每次运行生成新的独立诊断 project；测试不删除已保存的独立诊断项目。没有第二个 `06bebaf4` 标签。
- 自建 target `14A4F5F265E067A2B3D50F9483C80348` 已关闭且确认 absent。
- 最终浏览器仅剩原 target `815EC803EACBEB55D24C3E7FD984DFB2`，原 URL `http://127.0.0.1:8188/comfyart/?project=06bebaf4` 保持不变；没有导航或关闭既有 target。

## 截图检查与任务边界

已使用 `read_image` 实际查看最终 1440×1000 PNG：右下卡处于「参考生视频」模式，MiniMax H3 的「未安装」tag 可见，模型菜单为空白细条，未出现 AI 优化入口。

![参考生视频卡的最终红色界面](<../receipts/unified-ui-baseline.png>)

PNG SHA-256：`59ed3806c057e38d6e87d878c4ad6c0f500d358090d765b7d90ad07a85700449`。

已先读技能目录并加载 diagnosing-bugs、tdd、reverse-engineer-anything，读取工具清单；REA 用于被动 target 发现/验证。实际 UI 点击与加载前网络拦截由脚本原生 CDP 执行，未将 REA 的被动观察误记为点击。ComfyArt MCP 资源端本会话处于 disconnected，未依赖其进行生成或状态写入。

本任务只新建上述脚本、本文档及两个证据产物；未改原版/已部署源码、构建产物、用户工作流或主项目，没有生成图片/视频、模型安装下载、GPU 测试、提交或推送。为构造反馈环曾修正脚本驱动故障（about:blank 同源自检、DOM by-value、菜单祖先歧义、空模型列表），最终留存产物是两次真实 UI 的稳定语义红色。
