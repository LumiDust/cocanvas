import { loraLabel, type LoraEntry } from './loraCatalog';
import { baseModelMismatch, modelFamily } from './loraNaming';

export interface LoraOption {
  id: string;
  file: string;
  label: string;
  baseModel?: string;
  disabled: boolean;
  /** Why the option cannot be picked, shown next to it instead of hiding the fact. */
  reason?: string;
}

/**
 * Options for a node dropdown. A LoRA trained on another base family is listed but disabled,
 * so the choice is explained rather than silently missing.
 */
export function buildLoraOptions(entries: readonly LoraEntry[], workflowModel: string | undefined): LoraOption[] {
  return entries.map((entry) => {
    const mismatch = baseModelMismatch(workflowModel, entry.baseModel);
    return {
      id: entry.id,
      file: entry.file,
      label: loraLabel(entry),
      baseModel: entry.baseModel,
      disabled: Boolean(mismatch),
      ...(mismatch ? { reason: '底模 ' + mismatch.lora + ' 与当前工作流 ' + mismatch.workflow + ' 不匹配' } : {}),
    };
  });
}

/** Options that can actually be chosen, plus whether anything is selectable at all. */
export function selectableLoras(entries: readonly LoraEntry[], workflowModel: string | undefined): LoraOption[] {
  return buildLoraOptions(entries, workflowModel).filter((option) => !option.disabled);
}

export function familyOf(model: string | undefined): string | undefined {
  return modelFamily(model);
}
