import test from 'node:test'
import assert from 'node:assert/strict'
import { agentPickerPresentation } from '../src/composerPresentation.ts'
const words={choose:'选择智能体',defaultModel:'默认模型',savedModel:'已保存模型',model:'模型'}
test('full native provider stays identifiable without occupying the whole composer row',()=>{
 const p=agentPickerPresentation({id:'dsh-workbench',label:'DSH完整项目助手',model_options:[{value:'["group","model"]',label:'DeepSeek V4.1 Flash'}]},'["group","model"]',words)
 assert.equal(p.agent,'DSH');assert.equal(p.model,'DeepSeek V4.1 Flash')
 assert.match(p.detail,/DSH完整项目助手/);assert.match(p.detail,/DeepSeek V4.1 Flash/)
})
test('default model is explicit and never claims to have switched the native model',()=>{
 const p=agentPickerPresentation({id:'dsh-workbench',label:'DSH完整项目助手'},'',words)
 assert.equal(p.model,'默认模型');assert.equal(p.agent,'DSH')
})
test('an unlisted saved model keeps a readable non-JSON label instead of silently substituting another model',()=>{
 const p=agentPickerPresentation({id:'custom',label:'A long custom provider'},'["private-provider","saved-model"]',words)
 assert.equal(p.agent,'A long custom provider');assert.equal(p.model,'已保存模型')
 assert(!p.detail.includes('["'));assert(!p.detail.includes('private-provider'))
})
test('missing provider still has an accessible selection prompt',()=>{
 const p=agentPickerPresentation(undefined,'',words)
 assert.equal(p.agent,'选择智能体');assert.equal(p.model,'默认模型')
})
