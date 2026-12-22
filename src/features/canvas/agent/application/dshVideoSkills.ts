import { parseDocument } from 'yaml';
import { z } from 'zod';

export const DSH_VIDEO_SKILL_IDS = [
  'h3-prompt-writing',
  'minimax-h3-prompt-collaborator',
  'minimax-h3-first-person-shorts',
  'minimax-h3-character-swap',
  'minimax-h3-clipstream-continuation',
  'minimax-h3-video-preprocess',
  'scail2-character-replacement',
] as const;
export const dshSkillIdSchema = z.enum(DSH_VIDEO_SKILL_IDS);
export const promptReferenceSchema = z.object({
  name: z.string().regex(/^[a-z0-9-]+\.(md|txt)$/).max(64),
  text: z.string().min(1).max(26_000),
}).strict();
export const dshSourceSchema = z.object({
  id: dshSkillIdSchema,
  references: z.array(promptReferenceSchema).max(6),
}).strict();

const main = z.object({ name: dshSkillIdSchema, description: z.string().trim().min(1).max(1_000) });
const raw = z.object({ id: dshSkillIdSchema, markdown: z.string().max(32_768),
  references: z.array(z.object({ name: z.string(), text: z.string().max(32_768) })).max(6),
  omitted: z.array(z.string().max(64)).max(6),
});
const bundle = z.object({
  skills: z.array(raw).max(DSH_VIDEO_SKILL_IDS.length),
  unavailable: z.array(dshSkillIdSchema).max(DSH_VIDEO_SKILL_IDS.length),
});

const ALLOWED_REFERENCE_NAMES: Record<(typeof DSH_VIDEO_SKILL_IDS)[number], readonly string[]> = {
  'h3-prompt-writing': ['base-en.txt', 'ref-en.txt', 'performance-en.txt'],
  'minimax-h3-prompt-collaborator': ['ref2va-zh.md', 'multiframe-zh.md', 'performance-zh.md'],
  'minimax-h3-first-person-shorts': ['first-person-v3.md'],
  'minimax-h3-character-swap': ['single-ref2va.md', 'single-character-swap-lora.md', 'dual-ref2va.md'],
  'minimax-h3-clipstream-continuation': [],
  'minimax-h3-video-preprocess': [],
  'scail2-character-replacement': [],
};

/** Keep prompt guidance, not machine locations, connection data, or executable examples. */
export function portableDshPromptText(text: string): string {
  let fence: { marker: string; keep: boolean } | null = null;
  const output: string[] = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const delimiter = /^\s*(`{3,}|~{3,})\s*(\S*)/.exec(line);
    if (fence && delimiter?.[1][0] === fence.marker[0] && delimiter[1].length >= fence.marker.length && !delimiter[2]) {
      if (fence.keep) output.push(line);
      fence = null;
      continue;
    }
    if (!fence && delimiter) {
      fence = { marker: delimiter[1], keep: /^(?:text|txt|plain|markdown|md|json)?$/i.test(delimiter[2]) };
      if (fence.keep) output.push(line);
      continue;
    }
    if (fence && !fence.keep) continue;
    if (/(?:\b[a-z]:[\\/]|\\\\[\w.%-]+\\|(?:^|[\s`("'])(?:~\/|\/(?:home|Users|mnt|workspace|var|tmp)\/)|(?:https?|file):\/\/|\b(?:api[ _-]?key|authorization|cookie|private[ _-]?key|access[ _-]?token|password)\b|\b(?:sk-[a-z\d_-]{12,}|gh[pousr]_[a-z\d_]{12,})\b)/i.test(line)) continue;
    if (/^\s*(?:[$> ]+\s*)?(?:curl|wget|git|npm|npx|python\d*|node|powershell|pwsh|cmd(?:\.exe)?|bash|sh)\s+[-\w./]/i.test(line)) continue;
    output.push(line);
  }
  return output.join('\n').trim();
}

function adapt(input: z.infer<typeof raw>) {
  const text = input.markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
  if (!match) throw new Error('DSH skill has no frontmatter');
  const doc = parseDocument(match[1], { uniqueKeys: true, strict: true });
  if (doc.errors.length) throw new Error('Invalid DSH frontmatter');
  const metadata = main.parse(doc.toJS({ maxAliasCount: 0 }));
  if (metadata.name !== input.id) throw new Error('DSH skill identity mismatch');
  // Check source IDs before accepting refs; omitted inventory and execute/run instructions are never loaded.
  const refs = input.references.filter(({ name }) => ALLOWED_REFERENCE_NAMES[input.id].includes(name));
  const references = refs.flatMap(({ name, text }) => {
    const result = promptReferenceSchema.safeParse({ name, text: portableDshPromptText(text) });
    return result.success ? [result.data] : [];
  });
  const safeDescription = portableDshPromptText(metadata.description);
  const instructions = portableDshPromptText(text.slice(match[0].length));
  if (!safeDescription || !instructions || instructions.length > 18_000) throw new Error('DSH skill text is not usable');
  return {
    draft: { name: metadata.name, description: safeDescription, surface: 'all' as const, tools: [], instructions },
    dshSource: dshSourceSchema.parse({ id: input.id, references }),
    omittedReferences: input.omitted.length + refs.length - references.length,
  };
}

export function prepareDshVideoSkillImport(input: unknown) {
  const parsed = bundle.parse(input);
  const unavailable = new Set<string>(parsed.unavailable);
  const seen = new Set<string>();
  const skills = parsed.skills.flatMap((entry) => {
    if (seen.has(entry.id)) return [];
    seen.add(entry.id);
    try { return [adapt(entry)]; } catch { unavailable.add(entry.id); return []; }
  });
  return { skills, unavailable: [...unavailable] };
}
