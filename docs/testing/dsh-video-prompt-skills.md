# DSH 视频 Skill 验收

## 在独立的 Windows 开发实例验证

前提：当前目录为功能工作树，已安装项目依赖、Rust MSVC 和 WebView2；本机 `127.0.0.1:1426` 未被占用。无需启动 ComfyUI，不需填真实供应商凭据。以下 PowerShell 命令仅将开发实例连接到单独的本机端口，并给它单独的应用标识及 WebView 数据目录。不替换正式版或其快捷方式。

```powershell
$conf = @{
  identifier = 'com.lumidust.cocanvas-studio-dsh-skill-test'
  build = @{
    devUrl = 'http://127.0.0.1:1426'
    beforeDevCommand = 'npm run dev -- --host 127.0.0.1 --port 1426 --strictPort'
  }
} | ConvertTo-Json -Depth 6 -Compress
New-Item -ItemType Directory -Path .runtime -Force | Out-Null
$cfg = Join-Path (Resolve-Path .runtime) 'dsh-skill-test.tauri.json'
[IO.File]::WriteAllText($cfg, $conf, [Text.UTF8Encoding]::new($false))
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path (Resolve-Path .runtime) 'dsh-skill-test-webview'
.\node_modules\.bin\tauri.cmd dev --config $cfg
```

1. 新建空白画布，添加 **AI 文本生成** 节点。选择该节点，从 **写词技能 → 管理技能** 点 **导入本机 DSH 视频 Skill**。Dust 样本预期是 7 个原技能和 10 份文字参考；重按不重复导入、不覆盖现有编辑。
2. 勾选 `minimax-h3-first-person-shorts`，选择附录 `first-person-v3.md`，可再勾选第二项技能，按确认。填写测试请求，保存后重开画布，确认选择仍在。在有自愿配置的测试文本模型时，可以预览请求，只应含选中的技能和参考；手动生成返回文本，不应创建视频任务。不要为了这一步复制正式凭据。
3. 点击“清空”并确认，确认底层文本请求仍与旧行为一致。若删除选中的 Skill，重新生成应明确停止并提示选择，不回退为普通请求。Agent 的 `/` 列表也可明确选这些 Skill，但其作用仅是写词指导，不能启用执行工具。

## 边界

- 工作区 Skill 正文与选择的附录在发起文案生成时进入所选文本模型的请求。不会自动用其它 Skill、打开其链接或执行脚本。
- 导入范围为 7 份指定 `SKILL.md` 和 10 份显式列出的提示词文本参考（全文读取上限 32 KiB / 文件）；不读取 DSH 配置、私有素材、资产清单或执行文档。每项技能的正文+单份引用的请求指导总长上限为 32,000 字符。导入会忽略外部 URL、本机路径、识别到的凭据和可执行示例。
- Skill 与普通用户 Skill 共用管理器和文档，附录元数据单独按 Skill ID 保存，使旧版仍可读原文档。旧版不会理解附录，也不会在 AI 文本节点应用新的 Skill 选择。安全验证应使用隔离实例；正式安装未被替换。
- “导出 Markdown”沿用旧版正文格式，不包含 DSH 引用元数据。可从原 DSH 重新导入受支持的参考；本功能不是整套 DSH 执行环境的迁移。
