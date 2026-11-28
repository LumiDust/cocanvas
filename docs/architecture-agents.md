# 多智能体与独立运行

## 两个已存在的适配接缝

共绘有独立 [aiohttp host](../cocanvas/app.py)；ComfyUI 是可离线的生成后端，DSH 是一个智能体适配器。工作台打开和本地项目保存不以它们在线为前提。

[运行时探测](../vendor/ComfyArt@2f7de453/bot/agents.py) 区分 installed、chat_supported、available。DSH 通过本机命名管道读取 hello；Codex/Claude 只执行固定 --version 探测，不启动 app-server，不宣称已经能聊天。

[状态接口](../vendor/ComfyArt@2f7de453/api/workbench_state.py) 一次返回工作区、智能体事实和 ComfyUI 可达性。生成 URL 来自 host app 配置，而不是硬编码本机安装路径。顶部 [连接栏](../vendor/ComfyArt@2f7de453/src/ui/WorkbenchBar.tsx) 只读显示来自原 Agent 配置的启用/连接事实，并跳转原 Agent 设置或原项目设置；离线时仍保留画布编辑。

## 独立存储与代理

本地 userdata、项目、聊天索引和输入素材由 --data-dir 管理；/api/comfyart 请求在本地执行，不反代回 ComfyUI 来伪装独立。生成 endpoints/生成 WebSocket 才走 ComfyUI；离线时返回明确状态。上传输入在真正提交生成前同步到后端，失败不提交。

无 torch/comfy/server 的轻量 Python 环境只需 aiohttp 与 SQLAlchemy 即可启动。原插件的媒体处理库是可选项，真正调用时缺包报告错误，而非伪造结果。宿主兼容代码保持私有，不把假 ComfyUI 模块注入整个进程。

## 生命周期

共绘不自动启动 DSH、ComfyUI、Codex 或 Claude。可用性不等于用户同意运行任务。后续增加新智能体需实现持续会话/工具/MCP transport 和协议测试；本批没有把 Codex one-shot 子代理冒充为画布多轮助手。

DSH 仍由其自身管理预设、原生 Skill、模型网关和工具。项目工作区由用户选择，已绑定会话保留快照；两端会话管理见 [双端会话](architecture-sessions.md)。
