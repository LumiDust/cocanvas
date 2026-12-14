import { submitCustomChatCompletion } from '../runtime/channelChat';
import { describe, expect, it, vi } from 'vitest';
import { isManualAlias, proposeAliases } from './loraAliases';
import { useLoraLibraryStore } from '../store/loraLibraryStore';
import { suggestAlias } from './loraNaming';

const entry = { id: 'motion', file: 'private/motion.safetensors', tags: ['motion'], updatedAt: 1,
  baseModel: 'minimax_h3', triggerWords: ['private trigger'], note: 'private notes' };
const signal = new AbortController().signal;

describe('LoRA aliases', () => {
  it('protects manual names and recognizes old automatic ones', () => {
    expect(isManualAlias({ ...entry, alias: 'custom' })).toBe(true);
    expect(isManualAlias({ ...entry, alias: suggestAlias(entry.file, entry.baseModel) })).toBe(false);
    expect(isManualAlias({ ...entry, alias: 'custom', aliasSource: 'ai' })).toBe(false);
  });

  it('previews locally and applies once without losing metadata', async () => {
    const state = useLoraLibraryStore.getState();
    useLoraLibraryStore.setState({ libraries: { server: { entries: [entry], missing: [], syncedAt: 1 } } });
    const changes = await proposeAliases([entry], '', 'zh', signal);
    expect(useLoraLibraryStore.getState().libraries.server.entries[0]).toEqual(entry);
    expect(state.applyAliases('server', changes)).toBe(1);
    const saved = useLoraLibraryStore.getState().libraries.server.entries[0];
    expect(saved).toMatchObject({ tags: ['motion'], alias: changes[0].next, note: entry.note,
      triggerWords: entry.triggerWords, file: entry.file });
    expect(state.applyAliases('server', changes)).toBe(0);
  });

  it('skips manual changes made during preview', async () => {
    const state = useLoraLibraryStore.getState();
    useLoraLibraryStore.setState({ libraries: { server: { entries: [entry], missing: [], syncedAt: 1 } } });
    const changes = await proposeAliases([entry], '', 'zh', signal);
    state.annotate('server', entry.id, { alias: 'keep', aliasSource: 'manual' });
    expect(state.applyAliases('server', changes)).toBe(0);
    expect(useLoraLibraryStore.getState().libraries.server.entries[0].alias).toBe('keep');
  });
});

vi.mock('../runtime/channelChat', () => ({ submitCustomChatCompletion: vi.fn() }));
const chat = vi.mocked(submitCustomChatCompletion);
it('sends only allowed metadata to the selected model and maps reordered aliases', async () => {
  const items = [entry, { ...entry, id: 'two', file: 'local\\other.safetensors', baseModel: 'path/to/H3', alias: 'old' }];
  chat.mockResolvedValueOnce({ raw: null, text: '\x60\x60\x60json\n{"aliases":[{"id":1,"alias":"H3 · 旋转"},{"id":0,"alias":"H3 · 移动"}]}\n\x60\x60\x60' });
  const changes = await proposeAliases(items, 'chosen', 'zh', signal);
  expect(chat).toHaveBeenCalledTimes(1);
  const [model, payload] = chat.mock.calls[0];
  expect(model).toBe('chosen');
  const messages = (payload as {messages: {content:string}[]}).messages;
  expect(JSON.parse(messages[1].content)).toEqual([
    { id: 0, file: 'motion.safetensors', base: 'minimax_h3', tags: ['motion'] },
    { id: 1, file: 'other.safetensors', base: 'H3', tags: ['motion'] },
  ]);
  expect(changes.map(c => [c.id, c.next, c.source])).toEqual([['motion','H3 · 移动','ai'],['two','H3 · 旋转','ai']]);
});
it.each(['no json', '{"aliases":[]}', '{"aliases":[{"id":0,"alias":"a"},{"id":0,"alias":"b"}]}',
  '{"aliases":[{"id":2,"alias":"bad"}]}'])('rejects invalid responses %s', async text => {
  chat.mockResolvedValueOnce({ raw: null, text });
  await expect(proposeAliases([entry], 'chosen', 'zh', signal)).rejects.toThrow();
});
it('does not dispatch another batch after cancellation', async () => {
  const controller = new AbortController();
  chat.mockClear().mockImplementationOnce(async () => {
    controller.abort();
    return { raw: null, text: '{}' };
  });
  await expect(proposeAliases(Array(33).fill(entry), 'chosen', 'zh', controller.signal)).rejects.toThrow();
  expect(chat).toHaveBeenCalledTimes(1);
});

it('accepts a wrapped response with numeric strings and punctuation in display labels', async () => {
  chat.mockResolvedValueOnce({ raw: null, text: '<think>reason</think>\nHere is the JSON:\n{"aliases":[{"id":"0","alias":"H3 · 镜头推/拉"}]}' });
  const changes = await proposeAliases([entry], 'chosen', 'zh', signal);
  expect(changes[0].next).toBe('H3 · 镜头推/拉');
});

it('keeps valid rows in a 19-item response without guessing missing or duplicate ids', async () => {
  const batch = Array.from({ length: 19 }, (_, id) => ({ ...entry, id: String(id) }));
  const aliases = batch.slice(0, 18).map((item, id) => ({ id, alias: 'name ' + item.id }));
  aliases.push({ id: 2, alias: 'ambiguous' });
  aliases[5].alias = '';
  chat.mockResolvedValueOnce({ raw: null, text: JSON.stringify({ aliases }) });
  const changes = await proposeAliases(batch, 'chosen', 'zh', signal);
  expect(changes).toHaveLength(16);
  expect(changes.map(change => change.id)).toEqual(batch.filter((_, i) => ![2,5,18].includes(i)).map(item => item.id));
});
