import test from 'node:test'
import assert from 'node:assert/strict'
import { chooseGeneratorWorkflow } from '../src/generatorWorkflow.ts'
test('video entry opens an editable draft even when every known template is unready',()=>{
 assert.equal(chooseGeneratorWorkflow(undefined,[{id:'known-video',available:false}],undefined),'known-video')
})
test('available file workflows still take precedence over the unready default template',()=>{
 assert.equal(chooseGeneratorWorkflow(undefined,[{id:'missing',available:false},{id:'verified-file',available:true}],'missing'),'verified-file')
})
test('an explicit workflow choice is preserved and an empty catalogue stays visibly unsupported',()=>{
 assert.equal(chooseGeneratorWorkflow('explicit',[{id:'other',available:true}],'preferred'),'explicit')
 assert.equal(chooseGeneratorWorkflow(undefined,[],undefined),undefined)
})
