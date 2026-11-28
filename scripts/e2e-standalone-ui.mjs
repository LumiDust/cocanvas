#!/usr/bin/env node
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {writeFile} from 'node:fs/promises'
const origin=process.env.COCANVAS_URL||'http://127.0.0.1:8190'
const cdp=process.env.CDP_URL||'http://127.0.0.1:9226'
const project='release-'+crypto.randomUUID().slice(0,8)
const workspace=process.env.TEST_WORKSPACE_ROOT||fileURLToPath(new URL('../.runtime/ui-workspaces',import.meta.url))
const receipt={project,assertions:[],errors:[],promptRequests:0,workspacePosts:[]}
const check=(id,value)=>{receipt.assertions.push({id,pass:!!value});assert(value,id)}
const request=async(path,init={})=>{const r=await fetch(origin+path,init);const body=await r.json();if(!r.ok)throw new Error(path+': '+JSON.stringify(body));return body}
const json=(body,method='POST')=>({method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
const connect=async(url)=>{const ws=new WebSocket(url),p=new Map();let id=0;await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true})});ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&p.has(m.id)){const q=p.get(m.id);p.delete(m.id);clearTimeout(q.t);m.error?q.j(Error(m.error.message)):q.r(m.result)}else if(!m.id)conn.on(m)});const conn={on:()=>{},close:()=>ws.close(),send:(method,params={})=>new Promise((r,j)=>{const k=++id,t=setTimeout(()=>{p.delete(k);j(Error('CDP '+method))},20000);p.set(k,{r,j,t});ws.send(JSON.stringify({id:k,method,params}))})};return conn}
let browser,page,target
const pause=ms=>new Promise(r=>setTimeout(r,ms))
const ev=async(expression)=>{const r=await page.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
const wait=async(expression,label)=>{for(let n=0;n<160;n++){const v=await ev("Boolean("+expression+")");if(v)return v;await pause(100)}throw Error('UI timeout '+label+': '+await ev('document.body.innerText.slice(0,1600)'))}
const set=async(name,value)=>{await ev('(()=>{const i=document.querySelector('+JSON.stringify('[name="'+name+'"]')+');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(i,'+JSON.stringify(value)+');i.dispatchEvent(new Event("input",{bubbles:true}));})()');await pause(100)}
const click=async(text)=>{await ev('(()=>{const e=[...document.querySelectorAll("button")].find(e=>e.textContent.trim()==='+JSON.stringify(text)+');if(!e||e.disabled)throw Error("button unavailable");e.click()})()');await pause(150)}
const canvasReady=async()=>{let error;for(let n=0;n<100;n++){try{return await tool('get_canvas')}catch(e){error=e;if(!String(e).includes('not open in any browser'))throw e;await pause(150)}}throw error}
const tool=async(name,args={})=>{const r=await request('/comfyart/mcp?project='+project,json({jsonrpc:'2.0',id:crypto.randomUUID(),method:'tools/call',params:{name,arguments:args}}));if(r.error||r.result?.isError)throw Error(JSON.stringify(r));return JSON.parse(r.result.content[0].text)}
try{
 const health=await request('/health');check('standalone-independent-store',health.mode==='standalone'&&health.local_storage&&!health.agents_auto_start)
 await request('/api/comfyart/settings',json({'enable-mcp':true,'enable-bot':true},'PUT'))
 browser=await connect((await (await fetch(cdp+'/json/version')).json()).webSocketDebuggerUrl)
 target=(await browser.send('Target.createTarget',{url:'about:blank',background:true})).targetId
 page=await connect((await (await fetch(cdp+'/json/list')).json()).find(t=>t.id===target).webSocketDebuggerUrl)
 page.on=m=>{if(m.method==='Runtime.exceptionThrown')receipt.errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);if(m.method==='Network.requestWillBeSent'){const r=m.params.request;if(r.method==='POST'&&/\/prompt$/.test(new URL(r.url).pathname))receipt.promptRequests++;if(r.method==='POST'&&r.url.includes('/workbench/workspace'))receipt.workspacePosts.push(JSON.parse(r.postData||'{}'))}}
 await page.send('Page.enable');await page.send('Runtime.enable');await page.send('Network.enable');await page.send('Network.setCacheDisabled',{cacheDisabled:true})
 await page.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});await page.send('Page.bringToFront')
 await page.send('Page.navigate',{url:origin+'/comfyart/'})
 await wait('document.querySelector(".ca-home")&&document.querySelector(".cc-connections")','home startup facts')
 check('home-checks-connections-without-project',await ev('document.querySelector(".cc-connections").textContent.includes("打开项目后设置")'))
 await page.send('Page.navigate',{url:origin+'/comfyart/?project='+project+'&new=1'})
 await wait('document.querySelector(".tl-container")&&document.querySelector(".cc-connections")','offline canvas')
 const facts=await request('/api/comfyart/workbench/state?project='+project)
 check('generation-backend-offline',!facts.backend.reachable)
 await ev('document.querySelector(".ca-head__settings").click()');await wait('document.querySelector(".ca-project-settings [name=workspace-path]")&&!document.querySelector(".ca-project-settings [name=workspace-path]").disabled','original project workspace dialog')
 await set('workspace-name','离线短片');await set('workspace-path',workspace+'/'+project)
 await click('保存更改');await wait('document.querySelector(".ca-project-settings__confirmation")','creation confirmation')
 check('not-bound-before-confirmation',!(await request('/api/comfyart/workbench/state?project='+project)).workspace.chosen)
 await set('workspace-name','离线短片新名称')
 check('editing-invalidates-confirmation',!await ev('!!document.querySelector(".ca-project-settings__confirmation")'))
 await click('保存更改');await wait('document.querySelector(".ca-project-settings__confirmation")','new confirmation')
 await click('创建目录并保存');await wait('!document.querySelector(".ca-project-settings")&&document.querySelector(".cc-connections__workspace").textContent.includes("离线短片新名称")','workspace stored')
 const chosen=(await request('/api/comfyart/workbench/state?project='+project)).workspace
 check('confirmed-directory-stored',chosen.chosen&&chosen.exists&&chosen.name==='离线短片新名称')
 check('explicit-create-sequence',receipt.workspacePosts.length===3&&receipt.workspacePosts[0].create===false&&receipt.workspacePosts[1].create===false&&receipt.workspacePosts[2].create===true)
 if(process.env.SCREENSHOTS!=='0') await page.send('Page.bringToFront'); if(process.env.SCREENSHOTS!=='0') await writeFile(new URL('../receipts/standalone-workspace.png',import.meta.url),Buffer.from((await page.send('Page.captureScreenshot',{format:'png',fromSurface:true})).data,'base64'))
 const added=await tool('add_text',{text:'离线共绘可以编辑与保存',x:100,y:100,width:500,font_size:28})
 check('local-mcp-edits-without-comfy',!!added.id)
 const canvas=await tool('get_canvas');check('local-canvas-readback',canvas.shapes.some(s=>s.id===added.id))
 for(let n=0;n<100;n++){const r=await fetch(origin+'/api/comfyart/projects/'+project);if(r.ok&&(await r.text()).includes(added.id))break;if(n===99)throw Error('project autosave missing');await pause(100)}
 await page.send('Page.reload',{ignoreCache:true});await wait('document.querySelector(".tl-container")','reloaded canvas')
 const restored=await canvasReady();check('canvas-survives-reload',restored.shapes.some(s=>s.id===added.id))
 check('workspace-survives-reload',(await request('/api/comfyart/workbench/state?project='+project)).workspace.name===chosen.name)
 if(process.env.SCREENSHOTS!=='0') await page.send('Page.bringToFront'); if(process.env.SCREENSHOTS!=='0') await writeFile(new URL('../receipts/standalone-offline.png',import.meta.url),Buffer.from((await page.send('Page.captureScreenshot',{format:'png',fromSurface:true})).data,'base64'))
 check('zero-generation-requests',receipt.promptRequests===0);check('no-unhandled-browser-errors',receipt.errors.length===0)
 receipt.ok=true
}catch(e){receipt.ok=false;receipt.error=e.stack||String(e);process.exitCode=1;if(page)receipt.body=await ev('document.body.innerText.slice(0,2600)').catch(()=>null)}finally{
 if(browser&&target)await browser.send('Target.closeTarget',{targetId:target}).catch(()=>{});page?.close();browser?.close();await writeFile(new URL('../receipts/standalone-ui.json',import.meta.url),JSON.stringify(receipt,null,2));console.log(JSON.stringify(receipt,null,2))
}
