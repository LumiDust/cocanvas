# 共绘 CoCanvas 发布验证（2026-11-29）

## 这次实际运行了什么

独立程序在 8190 使用自己的数据目录；生成 URL 指向未监听的65534端口，故离线行为与本机ComfyUI恰巧开着无关。没有启动ComfyUI/DSH，没有模型请求或GPU生成。

- 干净Python3.14.6环境仅安装aiohttp3.14.5、SQLAlchemy2.1.9及其依赖。15项真实aiohttp集成覆盖本地项目/userdata/素材、HTTP/文本+二进制WS代理、MCP离线事件、压缩输出缓存、提交状态unknown不重试、可选媒体库缺失明确报错。
- CLI smoke确实启停了两次独立进程；项目与userdata跨进程恢复200，dist200，离线prompt503 submitted:false，纯生成WS离线503。
- 浏览器13项通过（含项目选择首页启动检测）：离线首屏、工作区未确认不绑定、修改输入废弃确认、显式create=false/false/true、创建后读回、真实MCP离线编辑、项目保存、重载恢复、零生成请求及无未处理JS异常。
- [工作区HTTP和存储套件](../vendor/ComfyArt@2f7de453/tests/test_workbench_state.py)：25项通过，含真实Windows线程/多进程锁竞争、跨用户/项目隔离、只读不建目录、严格布尔与原子替换失败保留。
- [SQLite会话工作区迁移](../tests/test_chat_workspaces.py)：2项通过，旧对话无损增列，新对话保留选择时快照。
- [原生Provider](../tests/test_workbench_dsh.py)：9项通过；旧桥工作区能力缺失明确失败，不默默忽略用户目录。
- [原生会话HTTP](../tests/test_native_chat_api.py)：5项通过，验证DSH侧归档读回、显式恢复、严格布尔/用户归属、文本/标题/时间投影，以及history await期间开始新回合的保护。
- 前端工作流、同页助手、选择器、工作区client回归60/60通过；新增WS-turn_start先于旧HTTP快照返回时的红绿测试，防止活跃回复消失。
- 原生桥27/27通过，包含真实已安装DSH模块、scoped MCP tools与Python↔Windows pipe，未请求模型；其余端到端真实宿主操作见下述边界。

## 发布前独立审查

已识别并修复的重点：历史HTTP快照覆盖WS活跃回合；Desktop先恢复Session后缺失动态画布MCP；压缩replacement摘要被当作用户历史。具体证据/收尾回归写在 [findings](../findings.md) 和 [progress](../progress.md)。

## 当前运行环境与诚实边界

- 重启后本机DSH的hello已为bridge-v2，工作区/显式归档恢复已在真实Host通过；可选原生历史读取仍受本页下方记录的源码修复加载状态影响。
- profile已增加8190 MCP origin，但改配置不等于运行中模块已更新。页面会明确提示旧能力版本。
- 原生历史为有界用户/助手文本快照，工具详情保留在DSH，非所有原生事件/界面的实时镜像。
- Codex/Claude仅检测安装，聊天通道尚未适配；“已安装”与“已连接”不混用。
- 多用户目录/索引在本地按Comfy-User隔离；默认本机可信用户接口，不是远程登录认证系统。
- Windows锁实际跑过，POSIX flock分支尚未实机运行。媒体处理可选库缺失会报错；离线只保证本地或已缓存素材。
- tldraw许可提示与上游条款保留。构建有上游大分块/eval提示，未通过篡改许可或构建器隐藏它们。

## 运维与回退

独立启动参见 [README](../README.md)，备份整个data-dir。停独立CoCanvas不等于停止ComfyUI/DSH。

插件兼容模式使用 [部署脚本](../scripts/deploy_fork.py)：默认预演，显式apply且需要停服；保留disabled备份和收据，rollback只换插件代码，不修改用户数据/权重。

2026-11-28的ComfyUI插件A/B/C/D测试是旧版本历史，不是本轮独立架构的GPU复测。本轮零GPU任务。

## 原页面配置适配回归

用户截图指出旧“Agent设置”早退隐藏目录、侧栏关闭与新增摘要假就绪的问题。已统一原bot/status、原settings草稿检测、state和agents事实；工作区移回原ProjectHeader设置。原入口真实浏览器17项通过（未启用也检测、错误descriptor草稿不污染保存值、模型选择和保存即时生效、项目/工作区确认、重载保持、再次禁用同步），Agent/GPU派发0。原项目弹窗16项、原助手/配置client22项、新配置后端14项通过。联合回归前端80/80、root后端47/47、workspace25/25；首页/离线原项目13项重新通过。线上原settings保持用户保存的开关，与原bot/status、摘要的启用事实一致。

## 2026-11-29 重启后的现场核验

DSH已加载bridge-v2，模型目录26、原生Skill56。真实选目录→原生Session与完整预设初始化→显式归档/恢复20项通过，测试会话最终归档，模型/GPU调用0。原开关false/false保留，工作台恢复在8190。

另发现实机hello.sessionHistory=false：历史模块获取先读未声明依赖的 ctx[key] 会抛错，导致同一 try 中的官方 ctx.get(key) 未执行。已改为先用官方可选服务查询，再独立兼容普通上下文；新增真实 Cordis sibling provider/consumer 作用域回归已红→绿。当前进程仍运行修改前的闭包，需下次用户手动重载才生效；不把原生历史同步列为本次现场通过。

此次桥回归28/28（包含实际安装的Cordis与Python/Windows pipe）和Provider10/10通过；状态检测会显式提示 sessionHistory=false，不把桥版本v2等同于全部可选能力。

## 原项目弹窗目录选择器

工作区绝对路径旁新增“选择目录”，可切换磁盘、进入子目录、返回上级、输入地址转到及分页。选择只回填当前草稿，工作区名称空时以目录名建议；取消或Esc不保存，不上传文件或创建目录。仍需原“保存更改”才绑定工作区；手动路径和新目录确认创建保持原行为。

真实页面17项、前端联合89项、root后端60项通过（目录HTTP12项）；读目录仅本机身份、只列直接子目录，不读文件内容、不递归，默认不遍历home。
