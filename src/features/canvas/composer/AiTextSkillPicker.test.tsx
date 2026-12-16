// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { useAgentSkillStore, type UserAgentSkill } from '../agent/application/userSkills';
import { AiTextSkillPicker } from './AiTextSkillPicker';

const native = vi.hoisted(() => ({ invoke: vi.fn(), enabled: true }));
vi.mock('@tauri-apps/api/core', async (original) => ({ ...await original<typeof import('@tauri-apps/api/core')>(), isTauri: () => native.enabled, invoke: native.invoke }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const skill: UserAgentSkill = { id: 'user-skill-h3', source: 'user', surface: 'all', tools: [],
  createdAt: 1, updatedAt: 1, name: 'H3 writing', description: 'Shots', instructions: 'Hold position.',
  dshSource: { id: 'h3-prompt-writing', references: [{ name: 'ref-en.txt', text: 'Character continuity' }] },
};
const importDshVideoBundle = vi.fn();
const originalImport = useAgentSkillStore.getState().importDshVideoBundle;
beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  importDshVideoBundle.mockClear();
  native.invoke.mockClear();
  native.enabled = true;
  useAgentSkillStore.setState({ skills: [skill], initialized: true, importDshVideoBundle });
});
afterEach(() => {
  cleanup();
  useAgentSkillStore.setState({ skills: [], initialized: false, importDshVideoBundle: originalImport });
});

it('selects one saved prompt skill, then one associated reference, and clears reference when choosing none', () => {
  const changed = vi.fn();
  function Harness() {
    const [selection, setSelection] = useState<[string | null, string | null]>([null, null]);
    return <AiTextSkillPicker skills={[skill, { ...skill, id: 'user-skill-stage', surface: 'stage', name: 'Stage only' }]}
      skillId={selection[0]} referenceId={selection[1]} onChange={(id, ref) => { setSelection([id, ref]); changed(id, ref); }} />;
  }
  render(<Harness />);
  const picker = screen.getByRole('button', { name: 'rework.skills.promptSkill' });
  fireEvent.click(picker);
  expect(screen.queryByRole('option', { name: 'Stage only' })).toBeNull();
  fireEvent.click(screen.getByRole('option', { name: 'H3 writing' }));
  expect(changed).toHaveBeenLastCalledWith(skill.id, null);
  fireEvent.click(screen.getByRole('button', { name: 'rework.skills.promptReference' }));
  fireEvent.click(screen.getByRole('option', { name: 'ref-en.txt' }));
  expect(changed).toHaveBeenLastCalledWith(skill.id, 'ref-en.txt');
  fireEvent.click(picker);
  fireEvent.click(screen.getByRole('option', { name: 'rework.skills.promptSkillNone' }));
  expect(changed).toHaveBeenLastCalledWith(null, null);
  expect(screen.queryByRole('button', { name: 'rework.skills.promptReference' })).toBeNull();
});

it('calls the parameterless native importer only after explicitly clicking inside the existing Skill manager', async () => {
  const bundle = { skills: [], unavailable: [] };
  native.invoke.mockResolvedValue(bundle);
  importDshVideoBundle.mockResolvedValue({ imported: [], existing: [], unavailable: [], omittedReferences: 0 });
  render(<AiTextSkillPicker skills={[]} onChange={vi.fn()} />);
  expect(native.invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'rework.skills.manageTitle' }));
  expect(native.invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'rework.skills.importDshVideo' }));
  await waitFor(() => expect(importDshVideoBundle).toHaveBeenCalledWith(bundle));
  expect(native.invoke).toHaveBeenCalledWith('read_dsh_video_prompt_skills');
  expect(screen.getByRole('status').textContent).toContain('rework.skills.importDshResult');
});
