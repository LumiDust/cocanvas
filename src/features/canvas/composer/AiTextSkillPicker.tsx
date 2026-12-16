import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { UiButton, UiSelect } from '@/components/ui';
import { SkillManagerDialog } from '@/features/agents/ui/SkillDialogs';
import { listAiTextSkillReferences, pickAiTextSkill } from '../application/aiText/promptSkill';
import type { UserAgentSkill } from '../agent/application/userSkills';

export function AiTextSkillPicker({ skills, skillId, referenceId, onChange }: {
  skills: readonly UserAgentSkill[];
  skillId?: string | null;
  referenceId?: string | null;
  onChange(skillId: string | null, referenceId: string | null): void;
}) {
  const { t } = useTranslation();
  const [manager, setManager] = useState(false);
  const selected = skillId ? pickAiTextSkill(skillId, skills) : undefined;
  const refs = selected ? listAiTextSkillReferences(selected, skills) : [];
  const hint = t('rework.skills.promptSkillPrivacy');
  return (
    <div className="nodrag flex min-w-0 flex-wrap items-center gap-1" title={hint}>
      <UiSelect aria-label={t('rework.skills.promptSkill')} className="max-w-48"
        value={skillId ?? ''} onChange={(event) => onChange(event.target.value || null, null)}>
        <option value="">{t('rework.skills.promptSkillNone')}</option>
        {skillId && !selected && <option value={skillId}>{t('rework.skills.promptSkillMissing')}</option>}
        {skills.filter((skill) => skill.surface === 'all' || skill.surface === 'canvas').map((skill) => (
          <option key={skill.id} value={skill.id}>{skill.name}</option>
        ))}
      </UiSelect>
      {selected && (refs.length > 0 || referenceId) && (
        <UiSelect aria-label={t('rework.skills.promptReference')} className="max-w-44"
          value={referenceId ?? ''} onChange={(event) => onChange(selected.id, event.target.value || null)}>
          <option value="">{t('rework.skills.promptReferenceNone')}</option>
          {referenceId && !refs.some((ref) => ref.id === referenceId) && <option value={referenceId}>{t('rework.skills.promptSkillMissing')}</option>}
          {refs.map((ref) => <option key={ref.id} value={ref.id}>{ref.id}</option>)}
        </UiSelect>
      )}
      <UiButton variant="ghost" title={hint} onClick={() => setManager(true)}>{t('rework.skills.manageTitle')}</UiButton>
      {manager && <SkillManagerDialog onClose={() => setManager(false)} />}
    </div>
  );
}
