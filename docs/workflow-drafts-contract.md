# 页面内工作流读改提案契约

在接入 `custom_workflow` 的 read/propose/read_draft/list_drafts，或编写生成卡确认处理器时读取本契约。模块实现位于 [workflowDrafts.ts](<../vendor/ComfyArt@2f7de453/src/workflowDrafts.ts>)，公开 seam 测试位于 [workflowDrafts.test.ts](<../vendor/ComfyArt@2f7de453/tests/workflowDrafts.test.ts>)。

## 页面与 Agent 的顺序

1. 从当前页面取得 `projectId`、目标生成卡 `targetId`、实际选中的 `feature/file`。`targetId` 是画布生成卡，不是 ComfyUI 的 runOn。调用 `readWorkflowSource`；完成条件是拿到源 API graph、`sourceHash`、文件级 `modelId`。
2. 将源图交给完整 DSH Agent。模型提交 JSON 图与输出名；页面处理器补上可信项目、目标卡及源选择。调用 `proposeWorkflowDraft`，将读取时的 `sourceHash` 一并传入；完成条件是收到持久化的 `pending` record 和结构化 review。
3. 在同一页面显示 `review.humanReadable`、`review.changes`、errors/warnings。propose/read_draft 的 wrapper 更新页面 atom 或目标卡的 `meta.workbenchWorkflowDraftId`，使当前面板立即刷新；初始化/重开页面用 `listWorkflowDrafts` 恢复。
4. 用户点击确认后，处理器重新核对 record 的 `targetId/projectId` 与卡上实际 `feature/file`，再调用 `applyWorkflowDraft(id, projectId, { confirmed: true })`。完成条件是收到新文件 binding；随后仅将该 binding 绑定 record 指定的卡。MCP 暴露读路径与提案路径；确认动作留在页面。
5. 用户选择舍弃时调用 `discardWorkflowDraft`。`source_changed` 表示重新读取源图并提交新提案；保留旧提案供对照。

模块不调用 LLM、不提交 `/prompt`、不执行 graph、不设置全局工作流槽，也不修改卡。旧 `custom:generate` 的解析兼容由整合层处理。

## Interface

```ts
const repo = await createBrowserWorkflowDraftRepository({
  validateScope: ({ projectId, targetId }) =>
    currentProjectId() === projectId && isGeneratorInCurrentProject(targetId),
  // inventory?: (classes: string[]) => Promise<WorkflowNodeInventory>
})

repo.readWorkflowSource({ feature, file }): Promise<WorkflowSource>
repo.proposeWorkflowDraft({ feature, file, workflow, name, targetId, projectId, sourceHash? }): Promise<WorkflowDraft>
repo.readWorkflowDraft(id, projectId): Promise<WorkflowDraft>
repo.listWorkflowDrafts(projectId): Promise<WorkflowDraft[]>
repo.applyWorkflowDraft(id, projectId, { confirmed: true }): Promise<WorkflowBinding>
repo.discardWorkflowDraft(id, projectId): Promise<WorkflowDraft>
```

- `validateScope` 返回 boolean 或 Promise<boolean>；每次校验读取当前 editor 状态。browser adapter 另外检查 URL 的 `?project=`，并在异步 resolver 返回后复核。列表过滤已失效/越项目的 target；损坏记录返回结构化错误。
- `feature` 为运行时白名单 `CustomAction`。可注入的 features 只收窄白名单。源 `file` 是 `.json` basename；`name` 是 basename 或带 `.api.json`/`.json` 的名称，保存时形成 stem。分隔符、目录逃逸、编码分隔符、控制字符、Windows 保留名均在存储前检查。
- 默认 inventory 对图内去重排序的 class 分别 GET `/object_info/{class}`，使用原 `checkWorkflow` 加额外严格校验。生成卡使用其他后端时，传入该后端的 inventory adapter。
- 测试/其他宿主可使用同步工厂 `createWorkflowDraftRepository({storage,checkWorkflow,inventory,validateScope,features?,newId?,now?})`。这是相同 Interface 的另一个 adapter，不调用浏览器依赖。
- `createWorkflowDraftUserdataStorage(comfy)` 将现有 userdata helpers 接至该 seam，额外提供 create-only HTTP 协议与 Web Locks。

### 结果字段

```ts
WorkflowSource = { feature, file, workflow, sourceHash, modelId }
WorkflowBinding = { feature, file, modelId }
modelId = `custom:${feature}:${encodeURIComponent(file)}`

WorkflowDraft = {
  version: 1, id, status: 'pending' | 'applied' | 'discarded',
  feature, file, name, projectId, targetId, sourceHash, workflowHash,
  workflow, review, createdAt, updatedAt,
  application?: { file }, result?: WorkflowBinding
}
```

`draft.file` 始终是源文件；`result.file` 才是应用后新文件。`workflow` 保留 JSON 提案，包含格式错误的图时也可生成 invalid review。`sourceHash`/`workflowHash` 为 canonical JSON 的 SHA-256：键顺序与空白不影响哈希，输入值、节点、连线、元数据和数组顺序会影响。

```ts
review = {
  valid, errors: [{ code, message, nodeId?, input? }], warnings: [...], markers,
  changes: [{ kind, nodeId, input?, before?, after?, text }],
  summary: { nodesAdded, nodesRemoved, nodesChanged, inputsChanged },
  humanReadable
}
```

`kind` 为 node-added / node-removed / node-class-changed / node-metadata-changed / input-added / input-removed / input-changed / graph-changed。machine fields 保留完整 before/after；human 文本中的单个值最多预览 180 字符。

### review 与错误分支

- 校验非空 API 图、节点形状、有限 JSON 值、最多 10,000 节点、100 层嵌套及 5,000,000 字符 review 限额。直接数组输入按 `[nodeId, outputIndex]` 连线解释。
- 校验 dangling link、非整数/负端口、环、已提供输出元数据的端口范围与类型，以及 inventory 提供的必填输入、基础 widget 类型和选项。动态节点语义、模型资源存在性与运行结果属于执行层验证。
- 已选 class 在 object_info 缺失产生 `unknown_class`；请求失败产生 `inventory_unavailable`。每次 apply 重新读取 inventory 和原 marker checker 的结果。
- 原 checker 的 errors/warnings 以 `marker_check` / `marker_warning` 保留；额外 guard 要求 `@prompt`/`@lyrics` 对应认可的 literal 文本字段，`@size` 对应 literal width/height，数值标记对应认可的数值字段。linked 输入产生 `marker_linked_input`，无认可字段产生 `marker_unsafe_input`；`negative_prompt` 和 `ref_image_size` 不是文本回退槽。
- `confirmation_required`：留在预览状态，等待页面确认。`validation_failed`：details 中含完整 review，状态保持 pending。`scope_mismatch`：重新获取当前目标卡/项目。`draft_corrupt`：记录字段或 graph hash 不一致。
- `source_changed`：源图与提案基线不同；不创建 workflow 副本。apply 在 review 后和真正保存前再检查源哈希。已 applied 的重复调用验证已保存副本 hash 后返回原 binding。

## 持久化、命名与竞争

- 源/副本：`comfyart/workflows/<feature>/<file>`。提案：`comfyart/workflow-drafts/<encoded-projectId>/<draft-id>.json`。全部生产 I/O 走浏览器 userdata helpers/HTTP，没有 Node fs。
- propose 只持久化提案。apply 避开源文件和已有大小写等价文件，依次选择 `name.json`、`name-v2.json`、`name-v3.json`；保存后读回 hash，再将状态设为 applied。舍弃只改变提案状态，不删除文件。
- 同一 JS runtime 的 mutations 串行化；浏览器有 Web Locks 时同源标签共享 mutation 锁。新图 POST `/userdata/{encoded-path}?overwrite=false&full_info=false`；409 重新选版本，其他 HTTP 失败保留 pending 并抛 `storage_create_failed`。旧 adapter 只有 writeUserText 时依赖 mutation 锁与保存前查重，注入 adapter 可提供更强 create 语义。
- 当前后端证据：[user_manager.py:394–425](<C:/ComfyUI-aki-v3/ComfyUI/app/user_manager.py#L394-L425>) 在存在文件时返回 409，OSError 返回 400；实现为 exists → await request.read → tempfile → os.replace，而非 exclusive create。因此这是 create-only 协议加应用锁，不是跨进程绝对原子保证；外部不参与锁的写者仍有竞态窗口。
- workflow 副本与 draft 状态是两次写入。pending 的 `application.file` 记录应用计划：副本成功但最后状态写失败时，重试核对 hash 并完成原副本，不额外生成版本。中途舍弃可能留下未绑定副本；模块保留原件和审计记录。

## 验证

在固定 ComfyArt 源目录运行：

```sh
node --experimental-strip-types --test tests/workflowDrafts.test.ts
npm run typecheck
node node_modules/typescript/bin/tsc --ignoreConfig --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution bundler --jsx react-jsx --types node,vite/client --allowImportingTsExtensions tests/workflowDrafts.test.ts
```

纯 repository/存储协议测试使用 Node 22 的类型剥离与内存 adapter。已安装 Vite/rolldown 时，附加用例在内存 bundle 默认 browser factory，走真实 marker checker 与 userdata helper；缺少 bundler 时该用例标记 skipped，其余测试照常运行。测试不向运行中 userdata 写夹具，不安装节点、不运行 graph。真实多标签、外部进程并发及远端 backend 的 inventory 仍需整合环境验收。
