export interface SearchableSkill { name: string; description?: string }

/** Preserve native catalogue order, identity and completeness for every caller. */
export function filterSkills<T extends SearchableSkill>(skills: readonly T[], query: string): T[] {
  const search = query.trim().toLowerCase()
  return skills.filter(skill => !search || skill.name.toLowerCase().includes(search) || (skill.description ?? '').toLowerCase().includes(search))
}
