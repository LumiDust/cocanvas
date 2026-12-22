# AGENTS.md — CoCanvas Studio 仓库工作规则

本文件是自动化代理与人类协作者共同的仓库契约。任何改动都按本文件执行。

## 0. 项目事实

接手部署、ComfyUI 接入和工作流改造时先读 [AI 接手指南](docs/settings/studio-ai-guide.md)。

- 技术栈：React + TypeScript + Vite（前端），Tauri 2 + Rust（桌面壳），SQLite（项目存储）。
- 派生自 Open Storyboard Canvas（commit 1bb197a99a0fea9fce386bb7de9e7bc0d615ee8c），上游基于 Storyboard-Copilot。
- 许可与署名见 LICENSE、NOTICE：任何提交不得删除上游版权与署名段。
- 包管理器 npm；Rust 工具链 stable-x86_64-pc-windows-msvc。
- 本仓库与 CoCanvas 工作台共用 LumiDust/cocanvas：`main` 属于工作台产品线，`studio` 属于本桌面产品线。两条历史互不相关，**禁止互相合并、变基或强制覆盖**。

## 1. 分支模型（硬性）

- 集成分支为 `studio`，永远可构建，**禁止直接提交**；不要向 `main` 提交本产品线的改动。
- 每个功能、修复或文档改动都从最新 studio 新建分支：
  - `feat/<kebab-name>` 新功能
  - `fix/<kebab-name>` 缺陷修复
  - `refactor/<kebab-name>` 不改行为的重构
  - `chore/<kebab-name>` 构建、依赖、配置、品牌
  - `docs/<kebab-name>` 纯文档
  - `test/<kebab-name>` 仅测试
  - `hotfix/<kebab-name>` 紧急修复，仍走同样的验证门禁
- 分支名只用小写字母、数字、连字符，长度不超过 48。
- 一个分支只做一件事；跨模块的大改先写设计说明再动代码。

## 2. 提交规范

采用 Conventional Commits：

```text
<type>(<scope>): <简述，不超过 50 字>

<正文：为什么这样改、影响面、迁移或回滚要点>

<页脚：Refs / Fixes，可选>
```

- type：feat / fix / refactor / chore / docs / test / perf / build / ci / revert
- scope：canvas / channels / agents / settings / i18n / tauri / build 等模块名
- 一次提交一个逻辑变更；格式化与业务改动分开提交。
- 禁止 `update`、`fix bug`、`wip` 这类无信息量标题。
- 不提交生成物：node_modules、dist、target、日志、截图、临时脚本。

## 3. 提交前验证（门禁）

按改动面执行，失败不得提交：

- 前端逻辑：`npm run build`（含 tsc）+ 相关 `npx vitest run <path>`
- 渠道与运行时：`src/features/channels/**` 对应单测
- Rust：在 `src-tauri` 下执行 `cargo check`
- 品牌与许可：LICENSE、NOTICE、README 的来源声明仍在
- 用户可见文案：中英文两份 locale 同步修改

## 4. 合并

- **合并前置条件：必须等用户回复验证通过。** 代理完成功能后只做三件事：在功能分支提交、推送该分支、给出一句话验证步骤。不得自行合并到集成分支。
- 用户明确表示“可以合并 / 验证没问题”后，才执行 `--no-ff` 合并并推送。未经验证的提交不得进入集成分支。
- 合并到集成分支使用 `git merge --no-ff <branch>`，保留分支提交历史。
- 合并前同步最新 studio，未推送分支先 rebase 到最新 studio，已推送分支保留历史，解决冲突后重跑门禁。
- 合并后删除本地分支。
- 禁止 force push main；禁止改写已推送历史。
- 版本号与发布单独走 `chore(release)` 分支。

## 5. 禁止事项

- 直接向 main 提交或 force push main。
- 提交任何密钥、令牌、cookie、真实用户数据。
- 删除或改写 LICENSE / NOTICE 中的上游署名。
- 把 `upstream` 当发布通道，或向其推送。
- 用 `git add -A` 夹带无关改动：提交前先看 `git status --short`。

## 6. 上游同步

- `upstream` = https://github.com/ganbo-gab/open-storyboard-canvas
- `origin` = 本项目仓库
- 同步上游：新建 `chore/upstream-sync-<date>` 分支，合并 upstream/main，解决冲突后走同一门禁与合并流程。
- 合并上游时保留本项目的品牌与许可追加段。

## 7. 例外

- 仅当 main 构建失败且必须立即恢复时，允许 `hotfix/` 直接合并；合并后 24 小时内补测试提交。

## 8. 代理执行要求

- 开始任何实现前：确认本地 studio 最新，再从 studio 建分支。
- 交付顺序固定：功能分支提交 → 推送分支 → 等待用户验证 → 合并 → 推送 studio。“先合并再汇报”属于违规。
- 每完成一个可验证的小步就提交，不攒大提交。
- 汇报进度时给出：分支名、提交哈希、验证命令与结果。
- 未创建远端仓库前，本地提交即可；创建后再推送并建立跟踪分支。
