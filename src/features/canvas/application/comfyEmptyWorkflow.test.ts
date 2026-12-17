import { describe, expect, it } from 'vitest';
import { customImageProviderConfigToDraft } from './customImageProviderConfig';
import type { CustomProviderConfig } from '@/stores/customProvidersStore';

function provider(workflows: unknown[], selected: string | null): CustomProviderConfig {
  return { id: 'comfy-empty', label: 'Comfy', baseUrl: 'http://127.0.0.1:8188', apiKey: '', apiStyle: 'comfyui',
    models: [], supportsWebSearch: false, extraParams: { allowNoApiKey: true, auth: { mode: 'none' } },
    comfyWorkflows: { version: 1, selectedWorkflowId: selected, workflows } } as unknown as CustomProviderConfig;
}

describe('draft from an empty workflow collection', () => {
  it('does not throw after the last workflow is deleted', () => {
    expect(() => customImageProviderConfigToDraft(provider([], null))).not.toThrow();
  });

  it('still resolves a present workflow', () => {
    const draft = customImageProviderConfigToDraft(provider([{ id: 'wf', name: 'W', mediaType: 'image',
      config: { workflow: { '1': { class_type: 'SaveImage', inputs: {} } }, outputNodeIds: ['1'] } }], 'wf'));
    expect(draft.apiStyle).toBe('comfyui');
  });
});
