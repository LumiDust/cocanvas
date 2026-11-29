import assert from 'node:assert/strict'
const origin='http://127.0.0.1:8202',cdp='http://127.0.0.1:9238',project='policy-'+crypto.randomUUID().slice(0,8),chatId='policy-chat'
const model='policy-model'
const settings={'enable-mcp':true,'enable-bot':true,'bot-provider':'dsh-workbench','bot-model-dsh-workbench':model}
const provider={id:'dsh-workbench',label:'DSH完整项目助手',available:true,version:'bridge-v2',detail:'',logged_in:null,stateful:true,attachments:false,reference_context:true,branch:false,installed:true,chat_supported:true,models:[model],model_options:[{value:model,label:'Policy Model',group:'原生'}]}
const chat={id:chatId,user:'default',project,title:'策略验收',provider:'dsh-workbench',run_mode:'auto',pinned:false,archived:false,busy:false,created_at:Date.now(),updated_at:Date.now()}
const config={user:'default',enabled:true,mcp_enabled:true,agent_enabled:true,connection_ready:true,agent_ready:true,selected_provider:'dsh-workbench',default_agent:'dsh-workbench',providers:[provider],settings,diagnostics:[]}
const sends=[],receipt={checks:[],sends,gpu:0,errors:[]}
const check=(n,v)=>{receipt.checks.push({name:n,pass:!!v});assert(v,n)}
const pause=ms=>new Promise(r=>setTimeout(r,ms))
const connect=async url=>{const ws=new WebSocket(url),pending=new Map();let id=0;await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true})});const c={on:()=>{},close:()=>ws.close(),send:(m,p={})=>new Promise((r,j)=>{const k=++id,t=setTimeout(()=>{pending.delete(k);j(Error(m+' timed out'))},15000);pending.set(k,{r,j,t});ws.send(JSON.stringify({id:k,method:m,params:p}))})};ws.addEventListener('message',e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.t);m.error?p.j(Error(m.error.message)):p.r(m.result)}else c.on(m)});return c}
let browser,page,target
const ev=async expression=>{const r=await page.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
const wait=async(expression,name)=>{for(let i=0;i<200;i++){if(await ev('Boolean('+expression+')'))return;await pause(80)}throw Error(name+' timeout: '+await ev('document.body.innerText.slice(0,2200)'))}
const click=async selector=>{await ev('(()=>{const e=document.querySelector('+JSON.stringify(selector)+');if(!e||e.disabled)throw Error("action unavailable");e.click()})()');await pause(120)}
const type=async value=>{await ev('(()=>{const e=document.querySelector(".ca-composer__input");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(e,'+JSON.stringify(value)+');e.dispatchEvent(new Event("input",{bubbles:true}))})()');await pause(80)}
const choosePolicy=async label=>{await click('.ca-agentpick-trigger');await wait('document.querySelector(".ca-agentpick").innerText.includes("执行方式")','policy menu');await ev('[...document.querySelectorAll(".ca-agentpick .ca-menu__item")].find(b=>b.textContent.includes('+JSON.stringify(label)+')).click()');await pause(100);await click('.ca-agentpick-trigger')}
async function sendOnce(text){await type(text);await click('.ca-gen__send');for(let i=0;i<80&&(!sends.length||sends.at(-1).text!==text);i++)await pause(80)}
try{
 browser=await connect((await (await fetch(cdp+'/json/version')).json()).webSocketDebuggerUrl)
 target=(await browser.send('Target.createTarget',{url:'about:blank',background:true})).targetId
 page=await connect((await (await fetch(cdp+'/json/list')).json()).find(t=>t.id===target).webSocketDebuggerUrl)
 page.on=async m=>{
  if(m.method==='Runtime.exceptionThrown')receipt.errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text)
  if(m.method==='Fetch.requestPaused'){const r=m.params.request,p=new URL(r.url).pathname;let value,handled=true
   try{
    if(p==='/api/settings/Comfy.Locale')value='zh'
    else if(p==='/api/comfyart/settings')value=settings
    else if(p==='/api/comfyart/bot/status'||p==='/api/comfyart/bot/agents')value=config
    else if(p==='/api/comfyart/workbench/state')value={...config,project,workspace:{name:'策略',path:'E:/Policy',exists:true,chosen:true},backend:{url:'http://127.0.0.1:65534',reachable:false,version:''}}
    else if(p==='/api/comfyart/bot/chats'&&r.method==='GET')value={chats:[chat]}
    else if(p==='/api/comfyart/bot/chats/'+chatId&&r.method==='GET')value={chat,messages:[],native_sync:null}
    else if(p==='/api/comfyart/bot/chats/'+chatId+'/send'){const body=JSON.parse(r.postData);sends.push({text:body.text,context:body.context});value={user_message:{id:'u'+sends.length,chat_id:chatId,parent_id:null,role:'user',blocks:[{type:'text',text:body.text}],status:'completed',usage:null,created_at:Date.now()},assistant_message:{id:'a'+sends.length,chat_id:chatId,parent_id:'u'+sends.length,role:'assistant',blocks:[],status:'running',usage:null,created_at:Date.now()}}}
    else if(p==='/api/object_info')value={}
    else if(p.startsWith('/api/models/')||p.includes('model_paths'))value=p.includes('paths')?{}:[]
    else handled=false
    if(r.method==='POST'&&p.endsWith('/prompt')){receipt.gpu++;value={error:'no generation'};handled=true}
    if(handled)await page.send('Fetch.fulfillRequest',{requestId:m.params.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'application/json'},{name:'Cache-Control',value:'no-store'}],body:Buffer.from(JSON.stringify(value)).toString('base64')})
    else await page.send('Fetch.continueRequest',{requestId:m.params.requestId})
   }catch(e){receipt.errors.push(String(e.message))}}
 }
 await page.send('Page.enable');await page.send('Runtime.enable');await page.send('Network.enable');await page.send('Network.setCacheDisabled',{cacheDisabled:true});await page.send('Fetch.enable',{patterns:[{urlPattern:origin+'/api/*',requestStage:'Request'}]});await page.send('Emulation.setDeviceMetricsOverride',{width:1360,height:950,deviceScaleFactor:1,mobile:false})
 await page.send('Page.addScriptToEvaluateOnNewDocument',{source:'localStorage.setItem("comfyart.lang","zh");localStorage.removeItem("comfyart.turnPolicy")'})
 await page.send('Page.navigate',{url:origin+'/comfyart/?project='+project+'&new=1'})
 await wait('document.querySelector(".ca-split__chev")','bootstrap');await click('.ca-agent .ca-split__chev');await wait('document.querySelector(".ca-history__item")','history');await click('.ca-history__item');await wait('document.querySelector(".ca-composer__input")&&!document.querySelector(".ca-chat__empty .ca-panel__primary")','chat ready')
 await click('.ca-agentpick-trigger');await wait('document.querySelector(".ca-agentpick")','agent menu')
 const menu=await ev('document.querySelector(".ca-agentpick").innerText')
 check('menu-offers-execution-presets',menu.includes('执行方式')&&menu.includes('直接执行')&&menu.includes('先确认')&&menu.includes('深入排查'))
 await click('.ca-agentpick-trigger')
 await sendOnce('开启 ComfyUI 并打开素材库')
 const first=sends[0]
 check('default-direct-policy-is-attached',/直接执行/.test(first.context||''))
 check('policy-never-appears-in-visible-text',first.text==='开启 ComfyUI 并打开素材库'&&!/共绘执行约定/.test(first.text))
 check('direct-policy-forbids-broad-audit',/不要先读文档、遍历目录、翻阅日志/.test(first.context||''))
 await choosePolicy('深入排查');await sendOnce('检查生成失败原因')
 const second=sends[1]
 check('switching-preset-changes-next-turn',/深入排查/.test(second.context||'')&&!/直接执行/.test(second.context||''))
 check('user-text-and-visible-chat-do-not-contain-preset',second.text==='检查生成失败原因'&&!/共绘执行约定/.test(await ev('document.querySelector(".ca-chat").innerText')))
 check('exactly-two-agent-sends-and-no-gpu',sends.length===2&&receipt.gpu===0)
 check('no-unhandled-browser-errors',receipt.errors.length===0)
 receipt.ok=true
}catch(e){receipt.ok=false;receipt.error=e.stack||String(e);process.exitCode=1;if(page)receipt.body=await ev('document.body.innerText.slice(0,2600)').catch(()=>null)}finally{if(browser&&target)await browser.send('Target.closeTarget',{targetId:target}).catch(()=>{});page?.close();browser?.close();console.log(JSON.stringify(receipt,null,2))}
