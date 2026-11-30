import { describe, expect, it } from 'vitest';
import { buildLoraOptions, selectableLoras } from './loraOptions';

const entries = [
  { id: 'h3', file: 'h3_style.safetensors', alias: 'H3 风格', tags: [], baseModel: 'minimax_h3', updatedAt: 1 },
  { id: 'sdxl', file: 'denia.safetensors', alias: '德妮娅', tags: [], baseModel: 'sdxl_base_v1-0', updatedAt: 1 },
  { id: 'plain', file: 'mystery.safetensors', tags: [], updatedAt: 1 },
];

describe('buildLoraOptions', () => {
  it('lists mismatched LoRAs as disabled with a reason', () => {
    const options = buildLoraOptions(entries, 'minimax_h3_ref2va_pruned_int8.safetensors');
    expect(options.map((option) => option.disabled)).toEqual([false, true, false]);
    expect(options[1].reason).toContain('sdxl');
  });

  it('keeps unknown metadata selectable', () => {
    const options = buildLoraOptions(entries, 'minimax_h3_ref2va.safetensors');
    expect(options.find((option) => option.id === 'plain')?.disabled).toBe(false);
  });
});

describe('selectableLoras', () => {
  it('drops only the incompatible entries', () => {
    expect(selectableLoras(entries, 'minimax_h3_ref2va.safetensors').map((option) => option.id)).toEqual(['h3', 'plain']);
  });
});
