import { describe, expect, it } from 'vitest';
import { baseModelMismatch, suggestAlias, suggestBaseModel, suggestTags } from './loraNaming';

describe('suggestTags', () => {
  it('recognises the camera-angle LoRA', () => {
    expect(suggestTags('qwen-image-2.1-qma-camera-angles.safetensors')).toEqual(['camera-angle']);
  });
  it('returns nothing for an unrecognised name', () => {
    expect(suggestTags('random.safetensors')).toEqual([]);
  });
});

describe('suggestBaseModel', () => {
  it('names the family', () => {
    expect(suggestBaseModel('qwen-image-2.1-qma-camera-angles.safetensors')).toBe('Qwen2.1');
    expect(suggestBaseModel('wan2.1_SCAIL_2_DPO.safetensors')).toBe('Wan2.1');
  });
});

describe('baseModelMismatch', () => {
  it('flags a real family mismatch', () => {
    expect(baseModelMismatch('minimax_h3_ref2va_pruned_int8.safetensors', 'sdxl_base_v1-0')).toEqual({ workflow: 'h3', lora: 'sdxl' });
  });

  it('stays quiet when either side is unknown or the families agree', () => {
    expect(baseModelMismatch('minimax_h3_ref2va.safetensors', 'minimax_h3')).toBeUndefined();
    expect(baseModelMismatch(undefined, 'sdxl_base_v1-0')).toBeUndefined();
    expect(baseModelMismatch('mystery.safetensors', 'sdxl_base_v1-0')).toBeUndefined();
  });
});

describe('suggestAlias', () => {
  it('keeps the distinguishing details', () => {
    expect(suggestAlias('qwen-image-2.1-qma-camera-angles.safetensors')).toBe('Qwen2.1 · 多角度机位');
    expect(suggestAlias('lightx2v_I2V_14B_480p_cfg_step_distill_rank64_bf16.safetensors')).toBe('蒸馏 · 图生视频');
    expect(suggestAlias('wan2.1_8step_speed.safetensors')).toBe('Wan2.1 · 8步加速');
  });
  it('falls back to a readable phrase', () => {
    expect(suggestAlias('custom_mix_2024.safetensors')).toBe('custom mix 2024');
  });
});
