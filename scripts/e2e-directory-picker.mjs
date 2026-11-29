import assert from 'node:assert/strict'
import path from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
const exec=promisify(execFile)
const origin=process.env.COCANVAS_URL||'http://127.0.0.1:8196',cdp=process.env.CDP_URL||'http://127.0.0.1:9234'
const owner=Number(process.env.NATIVE_PICKER_OWNER_PID),python=process.env.PICKER_TEST_PYTHON||'C:/ComfyUI-aki-v3/python/python.exe'
assert(Number.isSafeInteger(owner)&&owner>0,'NATIVE_PICKER_OWNER_PID must be the isolated acceptance host')
const project='native-picker-'+crypto.randomUUID().slice(0,8),chosen=path.resolve('.runtime/directory-picker-fixture/场景 素材/镜头 01')
const receipt={project,checks:[],nativeWindows:[],workspaceWrites:[],customBrowseRequests:0,agentRequests:0,gpuRequests:0,errors:[]}
const check=(name,value)=>{receipt.checks.push({name,pass:!!value});assert(value,name)}
const pause=ms=>new Promise(r=>setTimeout(r,ms))
const api=async route=>{const r=await fetch(origin+'/api/comfyart/'+route);if(!r.ok)throw Error(route+': '+r.status);return r.json()}
const connect=async url=>{const ws=new WebSocket(url),pending=new Map();let id=0;await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true})});const c={on:()=>{},close:()=>ws.close(),send:(method,params={})=>new Promise((r,j)=>{const k=++id,t=setTimeout(()=>{pending.delete(k);j(Error(method+' timed out'))},15000);pending.set(k,{r,j,t});ws.send(JSON.stringify({id:k,method,params}))})};ws.addEventListener('message',e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.t);m.error?p.j(Error(m.error.message)):p.r(m.result)}else c.on(m)});return c}
let browser,page,target
const ev=async expression=>{const r=await page.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
const wait=async(expression,label)=>{for(let i=0;i<200;i++){if(await ev('Boolean('+expression+')'))return;await pause(100)}throw Error(label+' timeout: '+await ev('document.body.innerText.slice(0,2600)'))}
const click=async expression=>{await ev('(()=>{const e='+expression+';if(!e||e.disabled)throw Error("button unavailable");e.click()})()');await pause(70)}
const button=(scope,label)=>'[...document.querySelectorAll('+JSON.stringify(scope+' button')+')].find(b=>b.textContent.trim()==='+JSON.stringify(label)+')'
const input=async(selector,value)=>{await ev('(()=>{const e=document.querySelector('+JSON.stringify(selector)+');if(!e||e.disabled)throw Error("input unavailable");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,'+JSON.stringify(value)+');e.dispatchEvent(new Event("input",{bubbles:true}))})()');await pause(60)}

const driver=async action=>{const args=['-X','utf8','scripts/windows-native-picker-driver.py','--owner-pid',String(owner),'--action',action,'--timeout','18'];const r=await exec(python,args,{timeout:22000,windowsHide:true});return JSON.parse(r.stdout)}
const picker=()=>button('.ca-project-settings','选择目录')
try{
 browser=await connect((await (await fetch(cdp+'/json/version')).json()).webSocketDebuggerUrl)
 target=(await browser.send('Target.createTarget',{url:'about:blank',background:true})).targetId
 page=await connect((await (await fetch(cdp+'/json/list')).json()).find(t=>t.id===target).webSocketDebuggerUrl)
 page.on=m=>{if(m.method==='Runtime.exceptionThrown')receipt.errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);if(m.method==='Network.requestWillBeSent'){const r=m.params.request,p=new URL(r.url).pathname;if(p.endsWith('/workbench/directories'))receipt.customBrowseRequests++;if(r.method==='POST'&&p.endsWith('/workbench/workspace'))receipt.workspaceWrites.push(JSON.parse(r.postData||'{}'));if(r.method==='POST'&&p.includes('/bot/chats'))receipt.agentRequests++;if(r.method==='POST'&&p.endsWith('/prompt'))receipt.gpuRequests++}}
 await page.send('Page.enable');await page.send('Runtime.enable');await page.send('Network.enable');await page.send('Network.setCacheDisabled',{cacheDisabled:true});await page.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1050,deviceScaleFactor:1,mobile:false});await page.send('Page.bringToFront')
 await page.send('Page.navigate',{url:origin+'/comfyart/?project='+project+'&new=1'})
 await wait('document.querySelector(".ca-head__settings")','original project entry');await click('document.querySelector(".ca-head__settings")')
 await wait('document.querySelector(".ca-project-settings [name=workspace-path]")&&!document.querySelector(".ca-project-settings [name=workspace-path]").disabled','project settings ready')
 await click(picker());const initial=await driver('cancel');receipt.nativeWindows.push(initial)
 await wait('document.querySelector(".ca-project-settings__path-row button")?.textContent==="选择目录"','initial native cancel')
 check('blank-initial-path-opens-native-system-dialog',initial.windowClass==='#32770'&&initial.shellControls.some(c=>/DirectUI|DUIView/.test(c)))
 check('initial-native-cancel-does-not-invent-a-workspace',await ev('document.querySelector(".ca-project-settings [name=workspace-path]").value===""')&&receipt.workspaceWrites.length===0)
 await input('.ca-project-settings [name=workspace-path]',chosen);await input('.ca-project-settings [name=workspace-name]','保持我的名称')
 check('no-custom-folder-browser',await ev('!document.querySelector(".ca-directory-picker")'))
 await click(picker());await wait('document.querySelector(".ca-project-settings").innerText.includes("选择中…")','native request pending')
 const cancelled=await driver('cancel');receipt.nativeWindows.push(cancelled)
 check('actual-modern-windows-shell-dialog',cancelled.windowClass==='#32770'&&cancelled.title==='选择工作区目录'&&cancelled.shellControls.some(c=>/DirectUI|DUIView/.test(c)))
 await wait('document.querySelector(".ca-project-settings__path-row button")?.textContent==="选择目录"','native cancel result')
 check('native-cancel-keeps-current-draft',await ev('document.querySelector(".ca-project-settings [name=workspace-path]").value==='+JSON.stringify(chosen)+'&&document.querySelector(".ca-project-settings [name=workspace-name]").value==="保持我的名称"'))
 check('cancel-is-not-a-workspace-save',receipt.workspaceWrites.length===0)
 await click(picker());const selected=await driver('choose');receipt.nativeWindows.push(selected)
 await wait('document.querySelector(".ca-project-settings__path-row button")?.textContent==="选择目录"','native selection result')
 const selectedPath=await ev('document.querySelector(".ca-project-settings [name=workspace-path]").value')
 check('native-selection-returns-full-unicode-path',path.resolve(selectedPath)===chosen)
 check('native-selection-preserves-workspace-name',await ev('document.querySelector(".ca-project-settings [name=workspace-name]").value==="保持我的名称"'))
 check('native-selection-only-changes-draft',receipt.workspaceWrites.length===0&&!(await api('workbench/state?project='+project)).workspace.chosen)
 check('no-self-built-directory-enumeration',receipt.customBrowseRequests===0&&await ev('!document.querySelector(".ca-directory-picker")'))
 await input('.ca-project-settings [name=project-name]','Windows原生目录验收');await click('document.querySelector(".ca-project-settings button[type=submit]")')
 await wait('!document.querySelector(".ca-project-settings")','explicit save')
 const state=await api('workbench/state?project='+project)
 check('original-explicit-save-binds-native-path',state.workspace.chosen&&path.resolve(state.workspace.path)===chosen&&state.workspace.name==='保持我的名称')
 check('existing-directory-does-not-trigger-creation',receipt.workspaceWrites.length===1&&receipt.workspaceWrites[0].create===false)
 await page.send('Page.reload',{ignoreCache:true});await wait('document.querySelector(".ca-head__name")?.value==="Windows原生目录验收"','reload persistence');await click('document.querySelector(".ca-head__settings")')
 await wait('document.querySelector(".ca-project-settings [name=workspace-path]")&&!document.querySelector(".ca-project-settings [name=workspace-path]").disabled','reopened project')
 check('native-chosen-workspace-survives-reload',path.resolve(await ev('document.querySelector(".ca-project-settings [name=workspace-path]").value'))===chosen)
 await click(picker());const pending=await driver('inspect');receipt.nativeWindows.push(pending)
 await click(button('.ca-project-settings','取消'));await wait('!document.querySelector(".ca-project-settings")','modal closed')
 const released=await driver('wait-closed');check('closing-form-releases-owned-native-window',released.closed===true)
 check('zero-model-and-generation-dispatch',receipt.agentRequests===0&&receipt.gpuRequests===0)
 check('no-unhandled-browser-errors',receipt.errors.length===0)
 receipt.ok=true
}catch(e){receipt.ok=false;receipt.error=e.stack||String(e);process.exitCode=1;if(page)receipt.body=await ev('document.body.innerText.slice(0,3500)').catch(()=>null);try{await driver('cancel')}catch{}}
finally{if(browser&&target)await browser.send('Target.closeTarget',{targetId:target}).catch(()=>{});page?.close();browser?.close();console.log(JSON.stringify(receipt,null,2))}
