import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
const origin=process.env.COCANVAS_URL||'http://127.0.0.1:8200',cdp=process.env.CDP_URL||'http://127.0.0.1:9236'
const project='layout-'+crypto.randomUUID().slice(0,8),chatId='layout-chat-only',sessionId='comfyart-ui-fixture-012345678901234567890123456789'
const raw='原生消息待同步：history_unavailable: The Host exposes no passive native Session query interface.'
const model='ui-preview-model',label='DeepSeek V4.1 Flash / 超长模型名称与可用路由组的显示预览'
const settings={'enable-mcp':true,'enable-bot':true,'bot-provider':'dsh-workbench','bot-model-dsh-workbench':model,'generation-backend':'local','generation-target':'auto'}
let busy=true,archived=false
const chat=()=>({id:chatId,user:'default',project,title:'设计预览会话',provider:'dsh-workbench',run_mode:'ask',pinned:false,archived,busy,created_at:Date.now(),updated_at:Date.now()})
const provider={id:'dsh-workbench',label:'DSH完整项目助手（工作区、原生技能和工具）',available:true,version:'bridge-v2',detail:'UI preview only',logged_in:null,stateful:true,attachments:false,reference_context:true,branch:false,installed:true,chat_supported:true,models:[model],model_options:[{value:model,label,group:'原生模型'}]}
const config=()=>({user:'default',enabled:true,mcp_enabled:true,agent_enabled:true,connection_ready:true,agent_ready:true,selected_provider:'dsh-workbench',default_agent:'dsh-workbench',providers:[provider],settings,diagnostics:[]})
const messages=[{id:'ui-user',chat_id:chatId,parent_id:null,role:'user',blocks:[{type:'text',text:'请先梳理工作流，确认后再执行。'}],status:'completed',usage:null,created_at:Date.now()},{id:'ui-assistant',chat_id:chatId,parent_id:'ui-user',role:'assistant',blocks:[{type:'text',text:'我会先检查当前画布。你也可以继续补充要求。'}],status:'completed',usage:null,created_at:Date.now()}]
const receipt={project,checks:[],layouts:[],screenshots:[],modelDispatches:0,gpuDispatches:0,nativeRegistryWrites:0,errors:[]}
const check=(name,value)=>{receipt.checks.push({name,pass:!!value});assert(value,name)}
const pause=ms=>new Promise(r=>setTimeout(r,ms))
const connect=async url=>{const ws=new WebSocket(url),pending=new Map();let id=0;await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true})});const c={on:()=>{},close:()=>ws.close(),send:(method,params={})=>new Promise((r,j)=>{const k=++id,t=setTimeout(()=>{pending.delete(k);j(Error(method+' timeout'))},18000);pending.set(k,{r,j,t});ws.send(JSON.stringify({id:k,method,params}))})};ws.addEventListener('message',e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.t);m.error?p.j(Error(m.error.message)):p.r(m.result)}else c.on(m)});return c}
let browser,page,target
const ev=async expression=>{const r=await page.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
const wait=async(expression,name)=>{for(let i=0;i<220;i++){if(await ev('Boolean('+expression+')'))return;await pause(80)}throw Error(name+' timeout: '+await ev('document.body.innerText.slice(0,3200)'))}
const click=async selector=>{await ev('(()=>{const e=document.querySelector('+JSON.stringify(selector)+');if(!e||e.disabled)throw Error("action unavailable");e.click()})()');await pause(100)}
const screenshot=async name=>{const box=await ev('(()=>{const r=document.querySelector(".ca-agent").getBoundingClientRect();return {x:Math.max(0,r.x),y:Math.max(0,r.y),width:r.width,height:Math.min(r.height,innerHeight-r.y),scale:1}})()');const r=await page.send('Page.captureScreenshot',{format:'png',clip:box,captureBeyondViewport:false,fromSurface:true});const out=new URL('../.runtime/'+name,import.meta.url);await writeFile(out,Buffer.from(r.data,'base64'));receipt.screenshots.push(out.pathname)}
async function openFixture(){
 await page.send('Page.navigate',{url:origin+'/comfyart/?project='+project+'&new=1'})
 await wait('document.querySelector(".ca-composer")&&document.querySelector(".ca-split__chev")','composer bootstrap')
 await click('.ca-agent .ca-split__chev');await wait('document.querySelector(".ca-history__item")','history fixture')
 await click('.ca-history__item');await wait('document.querySelector(".ca-native-session")&&document.querySelector(".ca-agentpick-trigger")','native session fixture')
}
try{
 browser=await connect((await (await fetch(cdp+'/json/version')).json()).webSocketDebuggerUrl)
 target=(await browser.send('Target.createTarget',{url:'about:blank',background:true})).targetId
 page=await connect((await (await fetch(cdp+'/json/list')).json()).find(t=>t.id===target).webSocketDebuggerUrl)
 page.on=async m=>{
  if(m.method==='Runtime.exceptionThrown')receipt.errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text)
  if(m.method==='Fetch.requestPaused'){
   const r=m.params.request,url=new URL(r.url),p=url.pathname;let value,handled=true
   try{
    if(p==='/api/settings/Comfy.Locale')value='zh'
    else if(p==='/api/comfyart/settings')value=settings
    else if(p==='/api/comfyart/bot/status'||p==='/api/comfyart/bot/agents')value=config()
    else if(p==='/api/comfyart/workbench/state')value={...config(),project,agents:[provider],workspace:{name:'设计预览',path:'E:/DesignPreview',exists:true,chosen:true},backend:{url:'http://127.0.0.1:65534',reachable:false,version:''}}
    else if(p==='/api/comfyart/bot/chats'&&r.method==='GET')value={chats:[chat()]}
    else if(p==='/api/comfyart/bot/chats/'+chatId)value={chat:chat(),messages,native_sync:{source:'comfyart-local',error:raw,limited:true}}
    else if(p==='/api/comfyart/bot/chats/'+chatId+'/session')value={session_id:sessionId,archived,busy}
    else if(p==='/api/comfyart/bot/chats/'+chatId+'/archive'){archived=JSON.parse(r.postData).archived;value={archived,chat:chat()}}
    else if(p==='/api/object_info')value={}
    else if(p.startsWith('/api/models/'))value=[]
    else if(p.includes('model_paths'))value={}
    else handled=false
    if(r.method==='POST'&&(p==='/api/comfyart/bot/chats'||p.endsWith('/send'))){receipt.modelDispatches++;value={error:'No model dispatch in UI preview'};handled=true}
    if(r.method==='POST'&&(p.endsWith('/prompt')||p.endsWith('/workbench/workspace'))){receipt.gpuDispatches+=p.endsWith('/prompt')?1:0;receipt.nativeRegistryWrites+=p.endsWith('/workbench/workspace')?1:0;value={error:'No generation or native registration in UI preview'};handled=true}
    if(handled)await page.send('Fetch.fulfillRequest',{requestId:m.params.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'application/json'},{name:'Cache-Control',value:'no-store'}],body:Buffer.from(JSON.stringify(value)).toString('base64')})
    else await page.send('Fetch.continueRequest',{requestId:m.params.requestId})
   }catch(e){receipt.errors.push(String(e.message))}
  }
 }
 await page.send('Page.enable');await page.send('Runtime.enable');await page.send('Network.enable');await page.send('Network.setCacheDisabled',{cacheDisabled:true});await page.send('Fetch.enable',{patterns:[{urlPattern:origin+'/api/*',requestStage:'Request'}]});await page.send('Emulation.setDeviceMetricsOverride',{width:1360,height:1000,deviceScaleFactor:1,mobile:false})
 await page.send('Page.addScriptToEvaluateOnNewDocument',{source:'localStorage.setItem("comfyart.lang","zh")'})
 await page.send('Page.bringToFront')
 await openFixture()
 await ev('document.documentElement.dataset.theme="light"')
 check('friendly-native-status-not-raw-error',await ev('document.querySelector(".ca-native-session").innerText.includes("历史记录待同步")&&!document.querySelector(".ca-native-session").innerText.includes("history_unavailable")'))
 check('busy-native-actions-are-disabled',await ev('[...document.querySelectorAll(".ca-native-session__actions button:not(.ca-native-session__details-toggle)")].every(b=>b.disabled)'))
 check('compact-provider-identity',await ev('document.querySelector(".ca-agentpick-trigger__agent").textContent==="DSH"'))
 check('provider-model-keeps-full-tooltip',await ev('document.querySelector(".ca-agentpick-trigger").title.includes("DSH完整项目助手")&&document.querySelector(".ca-agentpick-trigger").title.includes("DeepSeek")'))
 if(process.env.CHAT_DESIGN_SCREENSHOT==='1'){await pause(400);await screenshot('chat-design-light.png')}
 for(const width of [320,400,760]){
  await ev('(()=>{const e=document.querySelector(".ca-agent");e.style.width='+JSON.stringify(width+'px')+';e.style.minWidth="0";e.style.maxWidth='+JSON.stringify(width+'px')+'})()');await pause(150)
  const metrics=await ev('(()=>{const keys=[".ca-native-session",".ca-composer",".ca-composer__setup",".ca-composer__foot"];const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bottom:r.bottom,scroll:e.scrollWidth,client:e.clientWidth}};const rows=Object.fromEntries(keys.map(k=>[k,rect(document.querySelector(k))]));const buttons=[...document.querySelectorAll(".ca-composer__setup button,.ca-composer__foot button")].filter(e=>{const r=e.getBoundingClientRect();return r.width&&r.height}).map(rect);let overlap=false;for(let i=0;i<buttons.length;i++)for(let j=i+1;j<buttons.length;j++){const a=buttons[i],b=buttons[j];if(Math.min(a.right,b.right)-Math.max(a.x,b.x)>1&&Math.min(a.bottom,b.bottom)-Math.max(a.y,b.y)>1)overlap=true}return {rows,overlap}})()')
  receipt.layouts.push({width,...metrics});check('no-overlap-at-'+width,!metrics.overlap);check('no-target-horizontal-overflow-at-'+width,Object.values(metrics.rows).every(r=>r.scroll<=r.client+1));check('settings-and-actions-separate-at-'+width,metrics.rows['.ca-composer__setup'].bottom<=metrics.rows['.ca-composer__foot'].y+1)
  // Geometry is asserted for each width without coupling correctness to capture timing.
 }
 await click('.ca-native-session__details-toggle')
 check('technical-details-are-explicitly-expandable',await ev('document.querySelector(".ca-native-session").innerText.includes("history_unavailable")'))
 check('long-technical-reason-wraps',await ev('(()=>{const e=document.querySelector(".ca-native-session__technical");return e.scrollWidth<=e.clientWidth+1})()'))
 await click('.ca-native-session__details-toggle')
 check('details-collapse-restores-quiet-status',await ev('!document.querySelector(".ca-native-session").innerText.includes("history_unavailable")'))
 await click('.ca-agentpick-trigger');await wait('document.querySelector(".ca-agentpick__models")','provider menu')
 check('original-provider-model-menu-retained',await ev('document.querySelector(".ca-agentpick").innerText.includes("DeepSeek")'))
 await click('.ca-agentpick-trigger')
 const mode=await ev('document.querySelector(".ca-composer__mode").textContent');check('localized-chat-mode',mode.includes('对话'))
 await ev('document.querySelector(".ca-agent").style.width="320px";document.querySelector(".ca-agent").style.maxWidth="320px"')
 for(const modeLabel of ['图像','视频','对话']){
  await click('.ca-composer__mode')
  await ev('[...document.querySelectorAll(".ca-menu__item")].find(e=>e.textContent.trim()==='+JSON.stringify(modeLabel)+').click()')
  await pause(120)
  const fit=await ev('(()=>{const e=document.querySelector(".ca-composer__setup");return e.scrollWidth<=e.clientWidth+1})()')
  check('mode-settings-fit-narrow-sidebar-'+modeLabel,fit)
 }
 await ev('document.querySelector(".ca-composer__mode").focus()')
 await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});await page.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9})
 check('keyboard-reaches-provider-model-selection',await ev('document.activeElement.classList.contains("ca-agentpick-trigger")'))

 await ev('document.documentElement.dataset.theme="dark"');await ev('document.querySelector(".ca-agent").style.width="400px";document.querySelector(".ca-agent").style.maxWidth="400px"');check('dark-theme-model-label-remains-readable',await ev('getComputedStyle(document.querySelector(".ca-agentpick-trigger__model")).color!=="rgba(0, 0, 0, 0)"'))
 check('no-active-model-or-native-registry-side-effects',receipt.modelDispatches===0&&receipt.gpuDispatches===0&&receipt.nativeRegistryWrites===0)
 check('no-unhandled-page-errors',receipt.errors.length===0)
 receipt.ok=true
}catch(e){receipt.ok=false;receipt.error=e.stack||String(e);process.exitCode=1;if(page)receipt.body=await ev('document.body.innerText.slice(0,4300)').catch(()=>null)}finally{if(browser&&target)await browser.send('Target.closeTarget',{targetId:target}).catch(()=>{});page?.close();browser?.close();await writeFile(new URL('../.runtime/chat-design-receipt.json',import.meta.url),JSON.stringify(receipt,null,2));console.log(JSON.stringify(receipt,null,2))}
