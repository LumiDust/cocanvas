import test from 'node:test'
import assert from 'node:assert/strict'
import { filterSkills } from '../src/skillSearch.ts'

// Synthetic catalogue size mirrors the observed 56-entry native response.
// These five names are real native skills, deliberately placed past row eight.
const h3Skills = [
  { name: 'h3-prompt-writing', description: 'Write MiniMax H3 video generation prompts.' },
  { name: 'minimax-h3-character-sheets', description: 'H3 角色四视图、动作图与英文提示词。' },
  { name: 'minimax-h3-character-swap', description: 'MiniMax H3 视频角色替换与动作迁移提示词。' },
  { name: 'minimax-h3-first-person-shorts', description: 'H3 第一人称二次元短片提示词。' },
  { name: 'minimax-h3-prompt-collaborator', description: '用中文协作梳理 H3 视频提示词。' },
]
const catalogue = [
  ...Array.from({ length: 51 }, (_, index) => ({ name: `fixture-skill-${index}`, description: 'Synthetic unrelated skill' })),
  ...h3Skills,
]

test('an empty slash query retains all 56 native choices, original order and original entries', () => {
  const results = filterSkills(catalogue, '')
  assert.equal(results.length, 56)
  assert.deepEqual(results.slice(51).map(skill => skill.name), [
    'h3-prompt-writing',
    'minimax-h3-character-sheets',
    'minimax-h3-character-swap',
    'minimax-h3-first-person-shorts',
    'minimax-h3-prompt-collaborator',
  ])
  assert.equal(results[55], catalogue[55])
})

test('native names and descriptions are searchable case-insensitively in either menu', () => {
  assert.deepEqual(filterSkills(catalogue, ' H3 ').map(skill => skill.name), [
    'h3-prompt-writing',
    'minimax-h3-character-sheets',
    'minimax-h3-character-swap',
    'minimax-h3-first-person-shorts',
    'minimax-h3-prompt-collaborator',
  ])
  assert.deepEqual(filterSkills(catalogue, '提示词').map(skill => skill.name), [
    'minimax-h3-character-sheets',
    'minimax-h3-character-swap',
    'minimax-h3-first-person-shorts',
    'minimax-h3-prompt-collaborator',
  ])
  assert.deepEqual(filterSkills(catalogue, '动作迁移').map(skill => skill.name), ['minimax-h3-character-swap'])
  assert.deepEqual(filterSkills(catalogue, 'PROMPTS').map(skill => skill.name), ['h3-prompt-writing'])
  assert.deepEqual(filterSkills([{ name: 'No description' }], 'missing'), [])
  assert.deepEqual(filterSkills(catalogue, 'not-in-the-catalogue'), [])
  assert.equal(catalogue.length, 56)
})
