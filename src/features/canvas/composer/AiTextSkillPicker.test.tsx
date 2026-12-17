// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useState } from 'react';
import type { UserAgentSkill } from '../agent/application/userSkills';
import { AiTextSkillPicker } from './AiTextSkillPicker';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
afterEach(cleanup);

const one: UserAgentSkill = {
  id: 'user-skill-first', surface: 'all', source: 'user', tools: [],
  createdAt: 1, updatedAt: 1, name: 'H3 writing', description: 'Shots', instructions: 'Hold.',
};
const skills: UserAgentSkill[] = [
  one,
  { ...one, name: 'Collaboration', id: 'user-skill-second', surface: 'canvas' },
  { ...one, name: 'Other', id: 'user-skill-third' },
  { ...one, name: 'Not on canvas', id: 'user-skill-stage', surface: 'stage' },
];

it('chooses two skills in order for this node only and supports cancel and clear', async () => {
  const changed = vi.fn();
  function Harness() {
    const [ids, setIds] = useState<string[]>([]);
    return <AiTextSkillPicker skills={skills} value={ids} onChange={next => { setIds(next); changed(next); }} />;
  }
  render(<Harness />);
  const open = () => fireEvent.click(screen.getByRole('button', { name: /rework.skills.promptSkill/ }));
  const select = async (name: string) => fireEvent.click(await screen.findByRole('checkbox', { name }));
  open();
  await select('Collaboration');
  await select('H3 writing');
  expect(screen.queryByRole('checkbox', { name: 'Not on canvas' })).toBeNull();
  expect((screen.getByRole('checkbox', { name: 'Other' }) as HTMLInputElement).disabled).toBe(true);
  expect(changed).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'common.confirm' }));
  expect(changed).toHaveBeenCalledWith(['user-skill-second', 'user-skill-first']);
  open();
  await select('Collaboration');
  fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
  expect(changed).toHaveBeenCalledTimes(1);
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'rework.skills.promptSkillClear' }));
  fireEvent.click(screen.getByRole('button', { name: 'common.confirm' }));
  expect(changed).toHaveBeenLastCalledWith([]);
});
