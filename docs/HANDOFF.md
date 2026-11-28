# 交接：还差一次 DSH 重启

## 现状（2026-11-28 22:4x）

ComfyUI 侧已部署完成并在跑（`http://127.0.0.1:8188/comfyart/?project=06bebaf4`）。页面回归 `[GREEN]` 两次：本机 H3 可选、AI 入口在、零生成请求。

DSH 侧的桥模块**已写入 profile 但尚未被 Loader 装载**：

- `C:/Users/li205/.dsh/profiles/desktop/cordis.patch.yml` 有 `# >>> comfyart-workbench native DSH bridge >>>` 段，name 为绝对路径 `E:/dsh/workspace/comfyart-workbench/bridge/host.mjs`
- `.runtime/dsh-bridge.json` 不存在，`\\.\pipe\dsh-comfyart-*` 不存在
- 页面 provider 明确报 “Bridge is not mounted”，`/bot/chats/{cid}/skills` 返回 503，**不降级为扁平 Skill**

## 重启后按顺序做

1. `node scripts/e2e-dsh-assistant.mjs --project 06bebaf4`
   - 期望：`ok:true`、`hello.nativeAgent:true`、`nativeSkills.count > 0`、`session.resumeToken:true`
   - 失败时读 `.runtime/bridge-status.json`：`{stage,code,message}` 会指出卡在 loadNativeModules / listen / publication 哪一步
2. 页面里选 `DSH 完整项目助手`，在同一页发一句“优化这张卡的描述”，确认：
   - 走的是原生 Skill（不是 WB 扁平包）
   - 只在卡内出现提案，未自动出图
3. 点“采用描述”后确认可 Ctrl+Z；再让它“把步数改成 6”，走 read→propose→另存→卡上切换

## 回退

- 插件代码：`python scripts/deploy_fork.py --rollback receipts/deploy-<stamp>.json`（原目录保留为 `ComfyArt.before-workbench-*.disabled`）
- DSH 桥：删掉 profile 里 `# >>> comfyart-workbench native DSH bridge >>>` 到 `# <<< ... <<<` 之间整段，重启
- 已装工作流/Skill 用 `scripts/install_assets.py` 可重放；无关用户数据与模型未被改动

## 历史记录隔离（新增，需下一次重启生效）

桥创建的会话会出现在 DSH 历史里，因为它们是真正的 DSH Session。当前代码已做两件事：

- 会话工作目录改为 `<repo>/.workbench-sessions`，与项目聊天分组分开；
- DSH 退出/重载时，由桥把自己拥有的会话 `archiveSession` 归档；`resume` 前先解档，旧画布对话仍能继续。

已存在的四条旧记录（“工作流保存前缀修改提案”等）不会自动消失：可在 DSH 会话列表里右键归档，或等桥在下次退出时归档它本次碰过的会话。

## 已知仍需验收

- 桥在真实 Host 里 mount 完整预设后的 Skill 执行（不是目录枚举）
- `ask` 审批在真实生成请求上的拦截
- ComfyUI 重启后 MCP 有限重连（配置 maxAttempts:100）
