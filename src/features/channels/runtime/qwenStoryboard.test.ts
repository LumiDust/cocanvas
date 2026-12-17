import { describe, expect, it, vi } from 'vitest';
import { getPromptTemplateDefaultText } from '@/features/canvas/application/promptTemplates';
import { createComfyUIAdapter } from '../adapters/comfyui/adapter';
import { nodeInputs, type ComfyUIWorkflow } from '../adapters/comfyui/workflow';
import { comfyChannelJobFromRequest, comfyRequestRefs } from './comfyExecution';
import { comfyExecutionSnapshotSchema } from './comfySnapshot';
import type { CustomProviderConfig } from '@/stores/customProvidersStore';

const template = getPromptTemplateDefaultText('multiFunction.plotDeduction', 'zh');
function fixture(edit: boolean): ComfyUIWorkflow {
  const graph: ComfyUIWorkflow = {
    '4': { class_type: 'VAELoader', inputs: { vae_name: 'vae' } },
    '6': { class_type: 'TextEncodeQwenImage21', inputs: { prompt: '', negative_prompt: '', resolution: edit ? 0 : 1024,
      ...(edit ? { vae: ['4', 0], 'images.image_1': ['11', 0] } : {}) } },
    '7': { class_type: 'KSampler', inputs: { seed: 0, steps: 25, model: ['1', 0], positive: ['6', 0], negative: ['6', 1], latent_image: edit ? ['6', 2] : ['5', 0] } },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['7', 0], vae: ['4', 0] } },
    '9': { class_type: 'SaveImage', inputs: { images: ['8', 0] } },
  };
  if (edit) graph['11'] = { class_type: 'LoadImage', inputs: { image: '' } };
  else graph['5'] = { class_type: 'EmptyLatentImage', inputs: { width: 1024, height: 1024, batch_size: 1 } };
  return graph;
}

async function submit(workflow: ComfyUIWorkflow, prompt: string, seed?: number, refs = ['tree.png']) {
  const cfg: CustomProviderConfig = { id: 'local', label: 'local', baseUrl: 'http://127.0.0.1:8188', apiStyle: 'comfyui',
    apiKey: '', models: ['wf'], supportsWebSearch: false, extraParams: { auth: { mode: 'none' }, comfyui: {
      workflow, bindings: { prompt: { nodeId: '6', input: 'prompt' } }, outputNodeIds: ['9'],
    } } };
  const req = { model: 'wf', prompt, size: '2K', aspect_ratio: '16:9', reference_images: refs, extra_params: { seed } };
  const snapshot = comfyChannelJobFromRequest(cfg, 'wf', req, 'job');
  expect(comfyExecutionSnapshotSchema.parse(snapshot).input.prompt).toBe('');
  const http = vi.fn().mockResolvedValueOnce({ status: 200, body: refs.length ? { name: 'uploaded.png' } : { prompt_id: 'done' } })
    .mockResolvedValue({ status: 200, body: { prompt_id: 'done' } });
  const adapter = createComfyUIAdapter({ http, getSecrets: async () => ({}) });
  const job = { ...snapshot.input, prompt, refs: comfyRequestRefs(req) };
  expect(await adapter.submit(job)).toMatchObject({ state: 'submitted' });
  expect(http).toHaveBeenCalledTimes(refs.length + 1);
  return http.mock.calls.at(-1)![0].body.json.prompt as ComfyUIWorkflow;
}

describe('Qwen 2.1 canvas submissions', () => {
  it('connects dynamic references to the VAE and aligned latent without mutating the template', async () => {
    const base = fixture(false);
    const g = await submit(base, 'green tree');
    expect(nodeInputs(g, '6').vae).toEqual(['4', 0]);
    expect(nodeInputs(g, '7').latent_image).toEqual(['6', 2]);
    expect(base).toEqual(fixture(false));
    const plain = await submit(base, 'green tree', 0, []);
    expect(nodeInputs(plain, '7').latent_image).toEqual(['5', 0]);
    expect(nodeInputs(plain, '6').vae).toBeUndefined();
  });

  it('varies implicit default seeds and keeps explicit zero reproducible', async () => {
    const seeds = await Promise.all([undefined, undefined, undefined, undefined, 0, 77].map(async seed =>
      nodeInputs(await submit(fixture(true), 'green tree', seed), '7').seed));
    expect(new Set(seeds.slice(0, 4)).size).toBe(4);
    expect(seeds.slice(4)).toEqual([0, 77]);
  });

  it('recognizes the English preset without matching unrelated grid requests', async () => {
    const english = getPromptTemplateDefaultText('multiFunction.plotDeduction', 'en');
    const graph = await submit(fixture(false), english, 32, []);
    expect(Object.values(graph).filter(n => n.class_type === 'ImageStitch')).toHaveLength(3);
    expect(nodeInputs(graph, '6').prompt).not.toContain(english);
    expect(nodeInputs(graph, '5').width).toBe(1376);
    const normal = await submit(fixture(true), 'tree beside a 2x2 window', 0);
    expect(nodeInputs(normal, '9').images).toEqual(['8', 0]);
  });

  it('preserves custom postprocessing and nonzero saved seeds', async () => {
    const custom = fixture(true);
    nodeInputs(custom, '7').seed = 456;
    custom['25'] = { class_type: 'ImageScale', inputs: { image: ['8', 0] } };
    nodeInputs(custom, '9').images = ['25', 0];
    const g = await submit(custom, template);
    expect(nodeInputs(g, '7').seed).toBe(456);
    expect(nodeInputs(g, '9').images).toEqual(['25', 0]);
    expect(nodeInputs(g, '6').prompt).toBe(template);
  });

  it.each([true, false])('builds four separate shots and one saved sheet (edit=%s)', async edit => {
    const g = await submit(fixture(edit), 'oak in a park\n\n' + template, 42);
    const read = (link: unknown, type: string, slot = 0) => {
      const [id, output] = link as [string, number];
      expect(output).toBe(slot);
      expect(g[id].class_type).toBe(type);
      return nodeInputs(g, id);
    };
    const sheet = read(nodeInputs(g, '9').images, 'ImageStitch');
    expect(sheet.direction).toBe('down');
    const prompts = new Set();
    const seeds = [];
    for (const row of [sheet.image1, sheet.image2]) {
      const pair = read(row, 'ImageStitch');
      expect(pair.direction).toBe('right');
      for (const image of [pair.image1, pair.image2]) {
        const sampler = read(read(image, 'VAEDecode').samples, 'KSampler');
        const encoder = read(sampler.positive, 'TextEncodeQwenImage21');
        expect(read(sampler.negative, 'TextEncodeQwenImage21', 1)).toBe(encoder);
        expect(read(sampler.latent_image, 'TextEncodeQwenImage21', 2)).toBe(encoder);
        expect(encoder.vae).toEqual(['4', 0]);
        expect(read(encoder['images.image_1'], 'LoadImage').image).toBe('uploaded.png');
        expect(encoder.prompt).toContain('oak in a park');
        expect(encoder.prompt).not.toContain('2x2');
        prompts.add(encoder.prompt);
        seeds.push(sampler.seed);
      }
    }
    expect(seeds).toEqual([42, 43, 44, 45]);
    expect(prompts.size).toBe(4);
    expect(Object.values(g).filter(n => n.class_type === 'SaveImage')).toHaveLength(1);
  });
});
