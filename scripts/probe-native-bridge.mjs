#!/usr/bin/env node
/** Pure official-module self-test or read-only local-pipe query. Never sends a turn. */
import net from 'node:net';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { loadNativeModules, VERSION, inject } from '../bridge/host.mjs';

const args=process.argv.slice(2);
function option(flag) {const index=args.indexOf(flag);return index<0?undefined:args[index+1];}
async function main() {
  if(args.includes('--self-test')) {
    const root=option('--runtime-root') || process.env.DSH_DESKTOP_RUNTIME_ROOT;
    if(!root)throw new Error('--runtime-root must identify the installed DSH root');
    const native=await loadNativeModules(root);
    const message=native.createUserMessage({content:[{type:'text',text:'pure interface self-test'}],source:{kind:'user'}});
    if(message.role!=='user' || !message.id || !Object.isFrozen(message))throw new Error('Official message constructor contract failed');
    return {ok:true,officialModules:true,version:VERSION,moduleInject:inject,
      exports:{installModelSelection:typeof native.installModelSelection,createUserMessage:typeof native.createUserMessage,mcpApply:typeof native.mcpClient.apply},
      messageFrozen:true,networkRequests:0,modelRequests:0,profilesBooted:0,nativeAgentsCreated:0};
  }
  const descriptorPath=option('--descriptor') || path.join(process.env.COMFYART_WORKBENCH_ROOT || process.cwd(),'.runtime','dsh-bridge.json');
  const descriptor=JSON.parse(await readFile(descriptorPath,'utf8'));
  if(descriptor.version!==VERSION || typeof descriptor.pipe!=='string')throw new Error('Unsupported Bridge descriptor');
  if(process.platform==='win32' && !/^\\\\\.\\pipe\\dsh-comfyart-[a-f0-9]{24}$/.test(descriptor.pipe))throw new Error('Descriptor must name a local Workbench pipe');
  const op=option('--op') || 'hello';
  if(!['hello','status','models','skills'].includes(op))throw new Error('Probe supports only hello/status/models/skills; no turns or cancel');
  const request={v:VERSION,id:randomUUID(),op};
  const projectId=option('--project'),chatId=option('--chat');
  if(projectId)request.projectId=projectId;if(chatId)request.chatId=chatId;
  if(op==='skills' && (!projectId || !chatId))throw new Error('skills needs --project and --chat (creates/mounts a dedicated Agent but sends no turn)');
  if(option('--mcp-endpoint'))request.mcpEndpoint=option('--mcp-endpoint');
  const response=await new Promise((resolve,reject)=>{
    const socket=net.connect(descriptor.pipe);let pending=Buffer.alloc(0),settled=false;
    const finish=(error,value)=>{if(settled)return;settled=true;socket.destroy();error?reject(error):resolve(value);};
    socket.setTimeout(20000,()=>finish(new Error('Bridge read-only request timed out')));
    socket.on('error',error=>finish(new Error(`Bridge connection failed (${error.code || 'transport'})`)));
    socket.on('connect',()=>socket.write(JSON.stringify(request)+'\n'));
    socket.on('data',chunk=>{
      pending=Buffer.concat([pending,chunk]);const newline=pending.indexOf(10);
      if(pending.length>1024*1024)return finish(new Error('Bridge frame exceeds limit'));
      if(newline<0)return;
      let event;try{event=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(pending.subarray(0,newline)));}catch{return finish(new Error('Invalid Bridge JSONL'));}
      if(event.v!==VERSION || event.id!==request.id)return finish(new Error('Bridge response id/version mismatch'));
      if(event.event==='error')return finish(new Error(`${event.code}: ${event.message}`));
      if(event.event!==op)return finish(new Error('Unexpected Bridge event'));
      finish(undefined,event);
    });
    socket.on('end',()=>finish(new Error('Bridge disconnected before the response')));
  });
  return {ok:true,operation:op,modelRequests:0,response};
}
main().then(result=>console.log(JSON.stringify(result,null,2))).catch(error=>{console.error(JSON.stringify({ok:false,error:error.message}));process.exitCode=1;});
