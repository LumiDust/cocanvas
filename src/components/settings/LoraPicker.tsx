import { useTranslation } from 'react-i18next';
import { buildLoraOptions } from '@/features/channels/application/loraOptions';
import type { LoraEntry } from '@/features/channels/application/loraCatalog';

export interface LoraChoice {
  name: string;
  strength: number;
}

/**
 * Restricted picker: options from another base family are listed but disabled,
 * so the reason is visible instead of the entry silently missing.
 */
export function LoraPicker({ entries, workflowModel, value, onChange, capability, automatic = true, adjustable = true }: {
  entries: readonly LoraEntry[];
  workflowModel: string | undefined;
  value: LoraChoice | undefined;
  onChange(next: LoraChoice | undefined): void;
  capability?: string;
  automatic?: boolean;
  adjustable?: boolean;
}) {
  const { t } = useTranslation();
  const options = buildLoraOptions(entries, workflowModel)
    .filter((option) => !capability || entries.find((entry) => entry.id === option.id)?.tags.includes(capability) || option.disabled);

  return <div className="flex items-center gap-1" data-testid="lora-picker">
    <select
      aria-label={t('ui.comfy.loraLibrary')}
      className="h-7 min-w-0 flex-1 rounded-md border border-line bg-transparent px-1 text-xs"
      value={value?.name ?? ''}
      onChange={(event) => {
        const file = event.target.value;
        const entry = entries.find((item) => item.file === file);
        onChange(entry ? { name: entry.file, strength: value?.strength ?? 1 } : undefined);
      }}
    >
      <option value="">{t(automatic ? 'ui.comfy.loraNone' : 'ui.comfy.keepSlot')}</option>
      {value && !options.some(item => item.file === value.name) && <option disabled value={value.name}>{value.name}</option>}
      {options.map((option) => <option key={option.id} value={option.file} disabled={option.disabled} title={option.reason}>
        {option.label}{option.disabled ? ' · ' + t('ui.comfy.loraBlocked') : ''}
      </option>)}
    </select>
    {value && adjustable && <label className="flex shrink-0 items-center gap-1">
      {t('ui.comfy.loraStrength')}
      <input
      type="number" min={0} max={2} step={0.05} value={value.strength}
      aria-label={t('ui.comfy.loraStrength')}
      onChange={(event) => onChange({ name: value.name, strength: Math.min(2, Math.max(0, Number(event.target.value) || 0)) })}
      className="h-7 w-16 rounded-md border border-line bg-transparent px-1 text-xs" /></label>}
  </div>;
}
