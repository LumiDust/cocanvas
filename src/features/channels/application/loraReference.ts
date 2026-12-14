// Public model cards and locally checked workflow descriptions. Match exact stems only.
// Each short label is also a fallback when the model merely repeats the filename.
const references: Record<string, [string, string]> = {
  // https://wutheringwaves.wiki.gg/wiki/Denia
  'denia v0.9 illustrious-000028': ['鸣潮达妮娅 · 角色外观还原 · Illustrious v0.9', '还原《鸣潮》角色达妮娅的外观，适配 Illustrious。'],
  'denia_(wuthering_waves)': ['鸣潮达妮娅 · 角色外观还原 · Anima', '还原《鸣潮》角色达妮娅的外观，适配 Anima。'],
  'daniya': ['Daniya · 角色外观参考 · SDXL（出处待核实）', '仅确认角色标签及 SDXL 底模，不能据拼写推断作品或角色中文名。'],
  'robertlu1021_eyjafjalla_arknights_v3.0-000010': ['明日方舟艾雅法拉 · 角色外观还原 · SDXL v3', '还原《明日方舟》艾雅法拉的角色特征。'],
  // https://koihime.fandom.com/wiki/Sousou_Moutoku
  'karin-koihime_musou-anima-prev3': ['恋姬无双曹操（华琳）· 角色还原 · Anima', '华琳是《恋姬无双》中曹操的真名，适合生成该角色。'],
  // https://huggingface.co/LyliaEngine/anima-highres-aesthetic-boost
  'anima-highres-aesthetic-boost': ['高分辨率插画美感增强 · Anima', '高分辨率绘图的审美风格增强，不是放大图片尺寸的超分模型。'],
  // https://huggingface.co/gribbliest/qwen-image-2.1-qma-camera-angles
  'qwen-image-2.1-qma-camera-angles': ['参考图换机位 · 多角度视图编辑 · Qwen 2.1', '调整参考图的镜头视角和机位，用于生成不同角度的视图。'],
  // https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-LoRA-v0.1
  'chatrlabs-omni-lora-v0.1-bf16': ['成人向文生图与图像编辑 · Qwen 2.1 Omni', 'Omni 通用图像适配，兼顾文生图和参考图编辑，非加速版。'],
  'chatrlabs-omni-turbo-8step-fp32': ['文生图与编辑八步加速 · Qwen 2.1 Omni', 'Omni 配套的八步加速适配器，区别于通用版。'],
  // https://huggingface.co/f23gg/NSFW-LORA-Qwen-Image-2.1
  'nsfw_qwen_lora_f23gg': ['成人向图像生成 · Qwen 2.1 · f23gg', '作者标注为成人向图像模型，具体风格未说明。'],
  // https://civarchive.com/models/2497207?modelVersionId=3306139
  'h3_vbvr_pro_attn_only': ['视频推理 · 物体运动逻辑与连贯性 · H3 VBVR', '面向视频推理与动作逻辑，关注物体运动的前后关系。'],
  'h3_character_swap_v1.5': ['参考视频角色替换 · H3 Ref2VA v1.5', '把参考角色用于视频换角。'],
  'minimax_h3_character_swap_v1.0_ref2va_r64_gl': ['参考视频角色替换 · H3 Ref2VA v1.0', '把参考角色用于视频换角，旧版 v1.0。'],
  'minimax_h3_fl2va_bf16_turbo_multistep_fro099_r144_pruned': ['首尾帧生成视频加速 · H3 FL2VA', '首帧或首尾帧条件视频加速，区别于参考图 Ref2VA。'],
  'minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16': ['参考图生视频四步加速 · H3 Ref2VA', '参考图生成视频的四步采样加速。'],
  'minimax_h3_unlocked_v3': ['成人向视频生成 · H3 Unlocked V3', '成人向视频适配，常规 V3 版本。'],
  'm3_unlocked_v3.1_b': ['成人向视频生成 · H3 InstaPic V3.1 实验版', 'Unlocked 系列的 InstaPic 实验版本，未证实优于 V3。'],
  // https://huggingface.co/lightx2v/Wan2.1-I2V-14B-480P-StepDistill-CfgDistill-Lightx2v
  'lightx2v_i2v_14b_480p_cfg_step_distill_rank64_bf16': ['图生视频少步加速 · Wan 2.1 14B 480P', '通过采样步数与引导蒸馏加速 480P 图生视频。'],
  // https://huggingface.co/Comfy-Org/SCAIL-2
  'wan2.1_scail_2_dpo_lora_bf16': ['角色动作迁移 · SCAIL 2 动画优化 · Wan 2.1', 'SCAIL 2 角色动作驱动工作流的 DPO 适配器。'],
};

export function lookupLoraReference(file: string) {
  const stem = file.split(/[\\/]/).pop()?.toLowerCase().replace(/\.safetensors$/, '') ?? '';
  if (!Object.prototype.hasOwnProperty.call(references, stem)) return undefined;
  const [title, description] = references[stem];
  return { title, description };
}
