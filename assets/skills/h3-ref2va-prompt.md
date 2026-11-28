---
name: minimax-h3-ref2va-prompt
---

# MiniMax H3 Ref2VA 提示词 / 本机 ComfyUI 适配

把用户的画面、角色、场景、动作与声音要求，写成可以直接贴进 ComfyUI **MiniMax H3 Ref2VA** 提示词框的结构化英文正文，并针对本机工作流（ComfyUI 0.37.1，`minimax_h3_ref2va_pruned_int8_convrot.safetensors`）的参考素材槽位与标签顺序做对齐。稳定标识（字段名、标签、时间码写法、节点类名）保持原文，不翻译、不改名。

## 何时使用

- 用户要写/改 H3 视频提示词，或提供参考图、参考视频、参考音频要求"按 H3 的格式写"。
- 要在 ComfyArt / ComfyUI 里用 Ref2VA 生成多角色、场景或动作参考视频。
- 要检查一份已有 Ref2VA 提示词是否与自己实际连接的参考素材、帧长、标签编号一致。

## 先判定输入模式

| 模式 | 判定 | 结构 |
|---|---|---|
| Ref2VA（全参考） | 有参考图/视频/音频，且它们提供角色、场景、动作、风格或音色 | 六段：`subject_definitions` / `summary` / `retention_analysis` / `detailed_description` / `overall_soundscape` / `non_diegetic_music` |
| T2VA | 纯文本 | 三字段：`integrated_multimodal_description` / `overall_soundscape` / `non_diegetic_music` |
| I2VA | 一张图作首帧 | 首行首帧指令 + 三字段 |
| FL2VA | 首帧与末帧两张图 | 首行首末帧对齐指令 + 三字段 |
| L2VA | 一张图作末帧 | 首行末帧对齐指令 + 三字段 |

本包当前验收目标是 Ref2VA 权重（`minimax_h3_ref2va_pruned_int8_convrot.safetensors`）与 `MiniMaxH3ReferenceToVideo` 图。其他模式是否具备权重，以实际 /object_info、磁盘与运行校验为准；本包不宣称它们已安装或未安装。

## 标签顺序（本机真实规则，优先于直觉）

H3 没有独立解析节点，标签由 tokenizer 按**实际连接顺序**生成（`comfy/text_encoders/minimax.py`，`MiniMaxH3ReferenceToVideo` 文档字符串）：

1. 全部**参考图**先出现，按 `ref_images.ref_image_0…8` 的连接顺序编号为 `<Picture 1>…<Picture 9>`。
2. 然后每个参考视频：若该视频带音轨，先输出该音轨的 `<Audio j>`，再输出 `<Video k>`，随后每 2 帧一个单小数秒时间戳块，实际形态如 `<0.5 seconds>`（源码 `add_text("<%.1f seconds>" % block_ts)`）。
3. 最后才是独立参考音频 `ref_audios.ref_audio_n` 的 `<Audio j>`。

因此 `<Audio>` 与 `<Video>` 各自独立编号，且**同号不表示同源**；独立音频的编号可能排在视频音轨之后。原生 ComfyUI 的 Ref2VA 节点上限是 **9 图 / 3 视频 / 3 视频音轨 / 3 独立音频**。

## 在 ComfyArt 里连接素材时（与原生节点不同，必须分开说）

ComfyArt 1.3.1 的生成视频工具分两条路径：

- **内置路径**（`src/videoGraphs.ts`，`r2vGraph` → `r2v-minimax-h3.api.json`）：`reference_images` 最多 **9 张**、`reference_videos` 最多 **3 个**、`reference_audios` 最多 **3 个**；每个参考视频经 `GetVideoComponents` 自动把画面接 `ref_videos`、音轨接 `ref_video_audios`。
- **自定义路径**（吃到用户安装的自定义 refVideo 工作流时）：`@image` 与 `@image2` 合计**最多 2 张图**，再加 `@video` 1 个、`@audio` 1 个；超出的参考会被 `tooManyRefs` 拦下。

写提示词前先确认走哪条路径，并在提示词里只引用实际存在的编号。不要把"最多 9 图"写成自定义工作流的能力，也不要把"2 图"当成 H3 模型本身的上限。

### 内置路径会自动加一句保持句

内置路径会在用户正文前自动拼接：`Use <Picture 1>, ... as the reference(s) and keep them exactly as shown.`。这句可能强化对姿势、构图、背景的保留，与换动作意图冲突；影响强度尚未出片实测。因此：

- 用户要保留原图姿势时，正常写即可；
- 用户要换动作、换机位或换场景时，在 `subject_definitions` 里把 `<Subject N>` 的身份范围写清楚（脸、体型、发型、服装结构、配色），并在 `retention_analysis` 用 `partially_preserved` / `attribute_transfer` 明确"换的是什么"；
- 若内置保持句仍压住动作，改用自定义 refVideo 工作流（2 图）或用户自建工作流，并在本包里记录这次取舍，不改 ComfyArt 设置。

### 关键帧槽不等于参考图标签

`MiniMaxH3AddGuide` 的关键帧只是时间轴锚点（`frame_idx = round(秒 × 24)`，`-1` 为末帧），**不会**自动生成 `<Picture N>`。要在正文里引用某一帧，必须把该图同时接到 `ref_images`，并让编号与 `ref_image_n` 的连接顺序一致。

## 六段写法（Ref2VA）

### subject_definitions

每个需要单独追踪的素材一行，写清标签指什么、参考角色是什么、要跟随的主要特征。可见内容用 `<Subject N>`；图片本身作为首帧/关键帧/构图锚点时单列 `<Picture N>`；整段视频作为编辑源或时序结构时用 `<Video N>`；音频用 `<Audio N>`。仅用于定义角色/服装/风格/场景的图片，不单列 Picture 条目，在 Subject 定义里引用来源即可。

```text
<Subject 1> is the young woman in <Picture 1>, with long dark hair, a blue cardigan, and a thin silver necklace.
<Subject 2> is the woman whose appearance comes from <Picture 1> and whose walking motion comes from <Video 1>.
<Picture 2> is the first frame of [Shot 1], showing a woman seated beside a café window.
<Picture 3> is a storyboard reference for [Shot 1] and [Shot 2], defining their viewpoint, subject placement, and shot order.
<Video 1> is the source video for the target video edit.
<Audio 1> is the voice-timbre reference for <Subject 1> (S1).
```

标签一旦定义，在六段里含义不变。`<Picture N>` 若只是另一条定义的素材来源，写进那条定义，不另起一行。

### summary

一段短英文，以方括号任务类型开头，用 ` + ` 组合且不重复：

| 任务类型 | 使用条件 |
|---|---|
| `keyframe completion` | 图片作为目标视频的首帧、关键帧、末帧、被编辑关键帧等具体帧锚点 |
| `reference generation` | 图片/视频/音频只提供角色、场景、风格、动作、运镜、分镜等生成指导，不构成具体帧，也不是被编辑/续写的源视频 |
| `video editing` | 直接修改既有源视频 |
| `video continuation` | 从既有源视频续写、延长、衔接 |
| `audio reuse` | 完整或部分复用同一音频信号 |
| `audio reference` | 只参考音色、节奏、音乐风格、对白内容或音效质感，不直接复制 |

仅存在视频或音频文件不自动产生对应任务类型；只借运镜/剪辑/节奏时通常仍是 `reference generation`。编辑源视频且在成片里仍能听到原声，应同时写 `audio reuse`。summary 不引入新标签。编辑类以 `The target video is an edited version of <Video 1>.` 起句。

### retention_analysis

每个已定义标签一行，沿用 subject_definitions 里的含义。可见内容标记为固定英文值：`fully_preserved` / `partially_preserved` / `attribute_transfer` / `weak_reference`；音频用 `fully_copy` / `partially_copy` / `reference` / `weak_reference`。目标视频新增的动作、背景或剧情不算参考保真度损失。

```text
<Subject 1> (appears in [Shot 1], [Shot 3]): fully_preserved - ...
<Picture 2> ([Shot 1] first frame): fully_preserved - ...
<Video 1> (cut and pacing structure): weak_reference - ...
<Audio 2>: reference - the target speaker follows <Audio 2>'s voice timbre and measured delivery without copying the original signal.
```

`(Sx)` 只写在 subject_definitions 与 detailed_description，不写进 retention_analysis。

### detailed_description

正文主体，按播放顺序逐镜写：构图、主体外观与位置、环境与光、动作与状态变化、运镜、当前声音，以及参考内容**实际出现或生效的点**。`[Shot 1]` 不加时间戳；后续镜头写 `[Shot N] At MM:SS.mmm, ...`，切点严格递增且落在时长内。风格在一两句英文里先立住，再进 `[Shot 1]`。

运镜写成自然英语，包含类型 + 幅度 + 速度（`The camera pushes in with small amplitude at slow speed toward the folded letter in her hands.`）。表达完整表达的三维：类型（`Zoom In/Out`、`Push In/Pull Out`、`Pan Left/Right`、`Truck Left/Right`、`Tilt Up/Down`、`Pedestal Up/Down`、`Arc Shot`、`Tracking Shot`、`Static Shot`、`Shake Slightly/Strongly`、`POV`、`Roll Clockwise/Counterclockwise`）、幅度（`with small amplitude` / `with large amplitude`）、速度（`at slow speed` / `at fast speed`）；默认中幅常速可省。

说话人用稳定 `(S1)`、`(S2)`，多人同时说写 `(S1,S2)`；从不发声的角色不给编号。首次出现时在 `<d>` 外用类型、年龄、性别、是否在画、音高、音色、语速、口音建立身份。对白/歌词只把语言标签与原句放进 `<d>[Language] ...</d>`，原词原标点逐字保留，不翻译不改写。被参考主体开口时保留视觉标签与说话人编号：`<Subject 2> (S1) turns toward the woman and says, <d>[English] ...</d>`；同主体画外说话保持同一形式并标 `off-screen`。旁白写 `says in an off-screen voiceover`，并在每个旁白 `<d>` 后立刻说明对应在画角色嘴唇完全闭合。对白跨切点用 `<scenetrans>` 并说明音频连续；被结尾截断用 `<cutoff>`。画面内真实可见的文字（招牌、字幕、霓虹）用英文双引号包住，原样保留，如 `A red neon sign reading "营业中" glows above the doorway.`。生成类任务正文通常 350–500 英文词；对白密集时以完整说完为准，不为凑字数注水。

### overall_soundscape

1–4 句英文、一个连续段落，概括全片环境声、物理动作声与非语言人声（风、雨、脚步、布料摩擦、撞击、呼吸、笑、喘）。对白、歌唱与画面内音乐已在正文里，不在此重复。只有用户明确要求全片静音时才写 `N/A`。

### non_diegetic_music

1–3 句英文，写角色听不到、只有观众听到的配乐：乐器、速度、节奏、力度变化。不写抽象情绪词，不解释配乐的情绪功能。角色能听到的歌声、乐器、广播、电视、手机音乐属于画内事件，写进 detailed_description。没有非画内音乐时写 `N/A`。

参考音频参与时，只在与其听觉层对应的段落里说明复制或参考关系：环境与音效写进 overall_soundscape，观众专属配乐写进 non_diegetic_music。对白与歌词只在 detailed_description 的 `<d>` 里写完整，不在这两段重复。

## 表演层（让镜头真的演起来）

格式规则不能让镜头会演。凡涉及情绪、对峙或一句要落地的话，先把情绪换成可渲染事实，再拼正文。

**一条规则**：模型渲染不了情绪标签，只渲染**哪块面部肌肉、往哪个方向、多大强度、什么顺序、被哪句话触发**。五问答不全，这一拍就还没写完。

```text
✗ She is deeply sad and tears stream down her face.
✓ The inner ends of her brows lift slowly, the corners of her mouth pull down, and her chin tightens.
  Her lips part as if to keep speaking, but no sound comes out yet.
  Her eyes grow wet while the tears hold at the lower lids.
```

**三层顺序**：先定全局（风格、画幅、质感、年代、环境、特殊光、主体身份），再排镜头时间轴（镜头数、起止、机位看谁、何时切），最后放表演控制（意图、情绪变化、触发词、呼吸与停顿、禁止的提前反应）。先切镜头再放情绪拍点；反过来会得到时间正确、戏剧已死的稿子。5 秒承载 2–3 拍，10 秒 3–4 拍；20 秒五拍的一镜按拍点边界拆成四段生成。切点落在情绪转折上，读起来才是表演而不是剪辑。

**八维落点**：时间窗 `From 00:03.700 to 00:06.500, ...`；目标写成尝试（`she leans in to force an answer out of him`）而非心理叙述；情绪变化落在中段可见标记；触发句紧贴 `<d>` 前后（`as she reaches the last three words of the line, ...`）；面部与 AU 写在面部句；视线与身体写在面部句之后；声音、呼吸、停顿写在 `(Sx)` 描述与 `<d>` 之间；收束状态与禁止的提前反应写成最后一拍的最后一句。3 秒短拍保留 04+05+06+07 即可，只有转折拍才上全套。

**面部五区**：brow / eyes / nose / lips / chin。逐区问：往哪动、什么方向、多大、被什么触发。常用 AU：AU1 内眉上扬（痛、担忧、恳求）、AU2 外眉上扬（惊讶）、AU4 眉下压内聚（怒、专注、抵抗）、AU5 上眼睑抬高（警觉、震惊）、AU6 颊部上提（真笑，配 AU12）、AU7 眼睑收紧（压抑、敌意、忍）、AU9 鼻梁皱（厌恶）、AU10 上唇上提（轻蔑）、AU12 嘴角上提（笑）、AU15 嘴角下压（悲伤落在嘴上的方向）、AU17 下巴前推收紧（想说又忍住）、AU20 嘴角拉宽（恐惧）、AU23 双唇压紧（克制、控制）、AU25 双唇分开（爆发前一瞬）、AU26 下颌下落（喊、喘）、AU45 眨眼（分隔拍点）。

**强度**：`barely perceptible` / `slight` / `clearly visible` / `strong` / `at the limit of the action`。默认 `clearly visible`；只在触发瞬间升到 `strong`；整片顶格会读成一张僵住的夸张脸，几乎没有强度对比。

**三条硬规则**：
1. 先描述再校准：自然语言动作承担这一拍，AU 码只作句尾辅助子句，每镜最多三个，永远写在动作之后。`AU1+AU4+AU7+AU15+AU17+AU23` 这种堆码对模型是噪声。
2. 禁止改写成时点：否定条件很弱；写"保持什么状态"或"允许何时发生"。✗ `do not cry yet` → ✓ `her eyes stay wet along the lower lid through this beat, and the first tear slides only at 00:16.500`。
3. 情绪有顺序：**hold → break → regain control**。不要一开场就满肌张力；先用眉下压、眼睑收紧、唇压紧保持，在触发点用唇分、下颌落爆发，随即回到保持态。愤怒不是音量，是这三段形状。

**镜内拍点**：按状态变化切拍，用动词或状态命名，每拍给窗口。一拍只放一个主导变化；相邻拍至少在一个面部通道与一个身体或声音通道上不同，否则模型会把它们平均成一个表情。每拍 2.5–5 秒；短于 2 秒只留触发动作，不写完整转折。拍点窗口严格递增且落在本镜窗口内。拍名用状态或动词（`counterattack`、`self-justification`、`crack`、`voice break`、`confession`），不用形容词（`sad`、`angry`）。

**对白交付六槽**：开口前状态（`her jaw sets and her lips press thin before she speaks`）、触发句（`as she reaches the second question, her shoulders drop`）、重音位置（`the last three words come out noticeably lighter and slower`）、视线与身体（`her eyes stay on his face and her weight shifts forward half a step`）、呼吸与停顿（`one short sharp inhale between the two lines, her gaze dropping for less than half a second`）、收束（`she closes her mouth immediately and stops looking at him`）。**不要引用对白片段标重音**：双引号在本格式里留给画面内可见文字；用位置描述（`the opening words`、`the last three words`、`the second question`、`the final syllable`、`the middle of the line`）。交付描述写在 `<d>` 外、`(Sx)` 描述里；`<d>` 内只留语言标签与逐字台词。

**四个转换器**：方向（眉往上、嘴角往下）、速度（slow，不是瞬间）、抑制（想说、没说）、时点（泪只允许在之后落）。

**输出前清单**：没有裸露情绪词独立成句；每个情绪转折有时窗且严格递增、落在镜内；相邻拍至少在一个面部与一个身体或声音通道不同；强度默认 `clearly visible`、`strong` 只出现在触发点、没有整片顶格；AU 码集中在一个句尾子句、最多三个、在自然语言动作之后；重音用位置描述而非引用台词；禁止反应写成保持状态或时点而非孤立否定；弧线是 hold → break → regain control；镜头长度与拍数匹配（5 秒 2–3 拍、10 秒 3–4 拍）；目标写成尝试而非内心独白。

## 写完整稿前先对齐本机工作流

1. **帧长**：本机 `MiniMaxH3ReferenceToVideo` 的 `length` 以 24fps 帧数计，`124` 约 5 秒，训练区间约 124–362 帧；`EmptyMiniMaxH3LatentAV` 对齐 17k+5 帧网格。时间码必须落在实际帧长换算出的秒数内。
2. **画幅与参考尺寸**：`ref_image_size=match` 与 `max` 的缩放方式和参考 token 开销不同。提高参考尺寸可能改善细节，也会增加计算与显存需求；质量增益和耗时倍率需以本机实测为准。12GB 当前验收先用 `match`。
3. **无负面提示词输入**：要排除的内容写成正向句尾，如 `No subtitles, logos, or watermarks.`，不要指望 negative 框。
4. **工作流槽位**：本机主力 `H3-多角色-场景参考-六关键帧-Ref2VA.json` 有双角色 + 可选场景参考 + 6 个关键帧槽（0/24/48/72/96/-1）；换图后改该槽 `MiniMaxH3AddGuide` 的 `frame_idx`（`round(秒 × 24)`，`-1` 为末帧）并打开开关。关键帧槽不是 `<Picture N>`，见上文。
5. **特殊 token**：提示词里可直接使用 `<d>`/`</d>`（包中文原文/对白）、`<|lyrics_start|>`/`<|lyrics_end|>`、`<|caption_start|>`/`<|caption_end|>`、`<|cutoff|>`。
6. **模型分工**：H3 只出带音轨视频，不出静态图；静态角色图/三视图走 Qwen-Image 2.1。

## 交付规则

- 六段正文用英文；对白、歌词、画面内可见文字保留原语言。
- 每镜写清构图、主体、环境、动作、运镜、声音，以及参考内容实际出现的点。
- 不写剧情摘要，不留未定义的参考标签，不给与请求时长不符的时间码。
- 输出为完整可复制的一段代码块（`text`），段名与顺序固定；只提修改要求时也给完整版，不给增量片段。
- 工具不可用或未获准生成时，只交付提示词，并如实说明未生成。

## 本机真实限制（不要写成能力）

- 本机只有 Ref2VA 权重；T2VA/I2VA/FL2VA/L2VA 的提示词格式可写，但对应权重不在本机模型目录里。
- ComfyArt 自定义 refVideo 路径上限 2 图 + 1 视频 + 1 音频；内置 r2v 路径上限 9 图 + 3 视频 + 3 音频。两条路径的编号与保持行为不同，见上文。
- 不要在没有实测的情况下声称某段提示词已在 H3 上出片；写稿不等于已验证生成质量。
