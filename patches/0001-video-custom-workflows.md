# 0001 让自定义工作流可用于视频

状态：**规格，未实施**

## 问题
ComfyArt 允许把自有图挂到 `refVideo` 等视频槽位，但 MCP 无法选中它：
- `generate_video` 传 `model: "custom:refVideo"` → `ValueError: unknown model`。
- 根因 `src/models.ts:99`：`return video ? builtin : [...builtin, ...customModels()]`——视频分支不并入自定义模型。
- 自定义 ID 常量只有 `custom:generate` / `custom:music` / `custom:model3d`（`src/customWorkflows.ts:10-12`）。

## 改动
1. `src/customWorkflows.ts`：新增 `CUSTOM_VIDEO = 'custom:video'` 与 `CUSTOM_REF_VIDEO = 'custom:refVideo'`（或统一为 `custom:<featureId>` 的函数）。
2. `src/models.ts:99`：视频分支也并入 `customModels()`，label 取文件名（去 `.json`），`refs`/`durations` 按该图的 `@image`/`@seconds` 支持情况推导；无 `@image` 的图不得出现在 refVideo 组。
3. `src/botGenerate.ts`（或视频派发处）：解析 `model` 前缀 `custom:` → 取对应 feature 的 assigned 图，走 `customGraph` 而不是内置模板。
4. 重建：`npm ci && npm run build`，确认 `dist/assets/*` 有变化且 `dist/index.html` 引用自洽。

## 验收
- `generate_video {model:"custom:refVideo", reference_images:[img], duration:5}` 返回 id，`wait_generation` 完成，产物来自该图（可用 `@save` 文件名区分）。
- 未指定 `model` 时行为不变（仍走内置 `t2v-minimax-h3.api.json`）。
- 画布 UI 的下拉与改动前一致，不出现重复条目。
- `custom_workflow check` 对三份现有图仍全绿。
- 反向：给 refVideo 传 3 张图仍按该图 `@image`/`@image2` 上限报错，不静默丢图。

## 回退
还原 4 个文件并重建 `dist`；或直接回到 `upstream.lock.json` 的归档版本。
