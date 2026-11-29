import assert from 'node:assert/strict'
const origin='http://127.0.0.1:8208',cdp='http://127.0.0.1:9244'
const receipt={checks:[],errors:[]},pause=ms=>new Promise(r=>setTimeout(r,ms)),check=(n,v)=>{receipt.checks.push({name:n,pass:!!v});assert(v,n)}
const connect=async url=>{const ws=new WebSocket(url),pending=new Map();let id=0;await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true})});const c={on:()=>{},close:()=>ws.close(),send:(m,p={})=>new Promise((r,j)=>{const k=++id,t=setTimeout(()=>{pending.delete(k);j(Error(m+' timeout'))},15000);pending.set(k,{r,j,t});ws.send(JSON.stringify({id:k,method:m,params:p}))})};ws.addEventListener('message',e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.t);m.error?p.j(Error(m.error.message)):p.r(m.result)}else c.on(m)});return c}
let browser,page,target
const ev=async expression=>{const r=await page.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
const wait=async(e,n)=>{for(let i=0;i<240;i++){if(await ev('Boolean('+e+')'))return;await pause(80)}throw Error(n+' timeout')}
try{
 browser=await connect((await(await fetch(cdp+'/json/version')).json()).webSocketDebuggerUrl);target=(await browser.send('Target.createTarget',{url:'about:blank',background:true})).targetId;page=await connect((await(await fetch(cdp+'/json/list')).json()).find(t=>t.id===target).webSocketDebuggerUrl)
 page.on=m=>{if(m.method==='Runtime.exceptionThrown')receipt.errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text)}
 await page.send('Page.enable');await page.send('Runtime.enable');await page.send('Network.enable');await page.send('Network.setCacheDisabled',{cacheDisabled:true});await page.send('Emulation.setDeviceMetricsOverride',{width:1360,height:950,deviceScaleFactor:1,mobile:false});await page.send('Page.bringToFront')
 await page.send('Page.navigate',{url:origin+'/comfyart/?project=video-entry-'+crypto.randomUUID().slice(0,8)+'&new=1'});await wait('document.querySelector(".ca-dock .ca-split__chev")','dock')
 await ev('document.querySelector(".ca-dock .ca-split__chev").click()');await pause(200)
 await ev('(()=>{const b=[...document.querySelectorAll(".ca-menu__item")].find(e=>e.textContent.includes("视频生成"));if(!b)throw Error("video entry missing");b.click()})()')
 await wait('document.querySelector(".ca-gen")','video generator card')
 receipt.modelPill=await ev('[...document.querySelectorAll(".ca-gen__pill")].map(e=>e.textContent).join(" | ")')
 receipt.banner=await ev('document.querySelector(".ca-gen__workflow-status")?.innerText ?? null')
 receipt.cardText=await ev('document.querySelector(".ca-gen").innerText.slice(0,900)')
 check('video-button-opens-generator-card',!!receipt.modelPill)
 check('installed-ref2va-workflow-is-selected',/参考视频|Reference/i.test(receipt.modelPill||''))
 check('no-unready-banner-for-installed-workflow',receipt.banner===null)
 check('send-disabled-until-prompt',await ev('document.querySelector(".ca-gen__send").disabled'))
 check('no-runtime-errors-on-video-entry',receipt.errors.length===0)
 receipt.ok=true
}catch(e){receipt.ok=false;receipt.error=e.stack||String(e);process.exitCode=1}finally{if(browser&&target)await browser.send('Target.closeTarget',{targetId:target}).catch(()=>{});page?.close();browser?.close();console.log(JSON.stringify(receipt,null,2))}
