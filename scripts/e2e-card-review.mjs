import { writeFileSync } from 'node:fs'
const CDP='http://127.0.0.1:9224'
const list=await (await fetch(CDP+'/json/list')).json()
let page=list.find(p=>p.type==='page')
if(!page){console.log(JSON.stringify({ok:false,reason:'no browser target; start headless Edge on 9224'}));process.exit(2)}
const ws=new WebSocket(page.webSocketDebuggerUrl)
let seq=0; const pending=new Map()
ws.addEventListener('message',e=>{const m=JSON.parse(e.data); if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(new Error(m.error.message)):p.resolve(m.result)}})
await new Promise((res,rej)=>{ws.addEventListener('open',res,{once:true});ws.addEventListener('error',rej,{once:true})})
const send=(method,params={})=>new Promise((res,rej)=>{const id=++seq;pending.set(id,{resolve:res,reject:rej});ws.send(JSON.stringify({id,method,params}))})
const ev=async(expression)=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.text);return r.result.value}
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
await send('Page.enable'); await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false})
const pid='card'+Math.random().toString(16).slice(2,10)
await send('Page.navigate',{url:'http://127.0.0.1:8188/comfyart/?project='+pid+'&new=1'})
for(let i=0;i<80;i++){if(await ev("!!document.querySelector('.tl-container')"))break;await sleep(300)}
await sleep(1500)
// open the image generator from the dock
await ev("(()=>{const b=document.querySelector('.ca-dock .ca-split__chev');if(b)b.click();return !!b})()")
await sleep(600)
await ev("(()=>{const i=[...document.querySelectorAll('.ca-menu__item')].find(e=>/图像生成|Image/.test(e.textContent));if(i)i.click();return !!i})()")
await sleep(1200)
const promptSet=await ev("(()=>{const t=document.querySelector('.ca-gen__prompt');if(!t)return false;const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;set.call(t,'一只橙色的陶瓷杯放在木桌上，晨光，干净的产品摄影');t.dispatchEvent(new Event('input',{bubbles:true}));return true})()")
await sleep(800)
const clicked=await ev("(()=>{const b=document.querySelector('.ca-workbench__action--ai');if(b){b.click();return true}return false})()")
const first={pid,promptSet,clicked}
let review=null
for(let i=0;i<60;i++){
  await sleep(3000)
  review=await ev("(()=>{const r=document.querySelector('.ca-workbench__review');if(!r)return null;const btns=[...r.querySelectorAll('button')].map(b=>({text:b.textContent.trim(),disabled:b.disabled}));return {head:r.textContent.slice(0,90),buttons:btns}})()")
  if(review)break
}
const shot=await send('Page.captureScreenshot',{format:'png'})
writeFileSync('E:/dsh/workspace/comfyart-workbench/receipts/card-review.png',Buffer.from(shot.data,'base64'))
const guard=await ev("(()=>window.__promptBlocked||0)()").catch(()=>0)
console.log(JSON.stringify({...first,review,guard,screenshot:'receipts/card-review.png'},null,2))
ws.close()
process.exit(review?0:1)
