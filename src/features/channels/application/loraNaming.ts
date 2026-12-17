/** Keyword rules that turn an unreadable filename into capability tags. */
const TAG_RULES: { tag: string; pattern: RegExp }[] = [
  { tag: 'camera-angle', pattern: /(qma|camera|angle|multiangle|multi-view|多角|机位)/i },
  { tag: 'character', pattern: /(character|char_|person|denia|wuthering|robertlu|karin|daniya)/i },
  { tag: 'style', pattern: /(style|anime|illustrious|noob|aesthetic|art)/i },
  { tag: 'lighting', pattern: /(\blight\b|lighting|relight|shadow|光影)/i },
  { tag: 'motion', pattern: /(motion|pose|action|fight|walk|动作|姿态)/i },
  { tag: 'upscale', pattern: /(upscale|super.?resolution|hires|4x)/i },
  { tag: 'speed', pattern: /(turbo|lightning|\bfast\b|distill|lightx|加速|蒸馏)/i },
];

/** Base-model families, longest patterns first so specific names win. */
const BASE_MODELS: { test: RegExp; label: string }[] = [
  { test: /qwen[-_]?image[-_]?2\.?1|qwen2\.1/i, label: 'Qwen2.1' },
  { test: /qwen[-_]?image/i, label: 'Qwen' },
  { test: /illustrious/i, label: 'Illustrious' },
  { test: /noob/i, label: 'Noob' },
  { test: /anima/i, label: 'Anima' },
  { test: /wan[-_]?2\.?1|scail/i, label: 'Wan2.1' },
  { test: /mini.?max|h3/i, label: 'H3' },
  { test: /sdxl/i, label: 'SDXL' },
];

const FUNCTIONS: { test: RegExp; label: string }[] = [
  { test: /qma-camera-angles|camera-angles/i, label: '多角度机位' },
  { test: /character[-_]swap/i, label: '角色替换' },
  { test: /ref2v/i, label: '参考生视频' },
  { test: /i2v/i, label: '图生视频' },
  { test: /t2v/i, label: '文生视频' },
  { test: /upscale|4x/i, label: '放大' },
  { test: /lightx|distill|turbo|lightning|speed|加速/i, label: '加速' },
  { test: /character|denia|wuthering/i, label: '角色' },
  { test: /style|anime|aesthetic/i, label: '画风' },
];

const FAMILY_ALIASES: { test: RegExp; family: string }[] = [
  { test: /qwen/i, family: 'qwen' },
  { test: /illustrious|noob|sdxl/i, family: 'sdxl' },
  { test: /anima/i, family: 'anima' },
  { test: /wan|scail/i, family: 'wan' },
  { test: /h3|minimax/i, family: 'h3' },
];

/** Coarse family of a model file, used to compare a LoRA against the workflow base. */
export function modelFamily(name: string | undefined): string | undefined {
  if (!name) return undefined;
  return FAMILY_ALIASES.find((rule) => rule.test.test(name))?.family;
}

/**
 * Report a base-model mismatch only when both sides are known and differ;
 * unknown metadata must never block a run.
 */
export function baseModelMismatch(workflowModel: string | undefined, loraBaseModel: string | undefined): { workflow: string; lora: string } | undefined {
  const left = modelFamily(workflowModel);
  const right = modelFamily(loraBaseModel);
  if (!left || !right || left === right) return undefined;
  return { workflow: left, lora: right };
}

const VIDEO_FAMILIES = /wan|h3|minimax|scail|ltx|hunyuan.?video/i;
const IMAGE_FAMILIES = /qwen|sdxl|illustrious|noob|anima|flux|sd15|sd_?1/i;

/** Media kind inferred from the base model; unknown stays undefined rather than guessed. */
export function mediaKindOf(baseModel: string | undefined): 'image' | 'video' | undefined {
  if (!baseModel) return undefined;
  if (VIDEO_FAMILIES.test(baseModel)) return 'video';
  if (IMAGE_FAMILIES.test(baseModel)) return 'image';
  return undefined;
}

export function suggestTags(file: string): string[] {
  return TAG_RULES.filter((rule) => rule.pattern.test(file)).map((rule) => rule.tag);
}

export function suggestBaseModel(file: string): string | undefined {
  return BASE_MODELS.find((rule) => rule.test.test(file))?.label;
}

/** Steps or rank encoded in the name, e.g. 8step / 4_step / lightx2v. */
function stepDetail(stem: string): string | undefined {
  const steps = /(\d+)\s*[-_]?\s*steps?/i.exec(stem);
  if (steps) return steps[1] + '步';
  if (/distill/i.test(stem)) return '蒸馏';
  if (/lightx2v/i.test(stem)) return 'lightx2v';
  return undefined;
}

/**
 * A useful alias keeps the details that distinguish two LoRAs of the same family:
 * base model, step count and function, not just the category word.
 */
/** Label for a metadata base model such as `qwen_image_2` or `sdxl_base_v1-0`. */
export function baseModelLabel(baseModel: string | undefined): string | undefined {
  if (!baseModel) return undefined;
  if (/qwen_image_?2/i.test(baseModel)) return 'Qwen2.1';
  if (/qwen_image/i.test(baseModel)) return 'Qwen';
  if (/sdxl/i.test(baseModel)) return 'SDXL';
  if (/illustrious/i.test(baseModel)) return 'Illustrious';
  if (/noob/i.test(baseModel)) return 'Noob';
  if (/anima/i.test(baseModel)) return 'Anima';
  if (/wan|scail/i.test(baseModel)) return 'Wan2.1';
  if (/h3|minimax/i.test(baseModel)) return 'H3';
  return baseModel;
}

export function suggestAlias(file: string, baseModel?: string): string | undefined {
  const stem = file.replace(/\.[^.]+$/, '');
  const parts: string[] = [];
  const model = baseModelLabel(baseModel) ?? suggestBaseModel(stem);
  if (model) parts.push(model);
  const steps = stepDetail(stem);
  const fn = FUNCTIONS.find((rule) => rule.test.test(stem))?.label;
  if (steps && fn === '加速') parts.push(steps + '加速');
  else if (steps) { parts.push(steps); if (fn) parts.push(fn); }
  else if (fn) parts.push(fn);
  if (parts.length) return parts.join(' · ');
  const words = stem.replace(/[_-]+/g, ' ').trim();
  return words.length > 0 ? words.slice(0, 40) : undefined;
}
