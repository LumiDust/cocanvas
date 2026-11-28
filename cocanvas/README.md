# 共绘 CoCanvas 独立运行

CoCanvas 托管 fork 已构建的前端，直接复用现有项目、聊天、DSH provider、MCP 与工作台路由。浏览器、项目存储和画布素材不以 ComfyUI 或 DSH 在线为启动条件。程序仅报告连接事实，并提示手动启动离线后端；不会自动拉起 ComfyUI、DSH 或智能体。

## 启动

在仓库根目录，使用独立 Python 3.10+：

~~~sh
python -m venv .venv
# 激活虚拟环境，或者直接使用其中的 Python
python -m pip install -r requirements.txt
python -m cocanvas --host 127.0.0.1 --port 8190 --comfy-url http://127.0.0.1:8188 --data-dir ./cocanvas-data
~~~

打开 <http://127.0.0.1:8190/comfyart/>。根路径会重定向到该入口。已有 Python 环境也可执行：

~~~sh
python scripts/run_cocanvas.py --host 127.0.0.1 --port 8190 --comfy-url http://127.0.0.1:8188 --data-dir PATH
~~~

主要依赖只有 aiohttp 和 SQLAlchemy，以及它们的依赖包。启动链不执行 ComfyUI 插件入口，不导入 torch、comfy 或真实的 server 模块。未构建前端时入口返回明确的 503；请手动在 fork 中构建，程序不自动运行包管理器。

可选参数：--vendor-dir 指定 fork 根目录；--dist-dir 指定另一份已构建前端；--max-upload-mb 默认 128；--log-level 默认 INFO。默认 data-dir 是当前用户的 ~/.cocanvas。

## 持久化与宿主 interface

- data-dir/comfyart/data.db：原项目/快照版本/聊天 SQL 存储。
- data-dir/comfyart/settings.json：原设置存储。
- data-dir/users/{Comfy-User}/：独立 userdata，默认用户为 default。
- data-dir/users/comfyart/workbench/：原工作区选择模块的数据；按用户区分。
- data-dir/media/{input,output,temp}/：离线导入与已获取生成素材。

应备份整个 data-dir；它与 ComfyUI 用户目录隔离，不会自动迁移或覆盖既有 ComfyUI 数据。工作区是用户显式选择的目录；目录创建需要原工作台确认流程。

原路由同时保留 /comfyart/... 和 /api/comfyart/...，不会把本地项目或工作台路由误转发给 ComfyUI。/api/userdata 支持读写、列表、删除和 create-only 写入；路径经过本地存储根约束，Comfy-User 区分各自文件和原项目记录。默认面向可信本机用户；Comfy-User 不是登录认证。

Host adapter 只提供真实路径、用户身份、WebSocket 事件和已观察的队列状态；未知队列长度为 null，而不是伪造的 0。vendor 代码在每个应用私有的 Python namespace 中运行，不向 sys.modules 注入全局 server/folder_paths 假模块，也不会执行节点注册入口。

## 后端与离线行为

- /api/prompt 等生成 HTTP 路由直接反代配置的 ComfyUI，保留请求体、query、Comfy-User 和真实状态码。
- 提交 prompt 前先通过只读 system_stats 确认连通，再同步该 prompt 引用的本地输入素材；探测或同步失败均不提交任务，返回明确 503。
- 若连接在实际提交后中断，返回 submission_unknown、submitted:null、automatic_retry:false，提示检查 ComfyUI 历史，不谎称任务未提交，也不重试任务。
- /api/ws 是纯生成 WebSocket 反代；后端离线时握手前返回 503。
- /ws 同时承载现有本地 MCP/DSH 事件与生成事件：离线仍保持本地连接，发送 comfyart-backend 的 reachable:false 和手动启动提示；只重连网络，不拉起进程。后端在线时转发文本、二进制预览与 clientId。
- /api/upload/image 先保存真实文件；离线可导入画布。/api/view 优先读取本地文件，获取过的生成输出缓存至本地，供断线后恢复。
- DSH/MCP 使用原 provider、会话映射与命令回执；离线不模拟回复或生成成功。

## 可选媒体能力

画布素材原样导入/读取不依赖图像库。缩略图和图片附件处理需手动安装 Pillow；视频联系表需 av；PDF 渲染需 pypdfium2。实际调用缺失能力会明确失败，不以空结果替代成功。OCR/PDF 扩展 HTTP 在当前 host 中通过 ComfyUI 扩展反代；纯离线环境不执行 OCR/PDF 渲染。可按需要手动安装：

~~~sh
python -m pip install Pillow av pypdfium2
~~~

## 验证

~~~sh
python -m unittest discover -s tests -p 'test_standalone*.py' -v
python scripts/run_cocanvas_smoke.py --port 8191
~~~

集成测试使用真实 ephemeral aiohttp HTTP/WS 后端 fixture，覆盖离线启动、userdata/项目/聊天/版本跨实例恢复、工作区确认、真实 MCP 命令往返、生成输入同步、HTTP 与文本/二进制 WS 反代、压缩输出缓存、连接中断不重复提交。CLI smoke 会真正启动和停止两次 CoCanvas，验证跨进程恢复，并输出 JSON 运行证据；仅占用指定测试端口，不启动其他后端。
