import test from 'node:test'
import assert from 'node:assert/strict'
import { composeTurnContext, TURN_POLICIES, DEFAULT_TURN_POLICY } from '../src/turnPolicy.ts'
test('routine work defaults to a direct-execution policy that forbids broad pre-audits', () => {
  const text = composeTurnContext(DEFAULT_TURN_POLICY)
  assert.match(text, /直接执行/)
  assert.match(text, /一次/)
  assert.match(text, /日志|文档|历史/)
  assert.match(text, /达到目标即停止/)
  assert.match(text, /不要自行扩展为统计资源、修改代码、安装依赖、添加测试/)
})
test('policy keeps existing reference context after the operating rule', () => {
  const text = composeTurnContext('plan', 'Linked reference frame')
  assert.match(text, /先确认/)
  assert.ok(text.indexOf('先确认') < text.indexOf('Linked reference frame'))
  assert.equal(text.charCodeAt(text.indexOf('Linked reference frame') - 1), 10)
})
test('deep investigation is the only policy that invites broad log and history reads', () => {
  const direct = composeTurnContext('direct'), deep = composeTurnContext('deep')
  assert.doesNotMatch(direct, /允许全面检查/)
  assert.match(deep, /全面/)
  assert.equal(TURN_POLICIES.length, 3)
  assert.deepEqual(TURN_POLICIES.map(p => p.id), ['direct', 'plan', 'deep'])
})
test('empty extras never add blank separator text', () => {
  assert.equal(composeTurnContext('direct', '   '), composeTurnContext('direct'))
})
