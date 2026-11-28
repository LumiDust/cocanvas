const CDP='http://127.0.0.1:9224'
const pid='cardc72838fb'
const mcp=async(method,params)=>{const r=await fetch('http://127.0.0.1:8188/comfyart/mcp?project='+pid,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});const j=await r.json();return j.result?JSON.parse(j.result.content[0].text):j}
const cardModel=async()=>{const c=await mcp('tools/call',{name:'get_canvas',arguments:{}});const g=(c.shapes||[]).find(s=>s.type==='generator');return g?{id:g.id,model:g.model}:null}
const list=await (await fetch(CDP+'/json/list')).json()
const page=list.find(p=>p.type==='page'&&/comfyart/.test(p.url))
const ws=new WebSocket(page.webSocketDebuggerUrl)
let seq=0;const pending=new Map()
ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(new Error(m.error.message)):p.resolve(m.result)}})
await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true})})
const send=(method,params={})=>new Promise((res,rej)=>{const id=++seq;pending.set(id,{resolve:res,reject:rej});ws.send(JSON.stringify({id,method,params}))})
const ev=async(expression)=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.text);return r.result.value}
await send('Runtime.enable')
const before=await cardModel()
await ev("(()=>{const b=[...document.querySelectorAll('.ca-workbench__tools button')].find(e=>e.textContent.trim()==='改工作流');if(b)b.click();return !!b})()")
await new Promise(r=>setTimeout(r,600))
const typed=await ev(`(()=>{const t=document.querySelector('.ca-workbench__request input, .ca-workbench__request textarea');if(!t)return false;const proto=t.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(t,'把采样步数从 8 改成 6，其余不变');t.dispatchEvent(new Event('input',{bubbles:true}));return true})()`)
await new Promise(r=>setTimeout(r,400))
const submitted=await ev("(()=>{const b=[...document.querySelectorAll('.ca-workbench__request button')].find(e=>e.textContent.trim()==='请求提案');if(!b)return false;b.click();return true})()")
let review=null
for(let i=0;i<70;i++){await new Promise(r=>setTimeout(r,3000));review=await ev("(()=>{const r=[...document.querySelectorAll('.ca-workbench__review')].find(e=>e.textContent.includes('工作流提案'));if(!r)return null;const b=[...r.querySelectorAll('button')].map(x=>({text:x.textContent.trim(),disabled:x.disabled}));return {head:r.textContent.slice(0,120),buttons:b}})()");if(review)break}
let applied=null,after=null
if(review){const save=review.buttons.find(b=>b.text==='另存并使用');if(save&&!save.disabled){applied=await ev("(()=>{const r=[...document.querySelectorAll('.ca-workbench__review')].find(e=>e.textContent.includes('工作流提案'));const b=[...r.querySelectorAll('button')].find(x=>x.textContent.trim()==='另存并使用');if(!b)return false;b.click();return true})()");await new Promise(r=>setTimeout(r,2500));after=await cardModel()}}
const shot=await send('Page.captureScreenshot',{format:'png'})
const {writeFileSync}=await import('node:fs')
writeFileSync('E:/dsh/workspace/comfyart-workbench/receipts/card-workflow.png',Buffer.from(shot.data,'base64'))
console.log(JSON.stringify({typed,submitted,review,before,applied,after,screenshot:'receipts/card-workflow.png'},null,2))
ws.close()
