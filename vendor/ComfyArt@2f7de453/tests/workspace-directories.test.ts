import assert from 'node:assert/strict'
import test from 'node:test'
import { createDirectoryBrowser, createNativeDirectoryPicker } from '../src/workspaceDirectories.ts'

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

test('native chooser posts only the current project and initial path, preserving identity and cancellation',async()=>{
  const calls: Array<{path:string;init?:RequestInit}>=[],controller=new AbortController()
  const choose=createNativeDirectoryPicker(async(path,init)=>{calls.push({path,init});return Response.json({selected:true,path:'E:/素材/镜头 01'})})
  assert.deepEqual(await choose('P','E:/素材',controller.signal),{selected:true,path:'E:/素材/镜头 01'})
  assert.equal(calls[0].path,'/comfyart/workbench/choose-directory')
  assert.equal(calls[0].init?.method,'POST')
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)),{project:'P',path:'E:/素材'})
  assert.equal(calls[0].init?.signal,controller.signal)
  assert.equal(calls[0].init?.cache,'no-store')
})

test('native chooser cancellation is a normal result without a fabricated directory',async()=>{
  const choose=createNativeDirectoryPicker(async()=>Response.json({selected:false,path:null}))
  assert.deepEqual(await choose('P',''),{selected:false,path:null})
})

test('native chooser never treats malformed success as a chosen folder and preserves clear errors',async()=>{
  await assert.rejects(createNativeDirectoryPicker(async()=>Response.json({selected:true,path:null}))('P'),/原生/)
  await assert.rejects(createNativeDirectoryPicker(async()=>Response.json({selected:false,path:'E:/fake'}))('P'),/原生/)
  await assert.rejects(createNativeDirectoryPicker(async()=>Response.json({error:'系统窗口已打开'},{status:409}))('P'),/系统窗口已打开/)
  await assert.rejects(createNativeDirectoryPicker(async()=>new Response('offline',{status:503}))('P'),/无效响应/)
})
