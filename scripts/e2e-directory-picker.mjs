import assert from 'node:assert/strict'
import path from 'node:path'
const origin=process.env.COCANVAS_URL||'http://127.0.0.1:8194',cdp=process.env.CDP_URL||'http://127.0.0.1:9232'
const project='picker-'+crypto.randomUUID().slice(0,8),fixture=path.resolve('.runtime/directory-picker-fixture'),scene=path.join(fixture,'场景 素材'),chosen=path.join(scene,'镜头 01')
const receipt={project,checks:[],workspaceWrites:[],browseRequests:0,agentRequests:0,gpuRequests:0,errors:[]}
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
const current=p=>'document.querySelector(".ca-directory-picker__current")?.textContent==='+JSON.stringify(p)+'&&document.querySelector(".ca-directory-picker__list")?.getAttribute("aria-busy")==="false"'
const enter=async p=>{await click('[...document.querySelectorAll("[data-directory-path]")].find(b=>b.dataset.directoryPath==='+JSON.stringify(p)+')');await wait(current(p),'enter '+p)}
const open=async()=>{await click(button('.ca-project-settings','选择目录'));await wait('document.querySelector(".ca-directory-picker .ca-panel__primary")&&!document.querySelector(".ca-directory-picker .ca-panel__primary").disabled','directory list')}
try{
 browser=await connect((await (await fetch(cdp+'/json/version')).json()).webSocketDebuggerUrl)
 target=(await browser.send('Target.createTarget',{url:'about:blank',background:true})).targetId
 page=await connect((await (await fetch(cdp+'/json/list')).json()).find(t=>t.id===target).webSocketDebuggerUrl)
 page.on=m=>{if(m.method==='Runtime.exceptionThrown')receipt.errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);if(m.method==='Network.requestWillBeSent'){const r=m.params.request,p=new URL(r.url).pathname;if(p.endsWith('/workbench/directories'))receipt.browseRequests++;if(r.method==='POST'&&p.endsWith('/workbench/workspace'))receipt.workspaceWrites.push(JSON.parse(r.postData||'{}'));if(r.method==='POST'&&p.includes('/bot/chats'))receipt.agentRequests++;if(r.method==='POST'&&p.endsWith('/prompt'))receipt.gpuRequests++}}
 await page.send('Page.enable');await page.send('Runtime.enable');await page.send('Network.enable');await page.send('Network.setCacheDisabled',{cacheDisabled:true});await page.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1050,deviceScaleFactor:1,mobile:false});await page.send('Page.bringToFront')
 await page.send('Page.navigate',{url:origin+'/comfyart/?project='+project+'&new=1'})
 await wait('document.querySelector(".ca-head__settings")','original project entry');await click('document.querySelector(".ca-head__settings")')
 await wait('document.querySelector(".ca-project-settings [name=workspace-path]")&&!document.querySelector(".ca-project-settings [name=workspace-path]").disabled','project settings ready')
 const originalTitle=await ev('document.querySelector(".ca-head__name").value')
 check('picker-button-next-to-original-path-input',await ev('!!document.querySelector(".ca-project-settings__path-row button")'))
 await open()
 check('blank-workspace-opens-real-host-directory',await ev('!!document.querySelector(".ca-directory-picker__current").textContent&&!document.querySelector(".ca-directory-picker__current").textContent.includes("Users")'))
 check('drive-roots-available',await ev('document.querySelectorAll(".ca-directory-picker select option").length>=1'))
 await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await page.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27})
 await wait('!document.querySelector(".ca-directory-picker")&&document.querySelector(".ca-project-settings")','Escape only closes picker')
 check('escape-preserves-original-project-dialog',await ev('!!document.querySelector(".ca-project-settings")'))
 await open();await input('.ca-directory-picker [aria-label="浏览目录路径"]',fixture)
 check('edited-address-cannot-select-stale-location',await ev('document.querySelector(".ca-directory-picker .ca-panel__primary").disabled'))
 await click(button('.ca-directory-picker','转到'));await wait(current(fixture),'fixture root')
 check('files-are-not-listed',await ev('![...document.querySelectorAll(".ca-directory-picker [data-directory-path]")].some(b=>b.textContent.includes("不是目录.txt"))'))
 await enter(scene);await click('document.querySelector(".ca-directory-picker [aria-label=返回上级目录]")');await wait(current(fixture),'parent')
 check('parent-navigation-keeps-absolute-host-path',await ev(current(fixture)))
 await enter(scene);await enter(chosen);await click(button('.ca-directory-picker','取消选择'))
 check('cancel-picker-keeps-existing-draft',await ev('document.querySelector(".ca-project-settings [name=workspace-path]").value===""'))
 check('browse-and-cancel-do-not-write-workspace',receipt.workspaceWrites.length===0&&!(await api('workbench/state?project='+project)).workspace.chosen)
 await open();await input('.ca-directory-picker [aria-label="浏览目录路径"]',fixture);await click(button('.ca-directory-picker','转到'));await wait(current(fixture),'second root');await enter(scene);await enter(chosen)
 await click(button('.ca-directory-picker','使用此目录'));await wait('!document.querySelector(".ca-directory-picker")','choice fills draft')
 check('choice-fills-absolute-path',await ev('document.querySelector(".ca-project-settings [name=workspace-path]").value==='+JSON.stringify(chosen)))
 check('empty-workspace-name-suggests-folder-name',await ev('document.querySelector(".ca-project-settings [name=workspace-name]").value==="镜头 01"'))
 check('choice-is-not-an-implicit-save',receipt.workspaceWrites.length===0&&await ev('document.querySelector(".ca-head__name").value==='+JSON.stringify(originalTitle)))
 await input('.ca-project-settings [name=project-name]','目录选择验收');await click('document.querySelector(".ca-project-settings button[type=submit]")')
 await wait('!document.querySelector(".ca-project-settings")','explicit project save')
 const state=await api('workbench/state?project='+project)
 check('explicit-save-binds-chosen-directory',state.workspace.chosen&&path.resolve(state.workspace.path)===chosen&&state.workspace.name==='镜头 01')
 check('existing-directory-never-created-by-picker',receipt.workspaceWrites.length===1&&receipt.workspaceWrites[0].create===false)
 await page.send('Page.reload',{ignoreCache:true});await wait('document.querySelector(".ca-head__name")?.value==="目录选择验收"','reload persistence')
 await click('document.querySelector(".ca-head__settings")');await wait('document.querySelector(".ca-project-settings [name=workspace-path]")?.value==='+JSON.stringify(chosen),'persisted directory')
 check('selected-directory-survives-reload',await ev('document.querySelector(".ca-project-settings [name=workspace-path]").value==='+JSON.stringify(chosen)))
 check('zero-agent-and-generation-requests',receipt.agentRequests===0&&receipt.gpuRequests===0);check('no-unhandled-browser-errors',receipt.errors.length===0)
 receipt.ok=true
}catch(e){receipt.ok=false;receipt.error=e.stack||String(e);process.exitCode=1;if(page)receipt.body=await ev('document.body.innerText.slice(0,4000)').catch(()=>null)}finally{if(browser&&target)await browser.send('Target.closeTarget',{targetId:target}).catch(()=>{});page?.close();browser?.close();console.log(JSON.stringify(receipt,null,2))}
