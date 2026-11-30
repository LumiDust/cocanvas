/** Keyword rules that turn an unreadable filename into a usable alias and capability tags. */
const TAG_RULES: { tag: string; pattern: RegExp }[] = [
  { tag: 'camera-angle', pattern: /(qma|camera|angle|multiangle|multi-view|多角|机位)/i },
  { tag: 'character', pattern: /(character|char_|person|denia|wuthering|robertlu|karin|daniya|(^|[-_])oc([-_]|$))/i },
  { tag: 'style', pattern: /(style|anime|illustrious|noob|aesthetic|art)/i },
  { tag: 'lighting', pattern: /(light|lighting|relight|shadow|光影)/i },
  { tag: 'motion', pattern: /(motion|pose|action|fight|walk|动作|姿态)/i },
  { tag: 'upscale', pattern: /(upscale|super.?resolution|hires|4x)/i },
  { tag: 'speed', pattern: /(turbo|lightning|fast|8step|4step|distill)/i },
];

/** Ordered phrase rules; the first match wins so specific names beat generic ones. */
const ALIAS_RULES: { test: RegExp; alias: string }[] = [
  { test: /qma-camera-angles|camera-angles/i, alias: '多角度机位' },
  { test: /character[-_]swap/i, alias: '角色替换' },
  { test: /ref2v/i, alias: '参考生视频' },
  { test: /scail/i, alias: 'SCAIL 换人' },
  { test: /upscale|4x/i, alias: '放大' },
  { test: /turbo|lightning|distill/i, alias: '加速' },
  { test: /denia/i, alias: '德妮娅' },
  { test: /wuthering/i, alias: '鸣潮' },
  { test: /anima/i, alias: 'Anima 画风' },
  { test: /qwen[-_]?image/i, alias: 'Qwen 图像' },
  { test: /h3/i, alias: 'MiniMax H3' },
];

export function suggestTags(file: string): string[] {
  return TAG_RULES.filter((rule) => rule.pattern.test(file)).map((rule) => rule.tag);
}

export function suggestAlias(file: string): string | undefined {
  const stem = file.replace(/\.[^.]+$/, '');
  const hit = ALIAS_RULES.find((rule) => rule.test.test(stem));
  if (hit) return hit.alias;
  const words = stem.replace(/[_-]+/g, ' ').trim();
  return words.length > 0 && words.length <= 24 ? words : undefined;
}
