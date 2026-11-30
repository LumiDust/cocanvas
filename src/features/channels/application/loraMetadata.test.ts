import { describe, expect, it } from 'vitest';
import { parseLoraMetadata } from './loraMetadata';

describe('parseLoraMetadata', () => {
  it('reads the wrapped ComfyUI shape', () => {
    const body = { 'a.safetensors': { metadata: {
      ss_base_model_version: 'qwen_image', ss_network_module: 'networks.lora',
      ss_tag_frequency: JSON.stringify({ '1_anime': { '<qma>': 12, 'photo': 3 } }),
    } } };
    expect(parseLoraMetadata(body)).toEqual({ baseModel: 'qwen_image', networkModule: 'networks.lora', triggerWords: ['<qma>', 'photo'] });
  });

  it('tolerates a flat metadata object and missing fields', () => {
    expect(parseLoraMetadata({ ss_base_model_version: 'illustrious' })).toEqual({ baseModel: 'illustrious', networkModule: undefined, triggerWords: [] });
    expect(parseLoraMetadata(null)).toEqual({ triggerWords: [] });
  });
});
