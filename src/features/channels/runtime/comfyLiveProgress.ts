import { create } from 'zustand';
import type { ComfyUIProgress } from '../adapters/comfyui/progress';

// Live events belong to a job, not the project or undo history.
export type LiveStep = ComfyUIProgress & { nodeName?: string };
export const useComfyProgress = create<Record<string, LiveStep | undefined>>(() => ({}));

export function publishComfyProgress(id: string, step: LiveStep | null) {
  if (step) useComfyProgress.setState({ [id]: step });
  else if (useComfyProgress.getState()[id]) {
    const next = { ...useComfyProgress.getState() };
    delete next[id];
    useComfyProgress.setState(next, true);
  }
}
