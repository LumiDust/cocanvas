import { getPromptTemplateDefaultText } from '@/features/canvas/application/promptTemplates';
import { nodeInputs, type ComfyUIWorkflow, type WorkflowRecord } from './workflow';

function linked(value: unknown, id: string, output = 0) {
  return Array.isArray(value) && value[0] === id && value[1] === output;
}

// Limit rewriting to the direct, single-output Qwen 2.1 chain. Masked edits,
// multi-stage samplers and user-authored post-processing keep their own wiring.
function directChain(graph: ComfyUIWorkflow) {
  function only(type: string) {
    const ids = Object.keys(graph).filter(id => graph[id].class_type === type);
    return ids.length === 1 ? ids[0] : undefined;
  }
  const encoder = only('TextEncodeQwenImage21');
  const sampler = only('KSampler');
  const decoder = only('VAEDecode');
  const save = only('SaveImage');
  if (!encoder || !sampler || !decoder || !save) return;
  const text = nodeInputs(graph, encoder);
  const sample = nodeInputs(graph, sampler);
  const decode = nodeInputs(graph, decoder);
  const output = nodeInputs(graph, save);
  if (!linked(output.images, decoder) || !linked(decode.samples, sampler) ||
      !linked(sample.positive, encoder) || !linked(sample.negative, encoder, 1) ||
      !Array.isArray(decode.vae)) return;
  const empty = only('EmptyLatentImage');
  const blank = empty && linked(sample.latent_image, empty) ? nodeInputs(graph, empty) : undefined;
  return { encoder, decoder, text, sample, decode, output, blank };
}

/** Called only when the canvas adds the first image to a text-only template. */
export function connectQwenEdit(graph: ComfyUIWorkflow) {
  const chain = directChain(graph);
  if (!chain || chain.text.vae || !chain.text['images.image_1'] || chain.blank?.batch_size !== 1) return;
  chain.text.vae = chain.decode.vae;
  chain.sample.latent_image = [chain.encoder, 2];
}

const shots = {
  zh: ['铺垫，远景交代地点与起始状态', '行动展开，中景展示动作的变化', '关键时刻，近景突出动作细节', '结果，较宽的景别展示变化后的状态'],
  en: ['Setup, wide establishing shot', 'Rising action, medium shot of the change', 'Key moment, close-up on the action', 'Aftermath, wide shot of the resulting scene'],
};

function panelPrompts(prompt: string) {
  for (const language of ['zh', 'en'] as const) {
    const template = getPromptTemplateDefaultText('multiFunction.plotDeduction', language);
    if (!prompt.includes(template)) continue;
    const subject = prompt.split(template).join('').replace(/(参数约束：请严格遵守当前生成参数（[^）]*生成张数 )\d+/g, (_, prefix: string) => prefix + '1').trim();
    const instruction = language === 'zh'
      ? '仅绘制一幅完整的电影画面，保留原主体、场景和光线，不要拼贴、边框、文字或字幕。'
      : 'One full-frame film still. Preserve the subject, setting and lighting. No collage, borders, text or captions.';
    return shots[language].map(shot => [subject, instruction, shot].filter(Boolean).join('\n'));
  }
}

/** Expand only the detached, fully bound submission. Keep one original SaveImage
 * so history, recovery, output selection and uploaded references stay unchanged. */
export function assembleQwenStoryboard(graph: ComfyUIWorkflow) {
  const chain = directChain(graph);
  if (!chain || typeof chain.text.prompt !== 'string') return;
  const prompts = panelPrompts(chain.text.prompt);
  if (!prompts) return;
  const { encoder, decoder, text, sample, decode, output, blank } = chain;
  const aligned = linked(sample.latent_image, encoder, 2);
  if (!aligned && blank?.batch_size !== 1) return;
  const seed = sample.seed;
  if (typeof seed !== 'number' || !Number.isSafeInteger(seed) || seed < 0) return;

  // A text-only canvas size describes the full sheet, not each individual shot.
  if (blank) {
    if (typeof blank.width !== 'number' || typeof blank.height !== 'number') return;
    for (const side of ['width', 'height']) blank[side] = Math.max(32, Math.round(Number(blank[side]) / 64) * 32);
  }

  let next = 0;
  function add(class_type: string, inputs: WorkflowRecord) {
    while (Object.prototype.hasOwnProperty.call(graph, String(++next))) { /* skip existing IDs */ }
    const id = String(next);
    graph[id] = { class_type, inputs };
    return id;
  }
  const frames = prompts.map((prompt, index) => {
    if (!index) {
      text.prompt = prompt;
      return decoder;
    }
    const enc = add('TextEncodeQwenImage21', { ...text, prompt });
    const inputs = {
      ...sample, positive: [enc, 0], negative: [enc, 1],
      latent_image: aligned ? [enc, 2] : sample.latent_image,
      seed: seed > Number.MAX_SAFE_INTEGER - index ? index - (Number.MAX_SAFE_INTEGER - seed) - 1 : seed + index,
    };
    const frame = add('KSampler', inputs);
    return add('VAEDecode', { ...decode, samples: [frame, 0] });
  });
  const stitch = (a: string, b: string, direction: 'right' | 'down') => add('ImageStitch', {
    image1: [a, 0], image2: [b, 0], direction, match_image_size: false, spacing_width: 4, spacing_color: 'white',
  });
  const top = stitch(frames[0], frames[1], 'right');
  const bottom = stitch(frames[2], frames[3], 'right');
  output.images = [stitch(top, bottom, 'down'), 0];
}
