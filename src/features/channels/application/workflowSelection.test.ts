import { describe, expect, it } from 'vitest';
import { describeComfyWorkflow, selectComfyWorkflow } from './workflowSelection';
import type { ComfyUIWorkflowCollection } from './comfyWorkflows';

const imageWorkflow = {
  id: 'img',
  name: '基础文生图',
  mediaType: 'image' as const,
  config: {
    workflow: {
      '1': { class_type: 'LoadImage', inputs: { image: '' } },
      '2': { class_type: 'CLIPTextEncode', inputs: { text: '' } },
      '3': { class_type: 'SaveImage', inputs: { images: ['4', 0] } },
    },
    outputNodeIds: [],
  },
};

const videoOne = {
  id: 'v1',
  name: '参考视频-单图',
  mediaType: 'video' as const,
  config: {
    workflow: {
      '1': { class_type: 'MiniMaxH3ReferenceToVideo', inputs: { prompt: '', num_frames: 121, width: 768, height: 1344 } },
      '2': { class_type: 'LoadImage', inputs: { image: '' } },
      '3': { class_type: 'SaveVideo', inputs: { video: ['4', 0] } },
    },
    outputNodeIds: [],
  },
};

const videoThree = {
  id: 'v3',
  name: '参考视频-多图',
  mediaType: 'video' as const,
  config: {
    workflow: {
      '1': { class_type: 'MiniMaxH3ReferenceToVideo', inputs: { prompt: '', length: 81, width: 768, height: 1344 } },
      '2': { class_type: 'LoadImage', inputs: { image: '' } },
      '3': { class_type: 'LoadImage', inputs: { image: '' } },
      '4': { class_type: 'LoadImage', inputs: { image: '' } },
      '5': { class_type: 'SaveVideo', inputs: { video: ['6', 0] } },
    },
    outputNodeIds: [],
  },
};

const collection: ComfyUIWorkflowCollection = {
  version: 1,
  selectedWorkflowId: 'img',
  workflows: [imageWorkflow, videoOne, videoThree],
};

describe('describeComfyWorkflow', () => {
  it('derives slots, duration and output from the graph itself', () => {
    const capability = describeComfyWorkflow(videoThree);
    expect(capability).toMatchObject({ imageSlots: 3, hasPrompt: true, hasDuration: true, hasDimensions: true, hasOutput: true });
    expect(describeComfyWorkflow(imageWorkflow).hasDuration).toBe(false);
  });
});

describe('selectComfyWorkflow', () => {
  it('picks the video workflow that has enough reference slots', () => {
    const result = selectComfyWorkflow(collection, { mediaType: 'video', referenceImages: 2, needsDuration: true });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.workflow.id).toBe('v3');
  });

  it('prefers the tightest fit when several workflows qualify', () => {
    const result = selectComfyWorkflow(collection, { mediaType: 'video', referenceImages: 1, needsDuration: true });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.workflow.id).toBe('v1');
  });

  it('accepts width/height as a resolution substitute', () => {
    const result = selectComfyWorkflow(collection, { mediaType: 'video', needsResolution: true });
    expect(result.ok).toBe(true);
  });

  it('returns explicit reasons instead of guessing when nothing fits', () => {
    const result = selectComfyWorkflow(collection, { mediaType: 'video', referenceImages: 9 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const slotReason = result.rejections.find((entry) => entry.workflowId === 'v3');
      expect(slotReason?.reasons.some((reason) => reason.includes('参考图槽位不足'))).toBe(true);
      const imageRejection = result.rejections.find((entry) => entry.workflowId === 'img');
      expect(imageRejection?.reasons).toContain('该工作流输出图片，不是视频');
    }
  });
});
