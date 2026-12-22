import { useState } from 'react';
import { BookOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { UiButton, UiModal, UiSelect } from '@/components/ui';
import { SkillManagerDialog } from '@/features/agents/ui/SkillDialogs';
import type { UserAgentSkill } from '../agent/application/userSkills';
import { availableToTextNode, isTextSkillSelection, listAiTextSkillReferences, MAX_TEXT_SKILLS } from '../application/aiText/promptSkill';

interface Props {
  skills: readonly UserAgentSkill[];
  value?: string[];
  references?: Record<string, string>;
  onChange(ids: string[], references: Record<string, string>): void;
}

/** One explicit, ordered, per-node selection. No automatic skill matching or execution. */
export function AiTextSkillPicker({ skills, value, references, onChange }: Props) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string[] | null>(null);
  const [refs, setRefs] = useState<Record<string, string>>({});
  const [manage, setManage] = useState(false);
  const selected = isTextSkillSelection(value) ? value : [];
  const choices = skills.filter(availableToTextNode);
  const missing = (id: string) => {
    const skill = choices.find(item => item.id === id);
    return !skill || (!!refs[id] && !listAiTextSkillReferences(skill, skills).some(ref => ref.id === refs[id]));
  };
  const confirm = () => {
    if (!draft) return;
    onChange(draft, Object.fromEntries(draft.filter(id => refs[id]).map(id => [id, refs[id]])));
    close();
  };
  const names = selected.map(id => choices.find(skill => skill.id === id)?.name ?? t('rework.skills.promptSkillMissing'));
  const close = () => setDraft(null);
  return (
    <>
      <button type="button" className="composer-chip" aria-haspopup="dialog"
        data-active={selected.length ? '' : undefined} title={names.join(' + ') || t('rework.skills.promptSkillPrivacy')}
        onClick={() => { setDraft(selected); setRefs(references ?? {}); }}>
        <BookOpen />
        <span className="composer-chip__text">{t('rework.skills.promptSkill')}{selected.length ? ' · ' + selected.length : ''}</span>
      </button>
      {draft && <UiModal isOpen title={t('rework.skills.promptSkill')} onClose={close}
        description={t('rework.skills.promptSkillPrivacy', { count: MAX_TEXT_SKILLS })}
        footer={<>
          <UiButton variant="ghost" className="mr-auto" onClick={() => setManage(true)}>{t('rework.skills.manage')}</UiButton>
          <UiButton variant="ghost" onClick={() => { setDraft([]); setRefs({}); }}>{t('rework.skills.promptSkillClear')}</UiButton>
          <UiButton variant="secondary" onClick={close}>{t('common.cancel')}</UiButton>
          <UiButton variant="primary" disabled={draft.some(missing)} onClick={confirm}>{t('common.confirm')}</UiButton>
        </>}>
        {draft.some(missing) && <p role="alert">{t('rework.skills.promptSkillMissing')}</p>}
        {draft.map(id => {
          const skill = choices.find(item => item.id === id);
          if (!skill) return null;
          const options = listAiTextSkillReferences(skill, skills);
          if (!options.length && !refs[id]) return null;
          return (
            <label key={id} className="mb-2 block text-xs">
              {skill.name} · {t('rework.skills.promptReference')}
              <UiSelect aria-label={skill.name + ' · ' + t('rework.skills.promptReference')} className="mt-1 w-full" value={refs[id] ?? ''}
                onChange={event => setRefs({ ...refs, [id]: event.target.value })}>
                <option value="">{t('rework.skills.promptReferenceNone')}</option>
                {missing(id) && <option value={refs[id]}>{t('rework.skills.promptSkillMissing')}</option>}
                {options.map(ref => <option key={ref.id} value={ref.id}>{ref.id}</option>)}
              </UiSelect>
            </label>
          );
        })}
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
