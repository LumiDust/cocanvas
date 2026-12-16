import { afterEach, describe, expect, it } from 'vitest';
import { prepareDshVideoSkillImport, portableDshPromptText } from './dshVideoSkills';
import { attachDshSkillMetadata, createAgentSkillStore, parseSkillMarkdown, useAgentSkillStore, type UserAgentSkill } from './userSkills';
import { buildSkillContext, resolveAgentToolPolicy } from './agentSkills';
import { composeAiTextSkillPrompt, listAiTextSkillReferences } from '../../application/aiText/promptSkill';
import type { LocalDocument } from '@/features/workbench/application/workbenchPersistence';

const bundle = {
  unavailable: ['minimax-h3-video-preprocess'],
  skills: [{ id: 'h3-prompt-writing', markdown: [
    '---', 'name: h3-prompt-writing', 'description: H3 local prompt guide', 'user-invocable: true', '---',
    'Use Subject and Video labels.', 'C:/private/config.json', 'api_key=sk-examplenotsecrettest',
    '```powershell', 'Write-Output execute', '```', 'See https://example.com/source',
  ].join('\n'), omitted: ['performance-en.txt'], references: [
    { name: 'ref-en.txt', text: 'Keep Subject 1 on screen.\nC:/private/report.txt' },
    { name: 'inventory.md', text: 'PRIVATE INVENTORY NOT A KNOWN REFERENCE' },
  ] }],
};
function local<T>(initial: T): LocalDocument<T> {
  let value = initial;
  return { load: () => structuredClone(value), save: (next) => { value = structuredClone(next); }, status: () => ({ mode: 'persistent' }) };
}
afterEach(() => useAgentSkillStore.setState({ skills: [], initialized: false }));

describe('DSH video prompt skill import', () => {
  it('preserves valid text, strips paths, credentials, URLs and executable blocks, and does not accept arbitrary references', () => {
    const adapted = prepareDshVideoSkillImport(bundle);
    expect(adapted).toEqual({
      unavailable: ['minimax-h3-video-preprocess'], skills: [{
        draft: { name: 'h3-prompt-writing', surface: 'all', tools: [], description: 'H3 local prompt guide', instructions: 'Use Subject and Video labels.' },
        dshSource: { id: 'h3-prompt-writing', references: [{ name: 'ref-en.txt', text: 'Keep Subject 1 on screen.' }] },
        omittedReferences: 1,
      }],
    });
    expect(portableDshPromptText('````text\nKeep a literal prompt.\n````')).toContain('Keep a literal prompt.');
    expect(() => parseSkillMarkdown(bundle.skills[0].markdown)).toThrow();
  });

  it('rejects mismatched DSH identity and invalid YAML without invalidating valid siblings', () => {
    const bad = { ...bundle.skills[0], id: 'scail2-character-replacement' };
    const ready = prepareDshVideoSkillImport({ ...bundle, skills: [bad, ...bundle.skills] });
    expect(ready.unavailable).toContain('scail2-character-replacement');
    expect(ready.skills.map((entry) => entry.dshSource.id)).toEqual(['h3-prompt-writing']);
    expect(() => prepareDshVideoSkillImport({ unavailable: [], skills: [{ ...bad, id: '../other' }] })).toThrow();
  });

  it('is repeatable, preserves user edits, keeps old v1 records readable, and restores reference metadata on reopening', async () => {
    const base = local<UserAgentSkill[]>([]);
    const metadata = local<Parameters<typeof attachDshSkillMetadata>[1] extends LocalDocument<infer T> ? T : never>({});
    const store = createAgentSkillStore(attachDshSkillMetadata(base, metadata));
    expect(await store.getState().importDshVideoBundle(bundle)).toMatchObject({ imported: ['h3-prompt-writing'], unavailable: ['minimax-h3-video-preprocess'] });
    const [learned] = store.getState().skills;
    expect(base.load()[0]).not.toHaveProperty('dshSource');
    expect(store.getState().exportMarkdown(learned.id)).not.toContain('dshSource');
    await store.getState().update(learned.id, { instructions: 'My edited lettering constraints.' });
    expect(await store.getState().importDshVideoBundle(bundle)).toMatchObject({ imported: [], existing: ['h3-prompt-writing'] });
    const reopened = createAgentSkillStore(attachDshSkillMetadata(base, metadata));
    await reopened.getState().initialize();
    expect(reopened.getState().skills[0]).toMatchObject({ id: learned.id, dshSource: learned.dshSource, instructions: 'My edited lettering constraints.' });
  });

  it('does not auto-route imported skills, and rejects enabled tools even if user metadata has been edited', async () => {
    const store = createAgentSkillStore(local<UserAgentSkill[]>([]));
    await store.getState().importDshVideoBundle(bundle);
    const [skill] = store.getState().skills;
    useAgentSkillStore.setState({ skills: [{ ...skill, tools: ['canvas_command'] }], initialized: true });
    expect(buildSkillContext({ text: skill.name }).selections.some(({ skill: routed }) => routed.id === skill.id)).toBe(false);
    const explicit = buildSkillContext({ text: 'write a video prompt', surface: 'home', explicitSkillIds: [skill.id] });
    expect(explicit.instructions).toContain('Use Subject and Video labels.');
    expect(explicit.instructions).not.toContain('Keep Subject 1 on screen.');
    expect(resolveAgentToolPolicy({ skillContext: explicit, supportsVision: true, supportsToolSearch: true }).toolKinds).toEqual([]);
  });

  it('selects an explicit official reference for dependent H3 skills, never blindly includes all references', async () => {
    const store = createAgentSkillStore(local<UserAgentSkill[]>([]));
    await store.getState().importDshVideoBundle(bundle);
    const [official] = store.getState().skills;
    const variant: UserAgentSkill = { ...official, id: 'user-skill-variant', instructions: 'Separate acting beats.',
      dshSource: { id: 'minimax-h3-first-person-shorts', references: [{ name: 'first-person-v3.md', text: 'POV guide' }] } };
    expect(listAiTextSkillReferences(variant, [official]).map(({ id }) => id)).toEqual(['first-person-v3.md', 'h3:ref-en.txt']);
    const prompt = composeAiTextSkillPrompt('写词', { promptSkillId: variant.id, promptSkillReference: 'h3:ref-en.txt' }, [official, variant]);
    expect(prompt).toMatchObject({ ok: true, userPrompt: expect.stringContaining('Keep Subject 1 on screen.') });
    expect(JSON.stringify(prompt)).not.toMatch(/POV guide|Use Subject and Video labels/);
    expect(composeAiTextSkillPrompt('写词', { promptSkillId: variant.id, promptSkillReference: 'h3:ref-en.txt' }, [variant])).toEqual({ ok: false });
  });
});
