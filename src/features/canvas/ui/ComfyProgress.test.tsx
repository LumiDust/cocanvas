// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { publishComfyProgress } from '@/features/channels/runtime/comfyLiveProgress';
import { GenerationProgress, WaitingLabel } from './NodeGenerationFace';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const id = 'custom-local-comfy-v2-live';
afterEach(() => { cleanup(); publishComfyProgress(id, null); });

it('shows only current node progress and clears it between stages or when polling', () => {
  render(<>
    <GenerationProgress jobId={id} startedAt={1} expectedDurationMs={1000} />
    <WaitingLabel jobId={id} startedAt={null} render={() => 'waiting'} />
  </>);
  expect(document.querySelector('.node-progress')).toBeNull();
  act(() => publishComfyProgress(id, { type: 'progress', currentNode: '5', nodeName: 'KSampler',
    step: 3, totalSteps: 12, progress: 0.25 }));
  expect(screen.getByText('KSampler #5')).toBeTruthy();
  expect(screen.getByText(/3\/12 · 25%/)).toBeTruthy();
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('25');
  act(() => publishComfyProgress(id, { type: 'executing', currentNode: '6', nodeName: 'VAEDecode' }));
  expect(screen.getByText('VAEDecode #6')).toBeTruthy();
  expect(screen.queryByRole('progressbar')).toBeNull();
  act(() => publishComfyProgress(id, null));
  expect(screen.getByText('waiting')).toBeTruthy();
});
