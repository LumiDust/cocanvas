import { describe, expect, it } from 'vitest';
import { suggestAlias, suggestTags } from './loraNaming';

describe('suggestTags', () => {
  it('recognises the camera-angle LoRA', () => {
    expect(suggestTags('qwen-image-2.1-qma-camera-angles.safetensors')).toEqual(['camera-angle']);
  });

  it('recognises character LoRAs', () => {
    expect(suggestTags('denia_(wuthering_waves).safetensors')).toContain('character');
  });

  it('returns nothing for an unrecognised name', () => {
    expect(suggestTags('random.safetensors')).toEqual([]);
  });
});

describe('suggestAlias', () => {
  it('names known families in Chinese', () => {
    expect(suggestAlias('qwen-image-2.1-qma-camera-angles.safetensors')).toBe('多角度机位');
  });

  it('falls back to a readable phrase', () => {
    expect(suggestAlias('my_nice_style.safetensors')).toBe('my nice style');
  });
});
