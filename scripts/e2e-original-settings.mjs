#!/usr/bin/env node
import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
const origin=process.env.COCANVAS_URL||'http://127.0.0.1:8192',cdp=process.env.CDP_URL||'http://127.0.0.1:9230'
const project='settings-'+crypto.randomUUID().slice(0,8)
const workspace=fileURLToPath(new URL('../.runtime/original-workspaces/'+project,import.meta.url))
const receipt={project,checks:[],writes:[],generation:0,agentSends:0,errors:[]}
const check=(name,value)=>{receipt.checks.push({name,pass:!!value});assert(value,name)}
const pause=ms=>new Promise(r=>setTimeout(r,ms))
const request=async(path,body,method='POST')=>{const r=await fetch(origin+path,body===undefined?{}:{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const v=await r.json();if(!r.ok)throw Error(path+':'+JSON.stringify(v));return v}
const connect=async(url)=>{const ws=new WebSocket(url),pending=new Map();let id=0;await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true})});const conn={on:()=>{},close:()=>ws.close(),send:(method,params={})=>new Promise((r,j)=>{const k=++id,t=setTimeout(()=>{pending.delete(k);j(Error(method+' timeout'))},20000);pending.set(k,{r,j,t});ws.send(JSON.stringify({id:k,method,params}))})};ws.addEventListener('message',e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.t);m.error?p.j(Error(m.error.message)):p.r(m.result)}else conn.on(m)});return conn}
let browser,page,target
const ev=async(expression)=>{const r=await page.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
const wait=async(expression,name)=>{for(let i=0;i<200;i++){if(await ev('Boolean('+expression+')'))return;await pause(100)}throw Error('UI timeout '+name+': '+await ev('document.body.innerText.slice(0,3000)'))}
const input=async(name,value)=>{await ev('(()=>{const i=document.querySelector('+JSON.stringify('[name="'+name+'"]')+');if(!i||i.disabled)throw Error("input unavailable");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(i,'+JSON.stringify(value)+');i.dispatchEvent(new Event("input",{bubbles:true}));})()');await pause(60)}
const click=async(expression)=>{await ev('(()=>{const e='+expression+';if(!e||e.disabled)throw Error("action unavailable");e.click()})()');await pause(100)}
const button=(scope,text)=>'[...document.querySelectorAll('+JSON.stringify(scope+' button')+')].find(e=>e.textContent.trim()==='+JSON.stringify(text)+')'
const enable=async(name,value)=>{const expression='document.querySelector('+JSON.stringify('.cc-agent-settings [name="'+name+'"]')+')';if(await ev(expression+'.checked')!==value)await click(expression)}
try{
 await request('/api/comfyart/settings',{'enable-mcp':false,'enable-bot':false,'bot-provider':'dsh-workbench','bot-dsh-bridge-descriptor':''},'PUT')
 browser=await connect((await (await fetch(cdp+'/json/version')).json()).webSocketDebuggerUrl)
 target=(await browser.send('Target.createTarget',{url:'about:blank',background:true})).targetId
 page=await connect((await (await fetch(cdp+'/json/list')).json()).find(t=>t.id===target).webSocketDebuggerUrl)
 page.on=m=>{if(m.method==='Runtime.exceptionThrown')receipt.errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);if(m.method==='Network.requestWillBeSent'){const r=m.params.request;if(r.method==='POST'&&new URL(r.url).pathname.endsWith('/prompt'))receipt.generation++;if(r.method==='POST'&&/\/bot\/chats(?:\/[^/]+\/send)?$/.test(new URL(r.url).pathname))receipt.agentSends++;if(r.method==='POST'&&r.url.includes('/workbench/workspace'))receipt.writes.push(JSON.parse(r.postData||'{}'))}}
 await page.send('Page.enable');await page.send('Runtime.enable');await page.send('Network.enable');await page.send('Network.setCacheDisabled',{cacheDisabled:true});await page.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1050,deviceScaleFactor:1,mobile:false});await page.send('Page.bringToFront')
 await page.send('Page.navigate',{url:origin+'/comfyart/?project='+project+'&new=1'})
 await wait('document.querySelector(".ca-chat__empty .ca-panel__primary")&&document.querySelector(".cc-connections__bar").innerText.includes("未启用")','saved disabled status')
 check('summary-and-original-sidebar-agree-disabled',await ev('!!document.querySelector(".ca-chat__empty .ca-panel__primary")&&document.querySelector(".cc-connections__bar").innerText.includes("未启用")'))
 await click('document.querySelector(".ca-chat__empty .ca-panel__primary")')
 await wait('document.querySelector(".cc-agent-settings [data-provider=dsh-workbench]")&&!document.querySelector(".cc-agent-settings .ca-panel__primary").disabled','original settings catalog')
 check('original-settings-detects-while-off',await ev('document.querySelector(".cc-agent-settings [name=enable-mcp]").checked===false&&document.querySelector(".cc-agent-settings [name=enable-bot]").checked===false&&!!document.querySelector(".cc-agent-settings [data-provider=dsh-workbench]")'))
 const nativeOptions=await ev('[...document.querySelectorAll(".cc-agent-settings select[name=bot-model-dsh-workbench] option")].map(o=>({value:o.value,label:o.textContent}))')
 check('native-models-in-original-settings',nativeOptions.length>1)
 await enable('enable-mcp',true);await enable('enable-bot',true)
 check('draft-checkboxes-do-not-activate',!(await request('/api/comfyart/settings'))['enable-bot'])
 await input('bot-dsh-bridge-descriptor',workspace+'/missing-descriptor.json')
 await click(button('.cc-agent-settings','检测草稿连接'))
 await wait('document.querySelector(".cc-agent-settings").innerText.includes("以下为草稿检测")','draft probe')
 check('draft-descriptor-is-used',await ev('document.querySelector(".cc-agent-settings [data-provider=dsh-workbench]").getAttribute("data-available")==="false"'))
 check('failed-draft-does-not-change-saved-descriptor',(await request('/api/comfyart/settings'))['bot-dsh-bridge-descriptor']==='')
 await input('bot-dsh-bridge-descriptor','')
 const model=nativeOptions.find(o=>o.value)?.value
 await ev('(()=>{const s=document.querySelector(".cc-agent-settings select[name=bot-model-dsh-workbench]");Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value").set.call(s,'+JSON.stringify(model)+');s.dispatchEvent(new Event("change",{bubbles:true}))})()')
 await click('document.querySelector(".cc-agent-settings .ca-panel__primary")')
 await wait('!document.querySelector(".cc-agent-settings")&&document.querySelector(".cc-connections__bar").innerText.includes("已就绪")','save activates original sidebar')
 const saved=await request('/api/comfyart/settings')
 check('original-save-applies-model-and-flags',saved['enable-mcp']&&saved['enable-bot']&&saved['bot-model-dsh-workbench']===model)
 check('original-sidebar-updates-without-reload',await ev('!document.querySelector(".ca-chat__empty .ca-panel__primary")'))
 await click('document.querySelector(".ca-head__settings")')
 await wait('document.querySelector(".ca-project-settings [name=workspace-path]")&&!document.querySelector(".ca-project-settings [name=workspace-path]").disabled','original project settings')
 check('single-original-project-dialog',await ev('document.querySelectorAll(".ca-project-settings").length===1'))
 await input('project-name','原项目配置验收');await input('workspace-name','Film Workspace');await input('workspace-path',workspace)
 await click('document.querySelector(".ca-project-settings button[type=submit]")')
 await wait('document.querySelector(".ca-project-settings__confirmation")','workspace confirmation')
 check('original-project-needs-explicit-directory-confirmation',!(await request('/api/comfyart/workbench/state?project='+project)).workspace.chosen)
 await click(button('.ca-project-settings','创建目录并保存'))
 await wait('!document.querySelector(".ca-project-settings")','saved original project')
 const state=await request('/api/comfyart/workbench/state?project='+project)
 check('workspace-and-title-save-through-original-entry',state.workspace.chosen&&state.workspace.name==='Film Workspace'&&await ev('document.querySelector(".ca-head__name").value==="原项目配置验收"'))
 check('no-parallel-workspace-form',await ev('!document.querySelector(".cc-connections__panel input[name=workspace-path]")'))
 check('directory-created-only-after-confirmation',receipt.writes.length===2&&receipt.writes[0].create===false&&receipt.writes[1].create===true)
 await page.send('Page.reload',{ignoreCache:true});await wait('document.querySelector(".cc-connections__bar")?.innerText.includes("已就绪")&&document.querySelector(".ca-head__name")?.value==="原项目配置验收"','configuration persistence after reload')
 check('saved-original-configuration-survives-reload',(await request('/api/comfyart/settings'))['bot-model-dsh-workbench']===model)
 await click('document.querySelector(".cc-connections__settings")');await click(button('.cc-connections__panel','打开 Agent 设置'))
 await wait('document.querySelector(".cc-agent-settings [name=enable-bot]")&&!document.querySelector(".cc-agent-settings .ca-panel__primary").disabled','reopen original agent settings')
 await enable('enable-bot',false);await click('document.querySelector(".cc-agent-settings .ca-panel__primary")')
 await wait('!document.querySelector(".cc-agent-settings")&&document.querySelector(".cc-connections__bar").innerText.includes("未启用")&&document.querySelector(".ca-chat__empty .ca-panel__primary")','saved disable consistency')
 check('disable-through-original-settings-updates-both-surfaces',!(await request('/api/comfyart/bot/status')).enabled)
 check('no-agent-or-generation-dispatch',receipt.generation===0&&receipt.agentSends===0);check('no-unhandled-browser-errors',receipt.errors.length===0)
 receipt.ok=true
}catch(e){receipt.ok=false;receipt.error=e.stack||String(e);process.exitCode=1;if(page)receipt.body=await ev('document.body.innerText.slice(0,4500)').catch(()=>null)}finally{if(browser&&target)await browser.send('Target.closeTarget',{targetId:target}).catch(()=>{});page?.close();browser?.close();await writeFile(new URL('../receipts/original-settings-ui.json',import.meta.url),JSON.stringify(receipt,null,2));console.log(JSON.stringify(receipt,null,2))}
