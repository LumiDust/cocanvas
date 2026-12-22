// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SkillManagerDialog } from './SkillDialogs';
import { useAgentSkillStore, type UserAgentSkill } from '@/features/canvas/agent/application/userSkills';

const disk = vi.hoisted(() => ({ skills: [] as UserAgentSkill[] }));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/features/workbench/application/workspaceDocument', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/features/workbench/application/workspaceDocument')>();
  return {
    ...original,
    createWorkspaceDocument(key: string, ...args: [() => unknown, (input: unknown) => unknown]) {
      if (key === 'storyboard-copilot:agent-skill-dsh-references:v1') {
        let data: unknown = {};
        return { load: () => structuredClone(data), save: (value: unknown) => { data = structuredClone(value); },
          status: () => ({ mode: 'persistent' }) };
      }
      if (key !== 'storyboard-copilot:agent-skills:v1') return original.createWorkspaceDocument(key, ...args);
      return {
        load: () => structuredClone(disk.skills),
        save: (skills: UserAgentSkill[]) => { disk.skills = structuredClone(skills); },
        status: () => ({ mode: 'persistent' }),
      };
    },
  };
});

beforeEach(() => { Element.prototype.scrollIntoView = vi.fn(); });

afterEach(() => {
  cleanup();
  disk.skills = [];
  useAgentSkillStore.setState({ skills: [], initialized: false });
});

describe('My Skills editor', () => {
  it('imports Markdown, edits through the pencil, and reopens the saved skill with its original identity', async () => {
    const file = Object.assign(new File([], 'shot.md', { type: 'text/markdown' }), {
      text: async () => '---\nname: Shot skill\ndescription: Preserve identity\nsurface: canvas\ntools: [asset_read]\n---\nRead the guide.',
    });
    const { unmount } = render(<SkillManagerDialog onClose={() => {}} />);
    const manager = screen.getByRole('dialog', { name: 'rework.skills.manageTitle' });
    fireEvent.change(manager.querySelector('input[type="file"]')!, { target: { files: [file] } });
    const editButton = await within(manager).findByRole('button', { name: 'rework.skills.edit' });
    const [imported] = disk.skills;
    expect(imported).toMatchObject({ name: 'Shot skill', source: 'user', surface: 'canvas', tools: ['asset_read'] });

    fireEvent.click(editButton);
    const editor = within(screen.getByRole('dialog', { name: 'rework.skills.editTitle' }));
    fireEvent.change(editor.getByDisplayValue('Shot skill'), { target: { value: 'Edited shot skill' } });
    fireEvent.change(editor.getByDisplayValue('Preserve identity'), { target: { value: 'Preserve look direction' } });
    fireEvent.click(editor.getByRole('button', { name: 'rework.skills.surface' }));
    fireEvent.click(screen.getByRole('option', { name: 'rework.skills.surfaces.home' }));
    fireEvent.click(editor.getByRole('button', { name: 'asset_read' }));
    fireEvent.change(editor.getByDisplayValue('Read the guide.'), { target: { value: 'Read the guide and preserve eyeline.' } });
    fireEvent.click(editor.getByRole('button', { name: 'common.save' }));

    await waitFor(() => {
      expect(editor.queryByRole('alert')?.textContent).toBeUndefined();
      expect(within(manager).getByText('Edited shot skill')).toBeTruthy();
    });
    expect(screen.queryByRole('dialog', { name: 'rework.skills.editTitle' })).toBeNull();
    expect(disk.skills).toEqual([{
      ...imported,
      name: 'Edited shot skill',
      description: 'Preserve look direction',
      surface: 'home',
      tools: [],
      instructions: 'Read the guide and preserve eyeline.',
      updatedAt: expect.any(Number),
    }]);
    expect(disk.skills[0].updatedAt).toBeGreaterThanOrEqual(imported.updatedAt);

    unmount();
    useAgentSkillStore.setState({ skills: [], initialized: false });
    render(<SkillManagerDialog onClose={() => {}} />);
    await screen.findByText('Edited shot skill');
    fireEvent.click(screen.getByRole('button', { name: 'rework.skills.edit' }));
    expect(screen.getByDisplayValue('Read the guide and preserve eyeline.')).toBeTruthy();
  });

  it('continues to reject metadata in a store update rather than letting edits change identity', async () => {
    const original = await useAgentSkillStore.getState().create({
      name: 'Original', description: 'Fixture', surface: 'all', tools: [], instructions: 'Read the guide.',
    });
    const invalidPatch = { ...original, id: 'user-skill-forged' };
    await expect(useAgentSkillStore.getState().update(original.id, invalidPatch)).rejects.toThrow(/Unrecognized keys/);
    expect(disk.skills).toEqual([original]);
  });
});
