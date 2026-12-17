// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LoraAliasDialog } from './LoraAliasDialog';
import { useLoraLibraryStore } from '@/features/channels/store/loraLibraryStore';
import { submitCustomChatCompletion } from '@/features/channels/runtime/channelChat';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, args?: { detail?: string }) => key + (args?.detail ?? ''), i18n: { language: 'zh' } }) }));
vi.mock('@/features/channels/runtime/channelChat', () => ({ submitCustomChatCompletion: vi.fn() }));
vi.mock('@/features/canvas/application/chatModelCatalog', () => ({
  useChatModelCatalog: () => [{ id: 'selected', usable: true, providerLabel: 'Provider', modelId: 'test' }],
}));
vi.mock('@/features/channels/application/channelService', () => ({
  resolveNativeChannelModel: () => ({ model: { operations: ['chat'] } }),
}));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('waits for explicit preview and applies only checked aliases', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const entries = ['first', 'second'].map(id => ({ id, file: id + '.safetensors', tags: [], updatedAt: 1 }));
  useLoraLibraryStore.setState({ libraries: { local: { entries, missing: [], syncedAt: 1 } } });
  const applied = vi.fn();
  const chat = vi.mocked(submitCustomChatCompletion);
  chat.mockResolvedValueOnce({ raw: null, text: '{"aliases":[{"id":1,"alias":"second name"},{"id":0,"alias":"first name"}]}' });
  render(<LoraAliasDialog entries={entries} libraryKey="local" onClose={vi.fn()} onApplied={applied} />);
  const preview = screen.getByRole('button', { name: 'ui.comfy.aliasPreview' });
  expect(preview.hasAttribute('disabled')).toBe(true);
  fireEvent.keyDown(screen.getByRole('button', { name: 'ui.comfy.aliasModel' }), { key: 'ArrowDown' });
  expect(chat).not.toHaveBeenCalled();
  fireEvent.click(preview);
  const second = await screen.findByText('second name');
  expect(chat).toHaveBeenCalledWith('selected', expect.anything());
  expect(useLoraLibraryStore.getState().libraries.local.entries).toEqual(entries);
  fireEvent.click(second);
  fireEvent.click(screen.getByRole('button', { name: 'ui.comfy.aliasApply' }));
  expect(applied).toHaveBeenCalledWith(1, 1);
  expect(useLoraLibraryStore.getState().libraries.local.entries.map(e => e.alias)).toEqual(['first name', undefined]);
});

it.each([
  ['channel', 'ui.comfy.aliasFailedHTTP 502 · upstream'],
  ['empty', 'ui.comfy.aliasEmpty'],
  ['cut', 'ui.comfy.aliasTruncated'],
  ['format', 'ui.comfy.aliasFormat'],
])('shows the %s failure without applying changes or exposing raw data', async (type, expected) => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const entries = [{ id: 'a', file: 'one.safetensors', tags: [], updatedAt: 1 }];
  const chat = vi.mocked(submitCustomChatCompletion);
  if (type === 'channel') chat.mockRejectedValueOnce({ status: 502, category: 'upstream', message: 'private data' });
  else chat.mockResolvedValueOnce({ raw: null, text: type === 'empty' ? '' : 'private data', finishReason: type === 'cut' ? 'length' : 'stop' });
  render(<LoraAliasDialog entries={entries} libraryKey="local" onClose={vi.fn()} onApplied={vi.fn()} />);
  fireEvent.keyDown(screen.getByRole('button', { name: 'ui.comfy.aliasModel' }), { key: 'ArrowDown' });
  fireEvent.click(screen.getByRole('button', { name: 'ui.comfy.aliasPreview' }));
  expect((await screen.findByRole('alert')).textContent).toBe(expected);
  expect(screen.getByRole('button', { name: 'ui.comfy.aliasApply' }).hasAttribute('disabled')).toBe(true);
});
