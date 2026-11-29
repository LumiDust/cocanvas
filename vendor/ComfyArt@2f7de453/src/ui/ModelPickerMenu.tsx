import {useState} from 'react'
import type {ModelDef} from '../models'
import {groupModelChoices} from '../modelChoices'
import {Icons} from './icons'
import './ModelPickerMenu.css'

interface InventoryView {status:'loading'|'ready'|'error';files:{name:string;folder:string}[];error?:string}
interface Props {models:ModelDef[];selected:string;video:boolean;inventory:InventoryView;available:(id:string)=>boolean;refreshing:boolean;onRefresh:()=>void;onPick:(id:string)=>void}
export function ModelPickerMenu({models,selected,video,inventory,available,refreshing,onRefresh,onPick}:Props) {
 const [query,setQuery]=useState('')
 const groups=groupModelChoices(models,available,query)
 const needle=query.trim().normalize('NFKC').toLocaleLowerCase()
 const files=inventory.files.filter(file=>!needle||(file.folder+' '+file.name).normalize('NFKC').toLocaleLowerCase().includes(needle))
 const choices=(rows:ModelDef[],enabled:boolean)=>rows.map(model=><button key={model.id} type="button" className="ca-model-picker__choice" disabled={!enabled} title={enabled?model.desc:model.missing?.join('\n')||'当前文件或工作流条件未满足'} onClick={()=>enabled&&onPick(model.id)}>
  <span className="ca-model-picker__text"><span className="ca-model-picker__name">{model.label}{(model.refs||model.control)&&<small>{model.refs?'参考图':'结构参考'}</small>}</span><span className="ca-model-picker__description">{enabled?model.desc:'预置模板 · 当前未就绪'}</span></span>{model.id===selected&&<span className="ca-icon" aria-label="当前选择">{Icons.check}</span>}
 </button>)
 return <div className="ca-model-picker" role="group" aria-label={video?'选择视频模型与工作流':'选择图像模型与工作流'}>
  <div className="ca-model-picker__head"><div><strong>{video?'视频模型':'图像模型'}</strong><span>{inventory.status==='ready'?'ComfyUI 已检测 '+inventory.files.length+' 个文件项':inventory.status==='error'?'模型目录待确认':'正在读取 ComfyUI 模型…'}</span></div><button type="button" className="ca-model-picker__refresh" disabled={refreshing||inventory.status==='loading'} aria-label="重新检测模型库存" title="重新检测模型库存" onClick={onRefresh}><span className="ca-icon" aria-hidden="true">{Icons.rotate}</span></button></div>
  <input className="ca-model-picker__search" aria-label="搜索模型或文件" placeholder="搜索模型、文件名…" value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>e.stopPropagation()} />
  <div className="ca-model-picker__body">
   {inventory.status==='error'&&<p className="ca-model-picker__notice" role="status" title={inventory.error}>模型目录读取未完成，请重新检测。{inventory.files.length>0&&' 下方仅显示已确认文件。'}</p>}
   <div className="ca-model-picker__section-title">可运行工作流 <span>{groups.available.length}</span></div>
   {choices(groups.available,true)}
   {groups.available.length===0&&<p className="ca-model-picker__empty">{needle?'没有匹配的可运行工作流。':'当前模型文件尚无匹配的可运行工作流。'}</p>}
   <details className="ca-model-picker__files" open><summary>ComfyUI 模型文件 <span>{files.length}</span></summary><p>这是本机文件库存；文件已检测不等同于工作流已接入，可直接使用的选项在上方。</p>{files.map(file=><div className="ca-model-picker__file" key={file.folder+':'+file.name} title={file.folder+'/'+file.name}><span>{file.name}</span><small>{file.folder==='checkpoints'?'Checkpoint':'Diffusion'}</small></div>)}{files.length===0&&<p>{needle?'没有匹配文件。':'尚未取得模型文件目录。'}</p>}</details>
   {groups.unavailable.length>0&&<details className="ca-model-picker__templates"><summary>其它预置模板 <span>{groups.unavailable.length}</span></summary>{choices(groups.unavailable,false)}</details>}
  </div>
 </div>
}
