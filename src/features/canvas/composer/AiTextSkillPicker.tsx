import { useState } from 'react';
import { BookOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { UiButton, UiModal } from '@/components/ui';
import { SkillManagerDialog } from '@/features/agents/ui/SkillDialogs';
import type { UserAgentSkill } from '../agent/application/userSkills';
import { availableToTextNode, isTextSkillSelection, MAX_TEXT_SKILLS } from '../application/aiText/promptSkill';

interface Props {
  skills: readonly UserAgentSkill[];
  value?: string[];
  onChange(ids: string[]): void;
}

/** One explicit, ordered, per-node selection. No automatic skill matching or execution. */
export function AiTextSkillPicker({ skills, value, onChange }: Props) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string[] | null>(null);
  const [manage, setManage] = useState(false);
  const selected = isTextSkillSelection(value) ? value : [];
  const choices = skills.filter(availableToTextNode);
  const missing = (id: string) => !choices.some(skill => skill.id === id);
  const names = selected.map(id => choices.find(skill => skill.id === id)?.name ?? t('rework.skills.promptSkillMissing'));
  const close = () => setDraft(null);
  return (
    <>
      <button type="button" className="composer-chip" aria-haspopup="dialog"
        data-active={selected.length ? '' : undefined} title={names.join(' + ') || t('rework.skills.promptSkillPrivacy')}
        onClick={() => setDraft(selected)}>
        <BookOpen />
        <span className="composer-chip__text">{t('rework.skills.promptSkill')}{selected.length ? ' · ' + selected.length : ''}</span>
      </button>
      {draft && <UiModal isOpen title={t('rework.skills.promptSkill')} onClose={close}
        description={t('rework.skills.promptSkillPrivacy', { count: MAX_TEXT_SKILLS })}
        footer={<>
          <UiButton variant="ghost" className="mr-auto" onClick={() => setManage(true)}>{t('rework.skills.manage')}</UiButton>
          <UiButton variant="ghost" onClick={() => setDraft([])}>{t('rework.skills.promptSkillClear')}</UiButton>
          <UiButton variant="secondary" onClick={close}>{t('common.cancel')}</UiButton>
          <UiButton variant="primary" disabled={draft.some(missing)} onClick={() => { onChange(draft); close(); }}>{t('common.confirm')}</UiButton>
        </>}>
        {draft.some(missing) && <p role="alert">{t('rework.skills.promptSkillMissing')}</p>}
        {!choices.length && <p>{t('rework.skills.promptSkillEmpty')}</p>}
        {choices.map(skill => {
          const checked = draft.includes(skill.id);
          return (
            <label key={skill.id} className="flex cursor-pointer items-start gap-3 border-b border-line py-2">
              <input type="checkbox" className="mt-1" aria-label={skill.name} checked={checked}
                disabled={!checked && draft.length >= MAX_TEXT_SKILLS}
                onChange={() => setDraft(checked ? draft.filter(id => id !== skill.id) : [...draft, skill.id])} />
              <span className="min-w-0">
                <span className="block break-words text-sm font-medium">{skill.name}</span>
                <span className="line-clamp-2 text-xs text-text-muted">{skill.description}</span>
              </span>
            </label>
          );
        })}
      </UiModal>}
      {manage && <SkillManagerDialog onClose={() => setManage(false)} />}
    </>
  );
}
