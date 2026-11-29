import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import {transformWithOxc} from 'vite'

async function harness(item) {
 let props={item},hooks=[],cursor=0,dirty=false,root,effects=[]
 const react={
  useState(value){const i=cursor++;if(!(i in hooks))hooks[i]=typeof value==='function'?value():value;return[hooks[i],next=>{hooks[i]=typeof next==='function'?next(hooks[i]):next;dirty=true}]},
  useEffect(effect,deps){const i=cursor++,old=hooks[i];if(!old||deps.some((d,j)=>!Object.is(d,old.deps[j]))){hooks[i]={deps};effects.push(effect)}},
  useRef(value){const i=cursor++;return hooks[i]??(hooks[i]={current:value})},
 }
 const jsx=(type,props)=>({type,props})
 const modules={react,'react/jsx-runtime':{jsx,jsxs:jsx,Fragment:'fragment'},'../assets':{listAssets:async()=>({items:[],next:null})},'../comfy':{thumbUrl:src=>'/comfyart/thumb?url='+encodeURIComponent(src)},'../jobs':{errorText:String},'../i18n':{t:key=>key},'./icons':{Icons:{image:'image-placeholder',video:'video-placeholder'}}}
 const context=vm.createContext({console,URLSearchParams,setTimeout,clearTimeout})
 const source=await readFile(new URL('../src/ui/AssetPicker.tsx',import.meta.url),'utf8')
 const result=await transformWithOxc(source,'AssetPicker.tsx',{jsx:{runtime:'automatic'}})
 const module=new vm.SourceTextModule(result.code,{context})
 await module.link(name=>{assert(modules[name],'known public host import '+name);const values=modules[name];return new vm.SyntheticModule(Object.keys(values),function(){for(const [k,v]of Object.entries(values))this.setExport(k,v)},{context})})
 await module.evaluate()
 assert.equal(typeof module.namespace.AssetThumbnail,'function','public asset preview renderer')
 function render(next){if(next)props={item:next};for(let i=0;i<12;i++){cursor=0;dirty=false;effects=[];root=module.namespace.AssetThumbnail(props);effects.forEach(fn=>fn());if(!dirty)return root}throw Error('preview did not settle')}
 render()
 return {render,get root(){return root},fail(){root.props.onError();return render()}}
}

test('image preview tries the optimized thumbnail then its actual source instead of a permanent grey icon',async()=>{
 const h=await harness({kind:'image',src:'/api/view?filename=photo.png&type=output'})
 assert.equal(h.root.type,'img');assert.match(h.root.props.src,/comfyart\/thumb/)
 h.fail();assert.equal(h.root.type,'img');assert.equal(h.root.props.src,'/api/view?filename=photo.png&type=output')
 h.fail();assert.equal(h.root.type,'span')
})
test('a video without a local thumbnail uses a paused native poster frame from the source URL',async()=>{
 const h=await harness({kind:'video',src:'/api/view?filename=clip.mp4&type=output'})
 h.fail();assert.equal(h.root.type,'video');assert.equal(h.root.props.src,'/api/view?filename=clip.mp4&type=output')
 assert.equal(h.root.props.preload,'metadata');assert.equal(h.root.props.muted,true);assert.equal(h.root.props.playsInline,true)
 assert.notEqual(h.root.props.autoPlay,true);assert.notEqual(h.root.props.controls,true)
 const video={duration:8,currentTime:0};h.root.props.onLoadedMetadata({currentTarget:video});assert(video.currentTime>0&&video.currentTime<video.duration)
})
test('replacing an unavailable source resets thumbnail and native source attempts',async()=>{
 const h=await harness({kind:'image',src:'/api/view?filename=gone.png'})
 h.fail();h.fail();assert.equal(h.root.type,'span')
 h.render({kind:'video',src:'/api/view?filename=fresh.mp4'});assert.equal(h.root.type,'img');assert.match(h.root.props.src,/fresh/)
 h.fail();assert.equal(h.root.type,'video')
})
