# LoRA 库：现状与交接

分支 \`feat/lora-catalog\`（未合并）。本文记录已完成、已验证的部分，以及剩下三处接线。

## 已完成并验证

| 能力 | 证据 |
|---|---|
| 按服务器共享的 LoRA 库 | 应用内实测：19 项同步，多渠道路径同一 key |
| 读取底模元数据 | 实测 11/19 有 \`baseModel\`，如 \`sdxl_base_v1-0\`、\`minimax_h3\` |
| 自动别名（底模 + 步数 + 功能） | 单测 5 项，如 \`Qwen2.1 · 多角度机位\` |
| 能力标签自动推断 | 同上 |
| 底模不匹配拒绝提交 | \`comfyLoraGuard.test.ts\` 2 项 |
| 触发词写入提示词 | \`comfyLoraTrigger.test.ts\` 2 项，适配器在写图时拼接 |
| 受限下拉组件 | \`LoraPicker.tsx\` 已构建，未挂载 |

关键模块：

- \`src/features/channels/application/loraCatalog.ts\` — 条目模型、同步合并、能力解析
- \`loraNaming.ts\` — 别名与标签推断、家族比对
- \`loraMetadata.ts\` — \`/view_metadata/loras\` 解析
- \`loraSync.ts\` — 以服务器 origin 为 key 的同步入口
- \`loraOptions.ts\` — 下拉选项（不匹配者保留但禁用）
- \`store/loraLibraryStore.ts\` — 持久化

数据流（已通）：

\`\`\`text
extra_params.loras  →  comfyChannelJobFromRequest  →  snapshot.loras  →  适配器写 lora_name/strength
\`\`\`

## 剩余接线（三处）

1. **节点写入**：\`AiVideoNode.tsx\` / 图像节点的 \`params\` 中放 \`<LoraPicker>\`，
   \`onChange\` 写 \`updateNodeData(id, { extraParams: { ...data.extraParams, loras } })\`。
   节点数据已有 \`extraParams?: Record<string, unknown>\`（\`canvasNodes.ts:258\`），无需改 schema。

2. **生成入口合并**：确认图像/视频的请求组装是否把 \`data.extraParams\` 并入 \`request.extra_params\`。
   音频侧见 \`channelAudioGeneration.ts\` 的 \`extra_params: params\`；图像/视频需同样确认，缺则补一行。

3. **独立页**：把库从 \`ComfyUISettingsSection\` 提升为独立路由页。
   设置左侧导航项的定义位置尚未找到（\`src/features/settings\` 与 \`src/components/settings\` 均无注册表），
   需要先定位该文件再改。

## 已知陷阱

- **僵尸开发服务器**：端口 1420 被旧 \`vite\` 占用时，客户端会加载旧模块，表现为"改了没生效"。
  排查：\`curl localhost:1420/src/<path> | grep <新符号>\`，为 0 就是这个问题。
- **快照清空 prompt**：\`comfyChannelJobFromRequest\` 返回的 \`input.prompt\` 恒为空，提示词在提交时注入。
  触发词必须走 \`params\`，不能写进 \`job.prompt\`。
- **合并前需用户验证**：\`AGENTS.md\` 规定不得自行合并进 \`studio\`。
