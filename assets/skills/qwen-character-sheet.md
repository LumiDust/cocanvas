---
name: qwen-image-2.1-character-sheet
---

# Qwen-Image 2.1 角色三视图 / 四视图提示词

为 ComfyUI 里的 **Qwen-Image 2.1 INT8** 写角色设定图提示词，并让提示词与本机已装工作流的真实槽位、裁切与输出尺寸一致。稳定标识（节点类名、模型文件名、标签 `<image1>`、画布数值）保持原文。

## 何时使用

- 用户要给角色做三视图/四视图、角色设定图、转身图（turnaround）。
- 要用现有 `Qwen2.1-参考图人物三视图-正侧背-INT8.json` 出正/侧/背三联图。
- 要把一份"四视图"需求落到本机实际能产出的版式，而不是照抄别的平台的四视图规范。

## 先分清两种"四视图"

| 名称 | 版式 | 本机能否直接产出 |
|---|---|---|
| 源 Skill 的四视图 | 单张纯白横向画布，从左到右：**胸部以上正面特写、全身正面、90° 侧面、全身背面** | 现有工作流不产出这个版式；需另建提示词与裁切 |
| 现有 Qwen 工作流的四格 | 内部 1376×768 画布上四等分：**全身正面、严格左侧面、严格右侧面、全身背面** | 能，且输出端裁第 1/2/4 格拼成正面/侧面/背面三联图 |

两者不是同一个东西。用户说"三视图"时按现有工作流给 **正/侧/背三联**；用户明确要"四视图/角色设定图"且接受胸像+三全身时，明确告知当前工作流只出三格，需要改工作流或另跑一次，不要偷偷把四视图说成已支持。

## 现有工作流的真实槽位（`Qwen2.1-参考图人物三视图-正侧背-INT8.json`）

| 节点 id | 类名 | 标题 / 作用 | 绑定 |
|---|---|---|---|
| 470 | `LoadImage` | 1. 上传任意人物参考图 | 接 `459` 的 `images.image_1` |
| 475 | `LoadImage` | 2. 四视图布局参考（不要替换） | 接 `459` 的 `images.image_2` |
| 459 | `bc1c967a-…`（子图，内容为 `TextEncodeQwenImage21`） | Qwen-Image 2.1 INT8：人物四视图编辑 | 内部 `TextEncodeQwenImage21` 的 `prompt` 为主输入，另有 `negative_prompt` 槽（当前为空）与 `resolution`（768） |
| 474 | `TextEncodeQwenImage21` | 主编码 | `resolution=768`，`image_1`/`image_2` 来自 470/475 |
| 13 | `ResolutionSelector` | 内部四格画布 1376×768 | 宽高接 `459` 与 `EmptyLatentImage` |
| 477/478/479 | `ImageCrop` | 裁正面（第1格）/ 侧面（第2格）/ 背面（第4格） | 344×768，x=0/344/1032 |
| 480/481 | `ImageConcanate` | 拼正+侧，再拼背面 = 最终三联 | `direction=right`，`match_image_size=true` |
| 461 | `SaveImageAdvanced` | 保存最终正面 / 侧面 / 背面三视图 | 前缀 `Qwen2.1_Character_Turnaround` |

要点：
- **只有两张图进编码器**：人物参考图（`image_1`，节点 470）与布局图（`image_2`，节点 475）。父图 `image_3` 及以后未连接；不要在提示词里引用 `<image3>` 及以后。
- **布局图不替换**：它提供四格姿态与构图，不提供人物外观。
- 内部四格是"正、左、右、背"，输出只取正、左、背；右侧面被丢弃。别在提示词里要求"输出左右两张侧面"，输出端已经裁掉。
- 模型：`qwen_image_2.1_int8_convrot.safetensors` + `qwen3vl_8b_int8_convrot.safetensors` + `qwen_image_2.1_vae_bf16.safetensors`；`steps=20`、`CFG=1`、`euler`/`simple`、`QwenImage21Cache device=off dtype=int4`、`resolution=768`、batch 1。

## 提示词写法（当前工作流可直接粘贴）

正文英文；用 `<image1>` 指人物参考图，`<image2>` 指布局图。结构按：参考分工 → 版式与顺序 → 姿态与尺幅 → 保真范围 → 推断边界 → 背景与排除项。

```text
Use <image1> as the only authoritative source for the character's identity, face, body proportions, hairstyle, exact hair color placement, outfit construction, colors, patterns, accessories, materials, and complete rendering style. Use <image2> only as the four-panel pose and composition layout; do not copy its mannequin appearance, line style, or colors. Generate exactly four equal vertical panels in this order: full-body front view, strict left-facing side profile, strict right-facing side profile, and full-body back view. Show the same character at equal scale and height in every panel, in a neutral symmetric A-pose with arms slightly away from the torso. Preserve all visible character-specific details without redesigning, simplifying, covering, recoloring, or replacing anything. Infer only unseen side and back details conservatively from the visible design. Plain white studio background, even neutral lighting, no scene, no props, no labels, no text, no perspective, no extra people, no duplicated or translucent figures.
```

上面这段就是工作流内置的 baseline 提示词（节点 459 的 `widgets_values[1]`），可直接沿用或按本次角色微调。微调时保持四格顺序与"严格左/右"方向词不变，否则裁切取到的格子会对不上。

### 按需求增补

- **换装**：写清新服装的剪裁、层次、配饰、鞋袜与固有色；图1仍提供身份、体型、布局与当前画风，只替换指定服装。不要让服装模特的体型、姿态、阴影或光泽迁移过来。
- **画风转换**：分析线条、脸与眼睛、发束、底色、阴影、材质、高光并写成具体描述，不写"保持原画风"。模糊与压缩噪点不作为画风保留。目标画风靠用户明确指定才启用；"这是某作品角色"不构成画风触发条件。
- **动作图/姿势图**：当前工作流不做动作图；要么另建单图生成提示词，要么明确说明现有三联工作流不出姿势图。
- **叫停重设计**：写 `Preserve all visible character-specific details without redesigning, simplifying, covering, recoloring, or replacing anything.` 这类正向约束；要排除的内容放句尾，如 `no extra accessories, no background elements`。

## 保真与推断边界

- 一张参考图没有真实侧面和背面信息。侧背是保守推断，结果是**设计提案**，不是严格 3D 重建；复杂徽记、背后绑带、不对称配件可能要第二轮多参考编辑或人工修正。
- 被遮挡结构保守延续，不声称是官方背面设计，不无依据新增徽章、纹样或裁片。
- 保身份、体型、服装结构；不锁死参考图的姿势、表情、取景、背景（除非用户明确要求保留）。
- 身份或服装细节不足：先把 `steps` 20 → 30，不要先升分辨率；仍不足再把参考编码 `resolution` 768 → 896，一次只改一个。
- 显存不足：保持 `cache=off`，内部画布降到约 0.8MP 并同步改三个 `ImageCrop` 的宽高，不要上 2K。

## 如果要真正的"胸像+三全身"四视图

现有工作流做不到，需要以下之一，且都属于**改工作流**而非改提示词：

1. 新建一条 Qwen 工作流，内部画布改为横向四格（胸像特写 + 正 + 侧 + 背），并重写裁切 x 坐标；
2. 先出三视图，再单独跑一张胸像特写，最后在 ComfyArt 画布上排版；
胸像+三全身是图像版式任务；本包不把视频模型当作静态图工作流的替代。

在没做这些之前，提示词里不要写"四格包含胸像特写"，否则模型会在四格里塞进一个特写，裁切结果就错了。

## 输出规则

- 正文英文；画面内可见文字保留原语言。
- 只改本次需求时仍给完整提示词，不只给增量片段。
- 写完提示词不等于已生成图片；用户明确要求出图且工具可用时才生成。工具不可用或未获准时如实说明，只交付提示词。
- 图文冲突时以用户明确提出的修改为准；推断补全的内容不说成用户已确认的设定。

## 本机真实限制

- 现有工作流只输出正/侧/背三联（344×768 × 3，横向拼接约 1032×768），不输出胸像特写，不输出右侧面。
- 布局图必须保留，替换它会改变四格姿态与构图。
- Qwen-Image 2.1 使用 Qwen Research License；商用前核对条款。
- Turbo 分支（`Qwen2.1-Turbo-8步文生图-INT8.json`）与原 2.1 共用编码器与 VAE，但训练 LoRA 未做交叉验证，三视图工作流仍指向普通 2.1；不要把 Turbo 的 8 步 sigmas 直接套进这条工作流。
