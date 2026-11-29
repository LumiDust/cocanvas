# 统一画布发现

- 用户截图显示参考生视频模式中 MiniMax H3 被标为未安装，真实症状需以界面与运行时重现。
- 当前新 Git 仓库只有资产与脚本，上游改动规格尚未实施；既往 check/install 与少量出片不等于统一创作交互已具备。
- 现有部署固定 ComfyArt 1.3.1；本轮保留许可行为、现有项目数据和资源释放语义。
- 用户澄清核心价值是 DSH 的原生 Skill 与系统指令，而不是单纯调用同一大模型。最终主路径应为 ComfyArt 页面 → 项目 DSH Agent → 喜鹊/模型与画布工具；停止把新增 AI 能力设计成另一套独立直连模型的简化聊天。
- 旧调研已发现 ComfyArt 的 DSH 适配会创建 MCP-only overlay；接入时需验证有效 Skill/工具目录，而不只看 provider 名称。

## 2026-11-29 发布改造
- 独立 host 正在以显式 adapter 复用 vendor 路由，/api/comfyart 必须留在本地；生成相关才反代。
- 原型把 Codex --version 成功当聊天可用是错误信号：需拆 installed/chat_supported/available。
- 原型工作区读会 mkdir、跨用户共用project键、create真假不严格，正在修存储与接口测试。
- DSH桥的 session_state/archive/unarchive 虽有分支但不在 op whitelist，实际永远 Unknown operation；自动 unarchive 会覆盖用户归档意图，改为明确恢复动作。
- 前端将连接状态与工作区设置收在顶部窄栏，二次确认绑定当前名称/目录，输入变化取消旧确认，不使用假状态点。

## 发布前独立审计
- P1：Desktop先激活CoCanvas既有Session时借用live Agent不重装动态workbench MCP，会失去画布工具；已用独立MCP lease修复，真实Cordis双桥27/27测试与独立审查通过。
- P1：HTTP原生历史读在await期间有WS新回合，会覆盖busy与streaming消息。已以最终DB/ACTIVE重校验+前端per-chat activity epoch修复；HTTP真实fixture+前端deferred snapshot红绿验证。
- P2：原生history仅筛event.type会暴露model-only的surfaceOp=replace压缩摘要；限定append-human transcript，已修复并经append/replace红绿回归。
- 浏览器交互13项通过（新增首页检测）（独立8190、后端不可达）：确认前不绑定、改输入废弃确认、确认创建、MCP离线编辑、保存重载，/prompt=0。headless截图表面黑屏，改用独立普通浏览器视觉检查，交互数据与图片证据分开记录。

## 原页面配置适配（用户两张截图，2026-11-29）
- 实测原 settings 保存 enable-mcp=false/enable-bot=false；原bot/status早退返回providers=[]，新增state却独立probe桥并agent_ready=true。这是两套业务事实，不是用户路径配置失误。
- 修复 seam：原bot/status、draft probe、workbench/state和agents统一collector；前端loadProviders同时hydrate settings/providers，保存后刷新同一snapshot，原BotSettings接DSH描述文件/原提供方模型和未保存草稿检测。
- 顶部原“连接与工作区”可编辑浮层已移除，改只读摘要打开原Agent设置/原项目设置；工作区加入ProjectHeader单挂Modal，项目名称与工作区名称各自持久化。
- 新增前端原入口3个RED已GREEN，并补迟到disabled检测不得覆盖新保存激活回归。首页原Agent设置之前只有触发器而未挂Modal，已补同原有组件与错误展示。

## 原项目路径目录选择器
- 采用原Modal内嵌主机目录浏览器：浏览器showDirectoryPicker只返回句柄/相对名，不给服务器工作区所需的绝对路径；原路径框旁按钮直接读取本机只读目录接口，保持手工路径与原保存确认。
- 选择只回填路径；workspace名称空时建议最后目录名，不改项目名称，不创建目录或绑定工作区。取消/原Esc栈仅关子选择器，迟到响应忽略，输入新地址未“转到”前禁用旧位置选择。
- 真实页面17项通过：默认根目录与磁盘、中文空格目录、进入/上级、取消0写、使用只回填、原保存create:false一次、重载保留；Agent/GPU调用0。首个验收脚本错误来自JS选择器转义，修正后17项全绿，并非页面异常。

## 改为 Windows Shell 原生文件夹窗口
- 上轮自绘方案仅考虑浏览器无法回传绝对路径，遗漏了本机后端可直接打开IFileDialog；用户明确要使用系统原有新建/重命名/右键/地址栏，因此删除自绘目录UI，不添加自建rename/mkdir浏览操作。
- 主表单通过本机POST请求选择路径；系统取消保持原草稿，绝对路径成功回填后仍需保存更改。请求单例、关闭/换项目中止，避免旧系统窗口回填新表单。

## 聊天状态与输入栏设计基线
- 用户两箭头分别指向header raw history_unavailable英文段落和footer所有控件挤在一行；现Composer在约360px内同时放“Agent”模式、长DSH标签、参考、参数、语音、发送，white-space:nowrap且AgentPicker重复用mode样式导致空间竞争。
- 配色沿用白#fff/浅灰#f5f5f5/深文字#1a1a1a/细线#e7e7e7/蓝#3b82f6；部分历史能力用克制琥珀，不等同于整个会话故障。字体沿用Inter/系统Segoe UI，标题13px正文12px辅助11px。
- 不引入新的设置面板：原头部状态条+可展开技术详情；原Composer两层横向分组、provider/model文本可缩、右侧发送固定。实际页截图仅CDP指定测试tab，不再桌面截图。

## Skill完整性与真实模型目录
- 直接读取已存在项目4857ccae会话4644a96e73ec4998b08893dffe09df5d的原生Skill目录：56项，包含5项H3提示词Skill；原斜杠菜单slice(0,8)且仅name匹配导致后排技能不可见/中文难搜。改为共享原生列表，完整滚动和名称+说明匹配，保留native调用。
- 当前ComfyUI实际文件：diffusion_models7项、checkpoints4项；旧库存仅读diffusion且忽略目录、初始未知当已安装。新snapshot保留folder+filename与加载/失败状态；实际文件与工作流选项分开，Ref2VA不伪装FL2VA、checkpoint不冒充UNET。菜单使用原ca字体、边距和对比度，可用选项优先、文件库存可搜索、未就绪模板默认折叠。

## 视频按钮无效的根因
- `generate.ts:createGenerator` 在 `modelCandidates(video)` 无 available 时抛 `No available video workflow`；`Dock.tsx` 的 `gen` 未捕获，异常只进控制台，界面无反馈。
- 旧 `isInstalled` 在库存未知时返回 true，掩盖了缺 FL2VA；真实库存上线后 T2V 模板不再可用，问题暴露。
- 已安装 `minimax_h3_ref2va_...` 对应 `r2v-minimax-h3.api.json`（第123行 UNETLoader 正是该文件），但 VIDEO_MODELS 只定义了 T2V/FL2VA。新增 Ref2VA 定义并按 feature→refs 模式分派后，参考视频可真实执行；T2V 仍保持未就绪而非伪造。
