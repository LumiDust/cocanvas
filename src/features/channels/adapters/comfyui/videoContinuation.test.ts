import { describe, expect, it } from 'vitest';
import { getComfyUIVideoCapabilities, prepareComfyTask, suggestComfyUIBindings, type ComfyUIConfig } from '@/features/canvas/infrastructure/comfyuiGateway';
import { adaptClipStreamContinuation, videoContinuation } from './videoContinuation';
import { makeVideoUpscaleTemplate, stockVideoUpscale } from './stockVideoUpscale';
import { nodeInputs, type ComfyUIWorkflow } from './workflow';

function example(): ComfyUIWorkflow {
  const node = (class_type: string, inputs: Record<string, unknown> = {}) => ({ class_type, inputs });
  const context = (id: string) => node('MiniMaxH3MotionContextClipStream', {
    context_latent: ['picker', 0], conditioning: [id, 0], vae: ['vae', 0], audio_vae: ['audioVae', 0], latent: [id, 1],
  });
  const encoder = () => node('MiniMaxH3ReferenceToVideo', { prompt: ['join', 0], length: 300, 'ref_images.image1': ['ref', 1] });
  return {
    picker: node('MiniMaxClipBinDualPicker', { clip_selection: 'latest' }),
    ref: node('H3 Segment Picker', { project_name: 'old project' }),
    prompt: node('PrimitiveStringMultiline', { value: 'old prompt' }),
    join: node('StringConcatenate', { string_a: ['prompt', 0], string_b: 'old suffix' }),
    vae: node('VAELoader'), audioVae: node('VAELoader'),
    first: encoder(), second: encoder(), ctxA: context('first'), ctxB: context('second'),
    guideA: node('BasicGuider', { conditioning: ['ctxA', 0] }),
    a: node('SamplerCustomAdvanced', { guider: ['guideA', 0] }),
    split: node('LTXVSeparateAVLatent', { av_latent: ['a', 1] }),
    scale: node('MinimaxH3LatentUpscaler3D', { latent: ['split', 0] }),
    concat: node('LTXVConcatAVLatent', { video_latent: ['scale', 0], audio_latent: ['split', 1] }),
    merge: node('MiniMaxH3TwoPassLatentReconcileT8Advanced', { learned_latent: ['concat', 0], positive: ['ctxB', 0] }),
    guideB: node('BasicGuider', { conditioning: ['merge', 1] }),
    b: node('SamplerCustomAdvanced', { guider: ['guideB', 0], latent_image: ['merge', 0] }),
    video: node('VAEDecode', { samples: ['b', 0] }), audio: node('VAEDecodeAudio', { samples: ['b', 0] }),
    trim: node('MiniMaxH3MotionContextTrimClipStream', { images: ['video', 0], audio: ['audio', 0], trim_frames: ['ctxB', 1] }),
    previous: node('SaveVideo', { filename_prefix: 'old project' }),
  };
}

function config(): ComfyUIConfig {
  const workflow = adaptClipStreamContinuation(example())!;
  const output = videoContinuation(workflow)!.output;
  return { workflow, mediaType: 'video', bindings: suggestComfyUIBindings(workflow), outputNodeIds: [output],
    pollIntervalMs: 1000, pollTimeoutMs: 10000 };
}

describe('canvas-driven continuation copy', () => {
  it('feeds both active samplers from the same decoded clip without retaining a hidden prompt, project or output', () => {
    const source = example();
    const before = structuredClone(source);
    const graph = adaptClipStreamContinuation(source)!;
    expect(source).toEqual(before);
    expect(JSON.stringify(graph)).not.toMatch(/old |latest|context_latent|ref_images|ClipBin|Segment Picker/);
    const { input, prompt, output } = videoContinuation(graph)!;
    expect(nodeInputs(graph, input)).toEqual({ file: '' });
    expect(nodeInputs(graph, prompt.nodeId)).toEqual({ value: '' });
    expect(nodeInputs(graph, 'ctxA').context_frames).toEqual(nodeInputs(graph, 'ctxB').context_frames);
    const decoder = (nodeInputs(graph, 'ctxA').context_frames as string[])[0];
    expect(nodeInputs(graph, decoder).video).toEqual([input, 0]);
    expect(nodeInputs(graph, 'ctxB').context_audio).toEqual([decoder, 1]);
    expect(nodeInputs(graph, 'trim')).toMatchObject({ match_tail: true, trim_frames: ['ctxB', 1], frames_cap: 0 });
    expect(graph[output].class_type).toBe('SaveVideo');
    expect(adaptClipStreamContinuation(graph)).toBeUndefined();
  });

  it.each([
    ['guideA', 'conditioning', ['first', 0]], ['merge', 'positive', ['second', 0]],
    ['ctxA', 'context_latent', ['first', 1]], ['ctxB', 'context_audio', ['audio', 0]],
    ['ctxA', 'context_length', '5'], ['trim', 'trim_frames', ['ctxA', 1]],
    ['trim', 'fps', 25], ['trim', 'frames_cap', 12], ['audio', 'samples', ['a', 0]],
    ['prompt', 'value', 'hidden'], ['second', 'prompt', 'other'],
  ])('does not advertise a broken or bypassed %s.%s', (id, key, value) => {
    const { workflow } = config();
    nodeInputs(workflow, String(id))[String(key)] = value;
    expect(videoContinuation(workflow)).toBeUndefined();
  });

  it('does not recognize a final mux wired before the overlap trim, or an extra output', () => {
    const { workflow } = config();
    const id = Object.keys(workflow).find(key => workflow[key].class_type === 'CreateVideo')!;
    nodeInputs(workflow, id).images = ['video', 0];
    expect(videoContinuation(workflow)).toBeUndefined();
    const copy = config().workflow;
    copy.preview = { class_type: 'PreviewImage', inputs: { images: ['video', 0] } };
    expect(videoContinuation(copy)).toBeUndefined();
  });

  it('refuses missing text, mismatched inputs and manual rebinding before upload', () => {
    const cfg = config();
    const request = { model: 'h3', size: 'workflow', aspect_ratio: 'auto', prompt: 'New motion', reference_videos: ['source.mp4'] };
    const cap = videoContinuation(cfg.workflow)!;
    expect(getComfyUIVideoCapabilities(cfg)).toMatchObject({ videoContinuation: true, inputSchema: { video: { min: 1, max: 1 } } });
    const result = prepareComfyTask(cfg, request, [], ['uploaded.mp4']);
    expect(result.config.outputNodeIds).toEqual([cap.output]);
    expect(nodeInputs(result.workflow, cap.input).file).toBe('uploaded.mp4');
    expect(nodeInputs(result.workflow, 'prompt').value).toBe('New motion');
    expect(nodeInputs(cfg.workflow, 'prompt').value).toBe('');
    for (const extra of [{ prompt: '   ' }, { reference_videos: [] }, { reference_videos: ['one', 'two'] },
      { reference_audios: ['a.wav'] }, { reference_images: ['a.jpg'] }]) {
      expect(() => prepareComfyTask(cfg, { ...request, ...extra }, [])).toThrow();
    }
    expect(() => prepareComfyTask(cfg, request, [], [''])).toThrow();
    expect(() => getComfyUIVideoCapabilities({ ...cfg, outputNodeIds: ['video'] })).toThrow();
    cfg.bindings.prompt = { nodeId: 'first', input: 'prompt' };
    expect(() => prepareComfyTask(cfg, request, [])).toThrow();
  });

  it('accepts the stock connected topology with another installed model, not arbitrary text-free workflows', () => {
    const alternate = makeVideoUpscaleTemplate('folder/2xSharp.pth');
    expect(stockVideoUpscale(alternate.workflow)).toEqual({ input: '1', output: '6' });
    for (const file of ['../unsafe.pt', 'C:\\models\\file.pt', 'http://example/file.pt', 'arbitrary.exe', '']) {
      expect(() => makeVideoUpscaleTemplate(file)).toThrow();
    }
    nodeInputs(alternate.workflow, '5').fps = 24;
    expect(stockVideoUpscale(alternate.workflow)).toBeNull();
  });
});
