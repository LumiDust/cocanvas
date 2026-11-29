# 统一画布实施日志

2026-11-29 发布改造进行中：顶部连接状态与工作区二次确认已实现，TypeScript build/typecheck 通过；客户端5项 + 旧助手17项通过。新增会话工作区快照及SQLite旧库增列，迁移2项通过；provider工作区/归档/history传输8项通过。Windows测试第一次报WinError32因sqlite3 fixture事务上下文不close，改contextlib.closing后通过。独立host和bridge-v2并行实现，尚未实际离线浏览器验收。

2026-11-29 03:2x 共绘（CoCanvas）第一批后端改造：
- 页面标题/index.html → “共绘 · CoCanvas”，package.json name → cocanvas，README 重写为“可独立运行的工作台 + ComfyArt fork 基座”；npm 上 cocanvas 未占用（registry 404）。
- 新模块 api/workbench_state.py：GET /comfyart/workbench/state（agents + backend 可达性 + 本项目 workspace）、POST /comfyart/workbench/workspace（未存在时先回 needs_confirmation，create:true 才 mkdir 并持久化到 user/comfyart/workbench.json）。
- 实测：state 返回 dsh-workbench available、codex-cli 0.163.0 available、claude 不可用、backend reachable version 0.37.1、workspace 未选；POST 确认 → created → readback chosen=true（.scratch/ws-demo）。
- 待办：前端接 state（状态条 + 工作区选择器）、独立 aiohttp server 与 /api 反代、Codex 适配器（仅参考 dsh-subagent-codex 的 app-server 协议）。

2026-11-29 00:0x 重启后验证 + 一处自造回归：

2026-11-29 发布收尾：独立host干净venv15项、workspace25项、provider9项、SQLite2项、native HTTP5项、原参考HTTP1项通过；前端旧助手+新WS竞态18项通过。浏览器离线交互12项通过并真实保存重载；另补首页启动检测，待最终13项重跑。DSH桥原24项（含真实Windows pipe）通过；审计追加的borrowMCP与append-only投影由桥负责人完成最终回归。原生历史时间已统一成秒数，避免ISO串进入原number字段。未重启DSH/ComfyUI，profile只加8190 origin，运行仍v1会明确提示更新。

2026-11-29 发布验证完成：前端60/60；workspace25/25、provider9/9、SQLite2/2、native HTTP5/5、standalone15/15、reference HTTP1/1；DSH桥27/27（真实Cordis+MCP+Windows/Python pipe，无跳过）。浏览器首页/工作区/离线画布保存重载13项通过、/prompt=0；CLI两次真实进程重启恢复通过。独立审计的2个P1与1个P2均已关闭。另补嵌套template.min正数不得当可空的workflow红绿测试。最终源码已构建、上游补丁356904字节；窄目录凭证特征检查完整通过。待提交与代理推送。

发布代码733b577e5f5661af475517122421bb8319a48a17已推送私有LumiDust/cocanvas，真实git ls-remote与本地HEAD一致。临时离线host和浏览器已清理；当前独立CoCanvas在8190启动，数据目录为仓库.cocanvas，生成后端配置8188，仅提醒不启动。GET /health、/comfyart/均200，标题共绘CoCanvas、frontend_built=true。当前DSH仍v1，已写8190 origin配置供下次用户重载；未声称真实v2新工作区/归档现场操作已运行。

2026-11-29 原页面配置适配：已在原BotSettings/ProjectHeader完成业务接入，原启用开关与连接检测分离，目录和原生模型未启用时也能读取，草稿probe不落盘，保存后立即刷新原侧栏/摘要；右侧独立workspace表单已删除。原入口真实浏览器17项通过（含故意错误descriptor、检查无保存副作用、保存模型开关、项目标题+工作区显式创建、重载保持、再禁用一致），Agent/GPU派发0。项目表单16项和原client22项通过，后端统一配置14项与原workspace25项通过。待最终回归、部署现有8190与代理发布。

原页面修复最终验收：原Agent设置17项与原项目离线13项均通过；前端80/80、root后端47/47、workspace25/25。线上8190已重载，settings保存false/false仍保留；bot/status和workbench/state一致回 connection_ready=true、agent_ready=false，原DSH模型25项。未强行开启任何用户开关；用户刷新后在原Agent设置保存即可立即生效。首页新挂原设置的通知使用原error store、独立Home presenter，避免tldraw ToastProvider上下文错误；真实首页重载回归已绿。

2026-11-29 DSH重启实机验收：pid50896，hello桥版本v2，原配置模块检测DSH可用、模型26；用户MCP/Agent保存开关均false，保持不变。隔离数据在8190临时运行原站点，20项工作区/Skill/归档恢复检查通过：56原生Skill、preset=ops-ptc、cwd是用户工作区快照、MCP8190、native归档HTTP读回、HTTP显式恢复native读回、只读/skills不自动解档、归档send409不派发、换工作区不迁旧会话。测试session comfyart-7978dc887c6bb3532678f48ee2ffee368bce3e5d 最后已归档；无模型/GPU调用。实机发现history capability=false，optionalService先访问未声明的ctx[key]抛出后未走ctx.get，正在用真实Cordis模块作用域回归修复。原生产.cocanvas已恢复。

重启验收代码修复完成：bridge/host.mjs optionalService改用官方ctx.get优先，避免未声明依赖的ctx[key]先抛错吞掉可选查询。真实安装Cordis插件作用域测试先RED后GREEN，覆盖provider出现/消失/更换、observation每次释放；父代理实际runtime+Pythonpipe回归28/28，provider部分能力状态10/10。当前pid50896仍执行旧加载代码、sessionHistory=false属已观察事实，待用户下次手动重载；工作区/归档20项实机通过和56Skill不受影响。原有用户MCP/Agent开关false/false保留，ComfyUI未启动。

原项目目录选择器完成：路径框旁“选择目录”打开同Modal内的磁盘/子目录浏览器，支持地址转到、上级、分页、中文空格、选择回填与Esc只关子选择器；未保存时不建目录/不绑定workspace，空名称建议目录名，手动输入/新目录确认保留。只读目录接口不读文件内容，验证本机访问和project语法，默认已选workspace或宿主cwd、不进个人home；blocking I/O在线程。真实浏览器17/17、前端联合89/89、root后端60/60（含新HTTP12项）、原workspace25/25通过；Agent/GPU0。正部署8190。

目录选择器已部署8190并实测读取C/D/E盘根与限定中文空格夹具；原MCP/Agent开关仍false/false。最终浏览器17/17再次通过（只在8194隔离数据写测试项目），联合前端89/89、后端60/60，构建通过；用户刷新原项目弹窗即可使用，不需要为目录功能重启DSH或ComfyUI。

Windows原生目录改造进行中：前端已删除自绘DirectoryPicker UI，改为后端原生选择请求；真实窗口后端由native-folder-dialog代理实现并以fake/协议测试回归，实机验证待执行。原表单+客户端28项通过，涵盖取消保留、关闭中止、单例、保存阻挡、失效旧确认，当前未宣称已部署。

Windows原生目录窗口现场14项通过：仅fixture host39844子孙native进程接受测试操作；标准#32770与DirectUIHWND/DUIViewWndClassName/SHELLDLL_DefView/AddressBand真实出现，系统取消/确认全链通过，表单关闭释放窗口、显式create:false保存和重载通过；自绘GET调用0、模型/GPU0。首次native界面断言红是框架刚创建Shell视图未就绪，验收driver等待初始化后全绿，生产helper未为测试改变行为。前端联合92/92、目标28/28通过，准备冻结部署。

Windows原生窗口最终16/16实机复验通过：含首次空路径、系统取消/确认、完整中文路径、原明确保存、重载、关闭表单释放owned窗口。使用系统IFileDialog，不再渲染自绘目录表；不创建rename/mkdir浏览操作接口。独立STA helper仅持有原生对话框，单例/来源/本机校验与同步kill+wait回归通过。只核验owned HWND/COM/HTTP，不把遮挡截图当证据，临时截图已丢弃。前端92/92通过，准备原数据服务部署。

Windows原生文件夹窗口已部署原数据8190服务：自绘UI删除；新建/重命名由系统Shell原有菜单处理，确认只回填绝对路径，原保存更改绑定工作区。实机16/16（空路径默认、取消/确认、中文路径、关闭窗口清理）、联合前端92/92、root后端80/80通过。原保存MCP/Agent false/false保持，未启停DSH或ComfyUI、未发模型/GPU任务。生产接口可用、无新增测试界面公开。

聊天两处设计优化开始：已加载frontend-design。session-status-design子代理仅拥有NativeSessionControls与新CSS/helper/tests；父拥有Composer/AgentPicker/原CSS/布局视觉验收。改动仅前端，不重启服务、不触发真实chat操作，不再在原生DSH注册验收工作区。

聊天两处设计完成：原生状态条默认中文短提示，ID/完整英文原因进入展开详情；busy/pending继续锁同步/归档，详情仍可读。Composer设置行与动作行分离，模式“对话”+DSH/模型短标签，完整名称tooltip保留，参考/参数/语音/发送有独立空间。原标题新会话标记仅无消息时显示，已开始会话不重复显示长介绍。隔离真实浏览器25项通过，320/400/760无重叠或目标横向溢出、图像/视频模式与键盘Tab通过、浅/深色检查。请求拦截确保不创建DSH工作区、不发真实模型或GPU、不改用户chat；截图只来自指定测试tab，不是桌面。当前用户服务仍在线，未重启。

聊天设计最终回归102/102、真实页25/25；已核对8190正在服务的index资源引用与本次构建一致。仅更新静态资源、未重启用户服务或中止真实聊天。同期检测到非本轮的cocanvas/backend.py与tests/test_assets_proxy.py修改，保留、不暂存、不混入此次UI提交。

共绘执行约定预设已完成：Agent菜单新增“执行方式”三档（直接执行默认/先确认/深入排查）。直接执行明确要求常规启动、打开、检查只做一次必要探测，成功即停，不预读文档、不遍历目录、不翻日志缓存历史；先确认先说明影响再执行；只有深入排查允许全面检查。约定通过原有隐形context通道随请求发送，不进入聊天气泡或用户文本；设置保存在本机。真实浏览器8项通过：默认附带直接执行、文本原样可见、切换后下一轮变更、两条发送无GPU。前端全套回归通过；静态资源已更新，无需重启服务。

执行预设最终核验：前端106/106、隔离页面8/8通过；纯指令与浏览器响应状态分模块，修复初版测试引入tldraw后进程保持运行的问题，旧测试进程已结束。该功能是共绘发送请求时附加的任务执行约定，复用已有context通道，不冒充原生system角色、不改DSH全局预设/模型推理档位；只影响后续从共绘发送的消息。当前用户页面资源与构建一致，不重启用户服务，已完成的引用会话不重跑。

素材预览修复：列表已返回215项，原图/api/view为200而/comfyart/thumb为404；远端ComfyUI素材不在独立共绘本地媒体目录，旧onError直接锁成灰图标。改为缩略图失败后图片回退真实源、视频用静音暂停的原生预览帧（不自动播放），更换src重置失败状态。素材组件3项红→绿，前端109/109，原素材代理4项、真实页面8项通过（60卡片中实际图片像素与视频解码已验证，未发模型/GPU）。此次把先前已有的素材API-only路径/同源代理兼容补丁一并复核纳入素材修复提交，不混入其它功能。仅前端资源更新，无服务重启或素材重索引。

完整Skill/实际模型菜单修复完成：真实原生目录56含5个H3，真实Comfy目录7+4项；隔离浏览器13/13通过（完整56、中文提示词/动作迁移搜索、5个H3可见、真实11文件、QwenTurbo/Ref2VA、搜索、布局、无生成/原生会话创建）。全前端123/123+typecheck通过；原工作流UI测试仅补新外部样式/库存mock并展开公开子组件，原可选择/禁用断言保留。当前用户服务未重启、未新增DSH测试工作区。

视频生成入口修复完成：`createGenerator`在无可运行视频工作流时抛错且Dock未捕获，按钮静默无效。现允许创建可编辑草稿并在未就绪时明确显示依赖，提交仍被`isInstalled`拦截。核对`workflows/r2v-minimax-h3.api.json`使用已安装`minimax_h3_ref2va_pruned_int8_convrot.safetensors`，故新增真实参考视频工作流定义，使视频按钮默认打开可运行 Ref2VA（非 FL2VA 别名）。前端126/126、typecheck、隔离页面5项通过，未提交模型/GPU任务。
