import test from 'node:test'
import assert from 'node:assert/strict'
import { groupModelChoices } from '../src/modelChoices.ts'
const entries=[{id:'qwen',label:'Qwen Image 2.1',desc:'中文图片',files:['qwen.safetensors']},{id:'missing',label:'Flux template',desc:'模板',files:['flux.safetensors']}]
test('runnable workflow choices stay separate from unavailable templates',()=>{
 const p=groupModelChoices(entries,id=>id==='qwen','')
 assert.deepEqual(p.available.map(m=>m.id),['qwen']);assert.deepEqual(p.unavailable.map(m=>m.id),['missing'])
})
test('search matches a model label description or actual required filename',()=>{
 assert.equal(groupModelChoices(entries,()=>true,'中文').available.length,1)
 assert.equal(groupModelChoices(entries,()=>true,'QWEN.SAFETENSORS').available[0].id,'qwen')
 assert.equal(groupModelChoices(entries,()=>true,'unknown').available.length,0)
})
