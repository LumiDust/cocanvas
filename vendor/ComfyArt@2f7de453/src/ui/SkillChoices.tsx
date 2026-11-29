import type { ReactNode } from 'react'
import { filterSkills, type SearchableSkill } from '../skillSearch'

export function SkillChoices<T extends SearchableSkill>({ skills, query, loading, error, onPick, onQueryChange, icon }: {
  skills: readonly T[]
  query: string
  loading: boolean
  error: string
  onPick: (skill: T) => void
  onQueryChange?: (query: string) => void
  icon?: ReactNode
}) {
  const filtered = filterSkills(skills, query)
  return (
    <section className="ca-native-skills" data-source="dsh-native" aria-label="DSH 原生技能" aria-busy={loading || undefined}>
      <div className="ca-native-skills__intro">
        <div className="ca-native-skills__head"><strong>DSH 原生技能</strong><span>dsh-native</span></div>
        {onQueryChange && (
          <input type="search" className="ca-native-skills__search" aria-label="搜索 DSH 原生技能" placeholder="搜索名称或说明，如 H3 / 提示词" value={query} onChange={event => onQueryChange(event.target.value)} />
        )}
        <div className="ca-native-skills__count" data-skill-count={filtered.length} role="status" aria-live="polite">
          {query.trim() ? `匹配 ${filtered.length} 项 / 全部 ${skills.length} 项` : `全部 ${skills.length} 项`}
        </div>
      </div>
      <div className="ca-native-skills__results">
        {loading ? <div className="ca-menu__empty" data-skill-status="loading" role="status">正在读取项目原生技能…</div>
          : error ? <div className="ca-menu__empty" data-skill-status="error" role="alert">读取原生技能失败：{error}</div>
          : filtered.length === 0 ? <div className="ca-menu__empty" data-skill-status="empty">{query.trim() ? '没有匹配的原生技能，请尝试名称或说明中的其他词。' : '项目未暴露原生技能。'}</div>
          : filtered.map(skill => (
            <button key={skill.name} type="button" className="ca-menu__item ca-native-skills__item" data-native-skill={skill.name} title={skill.description ? `${skill.name}\n${skill.description}` : skill.name} onClick={() => onPick(skill)}>
              {icon && <span className="ca-icon">{icon}</span>}
              <span className="ca-native-skills__text"><span className="ca-native-skills__name">{skill.name}</span><span className="ca-native-skills__description">{skill.description || '未提供说明'}</span></span>
              <span className="ca-menu__key">原生</span>
            </button>
          ))}
      </div>
    </section>
  )
}
