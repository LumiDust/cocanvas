const CDP='http://127.0.0.1:9224'
const H=async(p)=>(await (await fetch('http://127.0.0.1:8188'+p)).json()).filter(f=>String(f).endsWith('.json'))
const listUser=async()=>{const r=await fetch('http://127.0.0.1:8188/api/userdata?dir=comfyart%2Fworkflows%2Fgenerate');return r.ok?await r.json():[]}
const mcp=async(pid,args)=>{const r=await fetch('http://127.0.0.1:8188/comfyart/mcp?project='+pid,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'get_canvas',arguments:args}})});const j=await r.json();return JSON.parse(j.result.content[0].text)}
const targets=await (await fetch(CDP+'/json/list')).json()
const page=targets.find(t=>t.type==='page')
const ws=new WebSocket(page.webSocketDebuggerUrl)
let seq=0;const pending=new Map()
ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(new Error(m.error.message)):p.resolve(m.result)}})
await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true})})
const send=(method,params={})=>new Promise((res,rej)=>{const id=++seq;pending.set(id,{resolve:res,reject:rej});ws.send(JSON.stringify({id,method,params}))})
const ev=async(expression)=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.text);return r.result.value}
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
await send('Page.enable'); await send('Runtime.enable')
// The headless profile keeps an HTTP cache; without this the page re-runs an old bundle.
await send('Network.enable'); await send('Network.clearBrowserCache'); await send('Network.setCacheDisabled',{cacheDisabled:true})
await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false})
const pid='wf'+Math.random().toString(16).slice(2,10)
await send('Page.navigate',{url:'http://127.0.0.1:8188/comfyart/?project='+pid+'&new=1'})
for(let i=0;i<80;i++){if(await ev("!!document.querySelector('.tl-container')"))break;await sleep(300)}
await sleep(2000)
const beforeFiles=await listUser()
await ev("(()=>{const b=document.querySelector('.ca-dock .ca-split__chev');if(b)b.click();return !!b})()")
await sleep(600)
await ev("(()=>{const i=[...document.querySelectorAll('.ca-menu__item')].find(e=>/图像生成|Image/.test(e.textContent));if(i)i.click();return !!i})()")
await sleep(1500)
await ev("(()=>{const t=document.querySelector('.ca-gen__prompt');if(!t)return false;Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'一只白色瓷盘放在灰色石面上，正午光，产品摄影');t.dispatchEvent(new Event('input',{bubbles:true}));return true})()")
await sleep(700)
const pillPick=await ev("(()=>{const pills=[...document.querySelectorAll('.ca-gen__pill')];const p=pills.find(x=>/Qwen|WB-|H3|MiniMax/.test(x.textContent));if(!p)return {pills:pills.map(x=>x.textContent.trim().slice(0,20))};p.click();return {ok:true,text:p.textContent.trim().slice(0,30)}})()")
await sleep(900)
const picked=await ev("(()=>{const items=[...document.querySelectorAll('.ca-models .ca-menu__item')];const t=items.find(e=>e.textContent.includes('WB-Qwen2.1-Turbo')&&!e.disabled);if(!t)return {items:items.map(e=>e.textContent.trim().slice(0,24))};t.click();return {ok:true,label:t.textContent.trim().slice(0,32)}})()")
await sleep(1800)
const pillAfter=await ev("(()=>{const p=[...document.querySelectorAll('.ca-gen__pill')].find(x=>/Qwen|WB-|H3|MiniMax/.test(x.textContent));return p?p.textContent.trim().slice(0,40):null})()")
await ev("(()=>{const b=[...document.querySelectorAll('.ca-workbench__tools button')].find(e=>e.textContent.trim()==='改工作流');if(b)b.click();return !!b})()")
await sleep(700)
const typed=await ev("(()=>{const t=document.querySelector('.ca-workbench__request input, .ca-workbench__request textarea');if(!t)return false;const proto=t.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(t,'只把保存节点的 filename_prefix 改成 wb_proposal_test，其它任何参数都不要动');t.dispatchEvent(new Event('input',{bubbles:true}));return true})()")
await sleep(500)
const submitted=await ev("(()=>{const b=[...document.querySelectorAll('.ca-workbench__request button')].find(e=>e.textContent.trim()==='请求提案');if(!b)return false;b.click();return true})()")
let review=null
for(let i=0;i<60;i++){await sleep(3000);review=await ev("(()=>{const r=[...document.querySelectorAll('.ca-workbench__review')].find(e=>e.textContent.includes('工作流提案'));if(!r)return null;return {head:r.textContent.slice(0,120),buttons:[...r.querySelectorAll('button')].map(x=>({text:x.textContent.trim(),disabled:x.disabled}))}})()");if(review)break}
let saved=null,afterFiles=beforeFiles
if(review&&review.buttons.some(b=>b.text==='另存并使用'&&!b.disabled)){
  saved=await ev("(()=>{const r=[...document.querySelectorAll('.ca-workbench__review')].find(e=>e.textContent.includes('工作流提案'));const b=[...r.querySelectorAll('button')].find(x=>x.textContent.trim()==='另存并使用');if(!b)return false;b.click();return true})()")
  await sleep(3000); afterFiles=await listUser()
}
const canvas=await mcp(pid,{})
const card=(canvas.shapes||[]).find(s=>s.type==='generator')
const shot=await send('Page.captureScreenshot',{format:'png'})
const {writeFileSync}=await import('node:fs')
writeFileSync('E:/dsh/workspace/comfyart-workbench/receipts/card-workflow-bound.png',Buffer.from(shot.data,'base64'))
console.log(JSON.stringify({pid,pillPick,picked,pillAfter,typed,submitted,review,saved,beforeFiles,afterFiles,card:saved?{id:card?.id,model:card?.model}:null},null,2))
ws.close()
