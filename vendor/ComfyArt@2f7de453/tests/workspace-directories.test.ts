import assert from 'node:assert/strict'
import test from 'node:test'
import { createDirectoryBrowser } from '../src/workspaceDirectories.ts'

const page = {path:'E:/场景 文件',parent:'E:/',roots:[{name:'E:',path:'E:/'}],directories:[{name:'镜头 01',path:'E:/场景 文件/镜头 01'}],has_more:false,next_offset:null}
test('directory browsing uses the authenticated read-only transport and encodes absolute Unicode paths',async()=>{
  const calls: Array<{path:string;init?:RequestInit}>=[]
  const controller=new AbortController()
  const read=createDirectoryBrowser(async(path,init)=>{calls.push({path,init});return Response.json(page)})
  assert.deepEqual(await read('P','E:/场景 文件',0,controller.signal),page)
  const url=new URL(calls[0].path,'http://localhost')
  assert.equal(url.pathname,'/comfyart/workbench/directories')
  assert.equal(url.searchParams.get('project'),'P')
  assert.equal(url.searchParams.get('path'),'E:/场景 文件')
  assert.equal(url.searchParams.get('offset'),'0')
  assert.equal(calls[0].init?.method,'GET')
  assert.equal(calls[0].init?.cache,'no-store')
  assert.equal(calls[0].init?.body,undefined)
  assert.equal(calls[0].init?.signal,controller.signal)
})
test('invalid project or paging arguments do not dispatch a directory read',async()=>{
  let reads=0
  const read=createDirectoryBrowser(async()=>{reads++;return Response.json(page)})
  await assert.rejects(read('',''),/项目/)
  await assert.rejects(read('P','E:/',-1),/分页/)
  await assert.rejects(read('P','E:/',0.5),/分页/)
  assert.equal(reads,0)
})
test('directory permission and offline responses are visible; malformed rows never become choices',async()=>{
  await assert.rejects(createDirectoryBrowser(async()=>Response.json({error:'directory access denied'},{status:403}))('P','E:/'),/directory access denied/)
  await assert.rejects(createDirectoryBrowser(async()=>new Response('<html>offline</html>',{status:503}))('P','E:/'),/无效响应/)
  await assert.rejects(createDirectoryBrowser(async()=>Response.json({...page,directories:[{name:'bad',path:42}]}))('P','E:/'),/目录/)
  await assert.rejects(createDirectoryBrowser(async()=>Response.json({...page,next_offset:-2,has_more:true}))('P','E:/'),/目录/)
})
