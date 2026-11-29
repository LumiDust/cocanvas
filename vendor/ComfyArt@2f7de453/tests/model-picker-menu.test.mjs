import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import vm from 'node:vm'
import {transformWithOxc} from 'vite'

async function fixture(overrides={}){
 let values=[],cursor=0,root
 const react={useState:v=>{const i=cursor++;if(!(i in values))values[i]=v;return[values[i],v=>{values[i]=v}]}}
 const jsx=(type,props)=>({type,props})
 const group=(models,available,query)=>{const q=query.trim().toLowerCase(),m=models.filter(m=>[m.label,m.desc,...m.files].join(' ').toLowerCase().includes(q));return{available:m.filter(m=>available(m.id)),unavailable:m.filter(m=>!available(m.id))}}
 const modules={react,'react/jsx-runtime':{jsx,jsxs:jsx},'../modelChoices':{groupModelChoices:group},'./icons':{Icons:{check:'check',rotate:'rotate'}},'./ModelPickerMenu.css':{}}
 const context=vm.createContext({console})
 const file=await readFile(new URL('../src/ui/ModelPickerMenu.tsx',import.meta.url),'utf8')
 const source=await transformWithOxc(file,'ModelPickerMenu.tsx',{jsx:{runtime:'automatic'}})
 const mod=new vm.SourceTextModule(source.code,{context})
 await mod.link(name=>{assert(modules[name],name);const v=modules[name];return new vm.SyntheticModule(Object.keys(v),function(){for(const[k,x]of Object.entries(v))this.setExport(k,x)},{context})})
 await mod.evaluate()
 const picked=[],props={models:[{id:'qwen',label:'Qwen Image 2.1',desc:'中文图像',files:['qwen.safetensors']},{id:'template',label:'Other template',desc:'未适配模板',files:['missing.safetensors']}],selected:'qwen',video:false,inventory:{status:'ready',files:[{name:'qwen.safetensors',folder:'diffusion_models'},{name:'actual-unmapped.safetensors',folder:'checkpoints'}]},available:id=>id==='qwen',refreshing:false,onRefresh:()=>{},onPick:id=>picked.push(id),...overrides}
 const render=()=>{cursor=0;root=mod.namespace.ModelPickerMenu(props)}
 const nodes=()=>{const out=[];const visit=n=>{if(Array.isArray(n))n.forEach(visit);else if(n&&typeof n==='object'){out.push(n);visit(n.props?.children)}};visit(root);return out}
 const text=n=>Array.isArray(n)?n.map(text).join(''):typeof n==='string'||typeof n==='number'?String(n):n&&typeof n==='object'?text(n.props?.children):''
 render();return{props,picked,render,nodes,text:()=>text(root)}
}
test('actual files appear without pretending every checkpoint is a runnable workflow',async()=>{
 const h=await fixture();assert.match(h.text(),/已检测 2 个文件项/);assert.match(h.text(),/actual-unmapped.safetensors/)
 const options=h.nodes().filter(n=>n.type==='button'&&n.props.className==='ca-model-picker__choice')
 assert.equal(options.length,2);assert.equal(options[0].props.disabled,false);assert.equal(options[1].props.disabled,true)
 options[0].props.onClick();options[1].props.onClick();assert.deepEqual(h.picked,['qwen'])
 assert.equal(h.nodes().find(n=>n.type==='details'&&n.props.className==='ca-model-picker__templates').props.open,undefined)
})
test('typed search filters actual filenames as well as available model labels',async()=>{
 const h=await fixture();h.nodes().find(n=>n.type==='input').props.onChange({target:{value:'actual-unmapped'}});h.render()
 assert.match(h.text(),/actual-unmapped.safetensors/);assert(!h.text().includes('Qwen Image 2.1'))
})
test('failed inventory reads never advertise a complete detection',async()=>{
 const h=await fixture({inventory:{status:'error',files:[],error:'模型目录读取失败'}})
 assert.match(h.text(),/模型目录待确认/);assert.match(h.text(),/模型目录读取未完成/);assert.equal(h.nodes().find(n=>n.props?.className==='ca-model-picker__notice').props.title,'模型目录读取失败');assert(!h.text().includes('已检测 0'))
})
