# 共绘发布交接

## 独立程序

在仓库根安装 [requirements](../requirements.txt)，构建受管分支前端后运行：

~~~sh
python -m cocanvas --host 127.0.0.1 --port 8190 --data-dir .cocanvas --comfy-url http://127.0.0.1:8188
~~~

访问 <http://127.0.0.1:8190/comfyart/>。后端离线不影响画布与本地项目；原“Agent 设置”负责连接/模型检测和启用保存；原项目标题旁“项目与工作区”负责项目名称和目录。顶部仅为只读摘要，不再有第二个配置表单。目录不存在时明确二次确认。不自动启动DSH/ComfyUI。

## DSH桥更新

[桥协议](../bridge/protocol.md) 给出绝对路径profile insert及8190 mcpOrigins示例。源码已具备bridge-v2；当前DSH仍跑旧模块时页面会显示待更新，选择工作区后的新对话也会检查能力。

用户择机手动重启DSH后：

1. 重新检测应显示bridge-v2。
2. 在共绘选择名称和目录，新建DSH对话，确认DSH侧出现真正Workspace及该Session。
3. 两侧归档/恢复应对同一个Session起效。读消息/同步/退出不自动解档或归档。
4. 共绘“同步DSH记录”读已绑定的原生用户/助手文本；完整工具详情在DSH。

旧会话沿用原cwd，不迁移到新选择目录，也不会导入任意当前Desktop对话。旧“专用cwd等于分组”“退出即归档”“任何读取先解档”策略均已废弃。

## 验收与代码

实证与边界见 [STATUS](STATUS.md)，可重复命令见 [README](../README.md)。浏览器回归脚本为 [e2e-standalone-ui.mjs](../scripts/e2e-standalone-ui.mjs)，运行时需独立CoCanvas和本机CDP浏览器；它只对新测试项目进行操作、结束关闭自建标签、生成请求为0。

已创建私有仓库 [LumiDust/cocanvas](https://github.com/LumiDust/cocanvas)。推送使用仓库级127.0.0.1:7897代理；本地凭证和测试data/截图不进入git。
