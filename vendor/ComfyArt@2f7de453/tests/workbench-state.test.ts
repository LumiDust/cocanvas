import assert from 'node:assert/strict'
import test from 'node:test'
import { createWorkbenchClient, runtimeLabel } from '../src/workbenchState.ts'

const state = {project:'P',agents:[],agent_ready:false,default_agent:'',backend:{url:'http://127.0.0.1:1',reachable:false},workspace:{name:'',path:'',exists:false,chosen:false}}
test('uses authenticated transport, explicit project and no-store without starting services', async () => {
  const calls: Array<{path:string; init?:RequestInit}> = []
  const client = createWorkbenchClient(async (path,init) => { calls.push({path,init}); return Response.json(state) })
  assert.equal((await client.read('P')).workspace.chosen,false)
  assert.equal(calls[0].path,'/comfyart/workbench/state?project=P')
  assert.equal(calls[0].init?.cache,'no-store')
  assert.equal(calls.length,1)
})
test('directory creation requires a distinct confirmed request', async () => {
  const bodies: Array<Record<string,unknown>>=[]
  const client=createWorkbenchClient(async (_path,init) => {const body=JSON.parse(String(init?.body));bodies.push(body);return Response.json(body.create?{saved:true,created:true}:{needs_confirmation:true,created:false})})
  const choice={project:'P',name:' My Film ',path:' E:/Projects/Film ',create:false}
  assert.equal((await client.save(choice)).needs_confirmation,true)
  assert.equal(bodies[0].create,false)
  assert.equal(bodies[0].name,'My Film')
  assert.equal((await client.save({...choice,create:true})).saved,true)
  assert.equal(bodies[1].create,true)
})
test('empty workspace never dispatches and HTTP errors are visible',async()=>{
  let count=0
  const client=createWorkbenchClient(async()=>{count++;return Response.json({error:'path is not a directory'},{status:400})})
  await assert.rejects(client.save({project:'P',name:' ',path:'E:/x',create:false}),/工作区/)
  assert.equal(count,0)
  await assert.rejects(client.save({project:'P',name:'Film',path:'E:/x',create:false}),/path is not a directory/)
})
test('rejects another project and malformed backend responses',async()=>{
  await assert.rejects(createWorkbenchClient(async()=>Response.json({...state,project:'other'})).read('P'),/不匹配/)
  await assert.rejects(createWorkbenchClient(async()=>new Response('<html>offline</html>',{status:503})).read('P'),/无效响应/)
})
test('installed Codex is not advertised as connected chat transport',()=>{
  assert.equal(runtimeLabel({id:'codex-cli',label:'Codex CLI',kind:'cli',available:false,installed:true,chat_supported:false}),'已安装，待适配')
  assert.equal(runtimeLabel({id:'dsh-workbench',label:'DSH',kind:'dsh',available:true,chat_supported:true}),'已连接')
})
