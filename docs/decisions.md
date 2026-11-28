# 决策记录

每条都写「当时的选择 + 为什么 + 代价」。后来的读者不该靠猜。

## ADR-1 fork-with-patches，不重写画布
**背景**：需要画布 + 多轮对话 + 现有 ComfyUI 工作流三者共享状态。
**决策**：以 ComfyArt 固定 commit 为基座，改动用 `patches/` 独立补丁表达，仓库不 vendored 上游源码。
**理由**：画布/多人协作/MCP 语义是上游已经跑通的部分，重写只会得到第三个半成品。
**代价**：必须跟上游同步；补丁越界就要提 PR 或长期维护分支。

## ADR-2 项目状态必须能从对话读写
**背景**：只在 UI 里存在、对话看不到的状态，会让两边各说各话。
**决策**：每个能力都要有 MCP 工具的读路径（`get_canvas`）和写路径（`add_text`/`update_shapes`/`custom_workflow`），并以「重开页面后仍一致」为验收。
**代价**：任何新功能都得同时设计工具契约，不能只做界面。

## ADR-3 上游固定 + 校验哈希，媒体不进 git
**背景**：上游仓库 40MB，主要体积是宣传视频和 GIF。
**决策**：`upstream.lock.json` 锁 commit 与归档 SHA-256；`scripts/fetch_upstream.py` 拉取并校验，提取时跳过 `docs/media`、`docs-site/images`。
**代价**：首次安装需要网络；离线环境要自己放好归档。

## ADR-4 标记校验必须带 linked 负向用例
**背景**：`customMarkers.textKey` 在首选字符串键未命中时会回退到「唯一剩余字符串输入」，`check` 依然返回 `errors: []`。
**决策**：任何 `@prompt`/`@size` 标注，验收必须包含「把标记故意打在 linked 节点上」的负向用例，并记录它写错到哪个字段。
**代价**：多写一个测试；省下的是「提示词被写进 `ref_image_size`」这类静默事故。

## ADR-5 自定义视频选择权归还上游，不在本地硬改 dist
**背景**：`src/models.ts:99` 视频模型列表不并入 `customModels()`，MCP `generate_video` 无参数可选自定义 refVideo 图。
**决策**：以补丁形式记录修改规格（`patches/0001`），由能重建 `dist` 的一方实施；本地不手改已构建产物。
**代价**：缺口短期存在；换来的是不产生「构建产物与源码不一致」的暗雷。

## ADR-6 依赖隔离走 sys.path 叠加，不动全局 site-packages
**背景**：ComfyUI 运行时同时被 H3/Qwen/LoRA 等多个扩展依赖，升级 torch/numpy 是灾难。
**决策**：缺失包 `--no-deps --target` 装到独立目录，启动脚本在进程内插到 `sys.path` 前部；基线版本落盘为 `python-before.json`。
**代价**：启动必须走专用入口，直接双击原启动器会缺依赖。
