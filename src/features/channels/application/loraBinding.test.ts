import { describe, expect, it } from 'vitest';
import { applyLoraPatches, clampLoraStrength, planLoraPatches } from './loraBinding';

const slots = [
  { nodeId: '5', nameInput: 'lora_name', strengthInput: 'strength_model', capability: 'camera-angle' },
  { nodeId: '9', nameInput: 'lora_name' },
];

describe('planLoraPatches', () => {
  it('maps a capability selection onto its slot and clamps strength', () => {
    const plan = planLoraPatches(slots, { 'camera-angle': { name: 'qma.safetensors', strength: 3 } });
    expect(plan.patches).toEqual([{ nodeId: '5', nameInput: 'lora_name', name: 'qma.safetensors', strengthInput: 'strength_model', strength: 2 }]);
    expect(plan.unresolved).toEqual(['9']);
  });

  it('keeps the saved value when nothing is selected', () => {
    const plan = planLoraPatches(slots, {});
    expect(plan.patches).toEqual([]);
    expect(plan.unresolved).toEqual(['camera-angle', '9']);
  });

  it('omits strength when the slot has no strength input', () => {
    const plan = planLoraPatches([slots[1]], { '9': { name: 'x.safetensors', strength: 0.5 } });
    expect(plan.patches).toEqual([{ nodeId: '9', nameInput: 'lora_name', name: 'x.safetensors' }]);
  });
});

describe('clampLoraStrength', () => {
  it('falls back to 1 for non-finite values', () => {
    expect(clampLoraStrength(Number.NaN)).toBe(1);
    expect(clampLoraStrength(-1)).toBe(0);
  });
});

describe('applyLoraPatches', () => {
  it('writes name and strength without mutating the source graph', () => {
    const source = { '5': { class_type: 'LoraLoaderModelOnly', inputs: { lora_name: 'old.safetensors', strength_model: 1 } } };
    const plan = planLoraPatches(slots, { 'camera-angle': { name: 'new.safetensors', strength: 0.8 } });
    const result = applyLoraPatches(source, plan.patches);
    expect(result.workflow['5'].inputs).toMatchObject({ lora_name: 'new.safetensors', strength_model: 0.8 });
    expect(source['5'].inputs).toMatchObject({ lora_name: 'old.safetensors' });
    expect(result.missingNodes).toEqual([]);
  });

  it('reports nodes that the graph does not contain', () => {
    const result = applyLoraPatches({}, [{ nodeId: '404', nameInput: 'lora_name', name: 'x' }]);
    expect(result.missingNodes).toEqual(['404']);
  });
});
