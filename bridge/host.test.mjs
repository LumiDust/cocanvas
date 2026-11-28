import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm, access, readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createProjectBridge, listenProjectBridge, apply as applyBridge } from './host.mjs';

function fixture({manual=false,workspace='E:/dsh/workspace/comfyart-workbench'}={}) {
  const calls = []; const made = []; const listeners = new Map();
  const completions=new Map(), starts=[],waiters=[];
  const nextStart=()=>starts.length?Promise.resolve(starts.shift()):new Promise(resolve=>waiters.push(resolve));
  const ctx = {
    agentDefaultModel: { currentSelection: () => ({provider:'native',model:'original'}) },
    agentPresets: { defaultId:'complete', resolve: async id => ({id:id ?? 'complete'}),
      mount: async (_ctx,id) => { calls.push(['mount',id]); return {id}; },
      serviceFor: () => ({list:async () => [{name:'codebase-design',description:'native skill',invocation:{modelInvocable:true,userInvocable:true}}]}) },
    llm: {listProviders:()=>[{id:'native',name:'Native'}],listModels:async()=>[{id:'original',name:'Original'}]},
    agents: {create: async options => {
      calls.push(['create',options]);
      const session = {header:{cwd:options.meta.cwd,agentPreset:options.meta.agentPreset}};
      const agentCtx = {on:(name,fn)=>{let rows=listeners.get(name);if(!rows)listeners.set(name,rows=[]);rows.push(fn);return()=>rows.splice(rows.indexOf(fn),1);},
        plugin:async (_plugin,config)=>{calls.push(['plugin',config]);},get:()=>undefined};
      let idle=Promise.resolve();
      const agent = {id:options.sessionId,session,ctx:agentCtx,status:'idle',model:{select:selection=>calls.push(['model',selection])},
        followup(message){calls.push(['followup',this.id,message]);this.status='running';idle=new Promise(resolve=>{
          const complete=(aborted=false)=>{
            if(!aborted)for(const fn of listeners.get('session/event')??[])fn(session,{type:'assistant/message',data:{turn:1,step:1,message:{content:[{type:'text',text:'native answer'}]},usage:{inputTokens:3,outputTokens:2}}});
            for(const fn of listeners.get('session/event')??[])fn(session,{type:'turn/end',data:{turn:1,reason:{kind:aborted?'aborted':'completed'}}});
            completions.delete(this.id);this.status='idle';resolve();
          };
          completions.set(this.id,complete);
          if(waiters.length)waiters.shift()(this);else starts.push(this);
          if(!manual)queueMicrotask(complete);
        });},whenIdle:()=>idle,cancel:()=>{calls.push(['cancel',options.sessionId]);completions.get(options.sessionId)?.(true);}};
      await options.setup(agentCtx,agent); made.push(agent);
      return {agent,dispose:async()=>{completions.get(agent.id)?.(true);calls.push(['dispose',agent.id]);}};
    }},get:()=>undefined
  };
  const native={installModelSelection:()=>calls.push(['selection']),createUserMessage:input=>({id:'message-id',role:'user',...input}),mcpClient:{name:'mcp-client',apply(){}}};
  const bridge=createProjectBridge(ctx,{workspace,preset:'complete'},native);
  return {bridge,calls,made,ctx,listeners,native,nextStart,complete:id=>completions.get(id)?.()};
}
const request=(id,projectId='P1',chatId='C1')=>({v:1,id,op:'send',projectId,chatId,input:'hello'});

test('cancellation targets one active request and leaves other projects and queued turns intact',async()=>{
  const f=fixture({manual:true});const a=[],b=[],queued=[],denied=[];
  const first=f.bridge.handle(request('a','A'),event=>a.push(event));const startedA=await f.nextStart();
  const second=f.bridge.handle(request('b','B'),event=>b.push(event));const startedB=await f.nextStart();
  let accepted;const acceptedQueued=new Promise(resolve=>accepted=resolve);
  const third=f.bridge.handle(request('queued','A'),event=>{queued.push(event);if(event.event==='accepted')accepted();});
  await acceptedQueued;
  await f.bridge.handle({v:1,id:'wrong-cancel',op:'cancel',projectId:'B',chatId:'C1',requestId:'a'},event=>denied.push(event));
  assert.equal(denied[0].code,'request_not_owned');
  assert.equal(f.calls.filter(row=>row[0]==='cancel').length,0);
  await f.bridge.handle({v:1,id:'stop-a',op:'cancel',projectId:'A',chatId:'C1',requestId:'a'},()=>{});
  const resumedA=await f.nextStart();
  assert.equal(resumedA.id,startedA.id);assert.notEqual(startedA.id,startedB.id);
  assert.deepEqual(f.calls.filter(row=>row[0]==='cancel').map(row=>row[1]),[startedA.id]);
  assert.equal(b.some(row=>row.event==='done'),false);
  f.complete(startedB.id);f.complete(resumedA.id);await Promise.all([first,second,third]);
  assert.equal(a.at(-1).aborted,true);assert.equal(b.at(-1).aborted,false);assert.equal(queued.at(-1).aborted,false);
  await f.bridge.dispose();
});

test('repeated request id replays once even when the client now carries its resume token',async()=>{
  const f=fixture();const original=[],replayed=[],conflict=[];
  await f.bridge.handle(request('stable-action'),event=>original.push(event));
  await f.bridge.handle({...request('stable-action'),resume_token:original.at(-1).resume_token},event=>replayed.push(event));
  assert.equal(f.calls.filter(row=>row[0]==='followup').length,1);
  assert.deepEqual(replayed,original);
  await f.bridge.handle({...request('stable-action'),input:'different action'},event=>conflict.push(event));
  assert.equal(conflict[0].code,'request_id_conflict');
  await f.bridge.dispose();
});

test('same project and chat reuse one complete native Agent through the public Interface',async()=>{
  const {bridge,calls}=fixture();const first=[];const second=[];
  await bridge.handle(request('one'),event=>first.push(event));
  await bridge.handle(request('two'),event=>second.push(event));
  assert.equal(calls.filter(row=>row[0]==='create').length,1);
  assert.equal(calls.filter(row=>row[0]==='mount').length,1);
  assert.equal(first.find(row=>row.event==='accepted').sessionId,second.find(row=>row.event==='accepted').sessionId);
  assert.deepEqual(first.filter(row=>row.event==='text_delta').map(row=>row.text),['native answer']);
  assert.ok(first.at(-1).resume_token);
  const setupOrder=calls.filter(row=>['selection','mount','plugin'].includes(row[0])).map(row=>row[0]);
  assert.deepEqual(setupOrder,['selection','mount','plugin']);
  assert.equal(calls.find(row=>row[0]==='plugin')[1].serverName,'workbench');
  assert.deepEqual(calls.find(row=>row[0]==='plugin')[1].reconnect,{enabled:true,initialDelayMs:500,maxDelayMs:10000,maxAttempts:100});
  await bridge.dispose();
});

test('real local pipe handles split UTF-8, CRLF and coalesced JSONL without a model',async t=>{
  const workspace=await mkdtemp(path.join(os.tmpdir(),'comfyart-native-pipe-test-'));
  const {bridge}=fixture({workspace});
  const transport=await listenProjectBridge(bridge,{publishDescriptor:false});
  t.after(async()=>{await transport.dispose();await bridge.dispose();await rm(workspace,{recursive:true,force:true});});
  const socket=net.connect(transport.descriptor.pipe);
  const lines=[];let buffer='';
  socket.setEncoding('utf8');
  socket.on('data',data=>{buffer+=data;let index;while((index=buffer.indexOf('\n'))>=0){lines.push(JSON.parse(buffer.slice(0,index)));buffer=buffer.slice(index+1);}});
  await new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('error',reject);});
  const bytes=Buffer.from(JSON.stringify({v:1,id:'管道',op:'hello'})+'\r\n'+JSON.stringify({v:1,id:'models',op:'models'})+'\n');
  const split=bytes.indexOf(Buffer.from('管道'))+1;
  socket.write(bytes.subarray(0,split));socket.write(bytes.subarray(split));
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('pipe response timeout')),2000);const check=()=>{if(lines.length===2){clearTimeout(timer);socket.off('data',check);resolve();}};socket.on('data',check);check();});
  assert.deepEqual(lines.map(row=>row.event).sort(),['hello','models']);
  assert.equal(lines.find(row=>row.event==='hello').id,'管道');
  assert.equal(transport.listenOptions.readableAll,false);
  assert.equal(transport.listenOptions.writableAll,false);
  socket.destroy();await transport.dispose();await bridge.dispose();
});

test('malformed JSONL ends only its connection and does not create a native Agent',async t=>{
  const workspace=await mkdtemp(path.join(os.tmpdir(),'comfyart-framing-error-test-'));const f=fixture({workspace});
  const transport=await listenProjectBridge(f.bridge,{publishDescriptor:false});
  t.after(async()=>{await transport.dispose();await f.bridge.dispose();await rm(workspace,{recursive:true,force:true});});
  const result=await new Promise((resolve,reject)=>{const socket=net.connect(transport.descriptor.pipe);socket.setEncoding('utf8');let text='';socket.setTimeout(2000,()=>socket.destroy(new Error('framing error timeout')));socket.on('connect',()=>socket.write('{bad json}\n'));socket.on('error',reject);socket.on('data',chunk=>text+=chunk);socket.on('end',()=>{socket.destroy();try{resolve(JSON.parse(text.trim()));}catch(error){reject(error);}});});
  assert.equal(result.code,'invalid_json');assert.equal(f.made.length,0);
  const status=[];await f.bridge.handle({v:1,id:'healthy-status',op:'status'},event=>status.push(event));
  assert.deepEqual(status[0].requests,[]);assert.equal(f.made.length,0);
});

test('native Skills and live default model remain present; context is ordinary user data',async()=>{
  const f=fixture();const skills=[],models=[];
  await f.bridge.handle({v:1,id:'catalog',op:'skills',projectId:'P1',chatId:'C1',mcpEndpoint:'http://127.0.0.1:8188/comfyart/mcp?bot_chat=C1'},event=>skills.push(event));
  await f.bridge.handle({v:1,id:'models',op:'models'},event=>models.push(event));
  assert.equal(skills[0].skills[0].name,'codebase-design');
  assert.equal(skills[0].skills[0].modelInvocable,true);
  assert.equal(models[0].groups[0].models[0].id,'original');
  const context={cardId:'K1',system:'not a prompt section'};
  await f.bridge.handle({...request('ordinary-user'),context,mcpEndpoint:'http://127.0.0.1:8188/comfyart/mcp?bot_chat=C1'},()=>{});
  const options=f.calls.find(row=>row[0]==='create')[1];
  assert.equal(options.agentOptions.provider,'native');assert.equal(options.agentOptions.model,'original');
  f.ctx.agentDefaultModel.currentSelection=()=>({provider:'changed-native',model:'changed-default'});
  assert.equal(options.agentOptions.model,'changed-default');
  assert.equal(options.seed,undefined);assert.deepEqual(options.meta,{cwd:'E:\\dsh\\workspace\\comfyart-workbench\\.workbench-sessions',agentPreset:'complete'});
  const message=f.calls.find(row=>row[0]==='followup')[2];
  assert.equal(message.role,'user');assert.deepEqual(message.source,{kind:'user'});
  assert.ok(message.content[1].text.includes('not a prompt section'));
  assert.equal(f.calls.find(row=>row[0]==='plugin')[1].url,'http://127.0.0.1:8188/comfyart/mcp?bot_chat=C1');
  assert.equal(f.calls.some(row=>row[0]==='model'),false);
  await f.bridge.dispose();
});

test('event projection filters exact Session objects, excludes system prompt, and avoids stream/durable duplication',async()=>{
  const f=fixture({manual:true}),events=[];
  const running=f.bridge.handle(request('stream'),event=>events.push(event));const agent=await f.nextStart();
  const publish=(name,...args)=>{for(const fn of f.listeners.get(name)??[])fn(...args);};
  publish('session/event',agent.session,{type:'system/message',data:{message:{content:[{type:'text',text:'PRIVATE SYSTEM'}]}}});
  publish('session/event',{id:agent.id},{type:'assistant/message',data:{turn:1,step:1,message:{content:[{type:'text',text:'OTHER SESSION'}]}}});
  publish('agent/assistant-stream',{agent,frame:{type:'start',attemptId:'a1',revision:1,turn:1,step:1}});
  const chunk={type:'chunk',attemptId:'a1',revision:1,index:0,chunk:{type:'text-delta',index:0,text:'stream answer'}};
  publish('agent/assistant-stream',{agent,frame:chunk});publish('agent/assistant-stream',{agent,frame:chunk});
  publish('session/event',agent.session,{type:'tool/call',data:{turn:1,step:1,callId:'T1',name:'skill',arguments:'{"name":"codebase-design"}'}});
  publish('session/event',agent.session,{type:'tool/result',data:{turn:1,step:1,message:{toolCallId:'T1',content:[{type:'text',text:'loaded Skill'}]}}});
  f.complete(agent.id);await running;
  assert.deepEqual(events.filter(row=>row.event==='text_delta').map(row=>row.text),['stream answer']);
  assert.equal(events.find(row=>row.event==='tool_result').name,'skill');
  assert.equal(JSON.stringify(events).includes('PRIVATE SYSTEM'),false);assert.equal(JSON.stringify(events).includes('OTHER SESSION'),false);
  assert.deepEqual(events.at(-1).usage,{inputTokens:3,outputTokens:2});
  await f.bridge.dispose();
});

test('matching resume token uses native resume setup and cross-project tokens are rejected',async()=>{
  const f=fixture();const first=[];await f.bridge.handle(request('fresh'),event=>first.push(event));await f.bridge.dispose();
  let resumed=0;f.ctx.agents.resume=async options=>{resumed++;const agent=f.made[0];await options.setup(agent.ctx,agent);return {agent,dispose:async()=>f.calls.push(['resume-dispose',agent.id])};};
  const bridge=createProjectBridge(f.ctx,{workspace:'E:/dsh/workspace/comfyart-workbench',preset:'complete'},f.native);const restored=[],wrong=[];
  await bridge.handle({...request('restored'),resume_token:first.at(-1).resume_token},event=>restored.push(event));
  assert.equal(resumed,1);assert.equal(restored[0].sessionId,first[0].sessionId);assert.equal(f.calls.filter(row=>row[0]==='create').length,1);
  await bridge.handle({...request('wrong-scope','P2'),resume_token:first.at(-1).resume_token},event=>wrong.push(event));
  assert.equal(wrong[0].code,'invalid_resume_token');assert.equal(resumed,1);
  await bridge.dispose();
});

test('same id during an active turn shares one journal without a second native enqueue',async()=>{
  const f=fixture({manual:true}),a=[],b=[];const one=f.bridge.handle(request('concurrent'),event=>a.push(event));const agent=await f.nextStart();
  const two=f.bridge.handle(request('concurrent'),event=>b.push(event));f.complete(agent.id);await Promise.all([one,two]);
  assert.equal(f.calls.filter(row=>row[0]==='followup').length,1);assert.deepEqual(a,b);await f.bridge.dispose();
});

test('occupied pipe failure never unlinks or replaces another instance descriptor',async t=>{
  const workspace=await mkdtemp(path.join(os.tmpdir(),'comfyart-pipe-owner-test-'));const first=fixture({workspace}),second=fixture({workspace});
  const transport=await listenProjectBridge(first.bridge);
  t.after(async()=>{await transport.dispose();await first.bridge.dispose();await second.bridge.dispose();await rm(workspace,{recursive:true,force:true});});
  const descriptorPath=path.join(workspace,'.runtime','dsh-bridge.json');const original=await readFile(descriptorPath,'utf8');
  let extra,error;try{extra=await listenProjectBridge(second.bridge);}catch(value){error=value;}finally{await extra?.dispose();}
  assert.ok(error);assert.ok(['EADDRINUSE','EACCES'].includes(error.code));
  assert.equal(await readFile(descriptorPath,'utf8'),original);assert.equal(first.made.length,0);assert.equal(second.made.length,0);
});

test('namespace Module contains bad runtime/workspace config and reports diagnostics instead of rejecting Host load',async()=>{
  const errors=[];const f=fixture();f.ctx.logger={warn:(...args)=>errors.push(args)};
  await assert.doesNotReject(applyBridge(f.ctx,{workspace:'relative-not-allowed',desktopRuntimeRoot:'relative-runtime'}));
  assert.ok(errors.length>0);assert.equal(f.made.length,0);await f.bridge.dispose();
});

test('namespace Module unload during pipe startup awaits publication and removes only its descriptor',{skip:!process.env.DSH_DESKTOP_RUNTIME_ROOT},async t=>{
  const workspace=await mkdtemp(path.join(os.tmpdir(),'comfyart-startup-dispose-test-'));const f=fixture({workspace});let cleanup;
  t.after(async()=>{await f.bridge.dispose();await rm(workspace,{recursive:true,force:true});});
  f.ctx.effect=register=>{cleanup=register()();};
  await applyBridge(f.ctx,{workspace,desktopRuntimeRoot:process.env.DSH_DESKTOP_RUNTIME_ROOT,preset:'complete'});
  await cleanup;
  await assert.rejects(access(path.join(workspace,'.runtime','dsh-bridge.json')),{code:'ENOENT'});
  assert.equal(f.made.length,0);
});

test('Python Provider talks to the actual Windows/Unix pipe and descriptor without a model',{skip:!process.env.WORKBENCH_TEST_PYTHON},async t=>{
  const workspace=await mkdtemp(path.join(os.tmpdir(),'comfyart-cross-language-test-'));const f=fixture({workspace});
  f.ctx.llm.listModels=async()=>[{id:'original',name:'原生模型'}];
  const transport=await listenProjectBridge(f.bridge);
  t.after(async()=>{await transport.dispose();await f.bridge.dispose();await rm(workspace,{recursive:true,force:true});});
  const run=promisify(execFile);
  const script=new URL('../scripts/probe-native-bridge.py',import.meta.url);
  const {stdout}=await run(process.env.WORKBENCH_TEST_PYTHON,['-B',decodeURIComponent(script.pathname).replace(/^\/(.:[/\\])/,'$1'),'--descriptor',path.join(workspace,'.runtime','dsh-bridge.json'),'--models'],{encoding:'utf8',timeout:15000,env:{...process.env,PYTHONIOENCODING:'utf-8'}});
  const result=JSON.parse(stdout);
  assert.equal(result.ok,true);assert.equal(result.modelOptions[0].label,'原生模型');
  assert.equal(f.made.length,0);assert.equal(f.calls.some(row=>row[0]==='followup'),false);
  assert.deepEqual(Object.keys(transport.descriptor).sort(),['path','pid','pipe','preset','version','workspace']);
});

test('owner disposal releases its AgentHandle even when native cancel reports an error',async()=>{
  const f=fixture({manual:true});const running=f.bridge.handle(request('dispose-active'),()=>{});const agent=await f.nextStart();
  agent.cancel=()=>{throw new Error('native cancellation write failed');};
  let error;try{await f.bridge.dispose();}catch(value){error=value;}
  f.complete(agent.id);await running;
  assert.ok(f.calls.some(row=>row[0]==='dispose'&&row[1]===agent.id));
  assert.ok(error instanceof AggregateError);
});

test('MCP endpoint scope rejects mismatched chat, external URL and later binding changes',async()=>{
  const f=fixture();const mismatched=[],external=[],good=[],changed=[];
  await f.bridge.handle({...request('bad-chat'),mcpEndpoint:'http://127.0.0.1:8188/comfyart/mcp?bot_chat=OTHER'},event=>mismatched.push(event));
  await f.bridge.handle({...request('external'),mcpEndpoint:'http://example.com:8188/comfyart/mcp?project=P1'},event=>external.push(event));
  assert.equal(mismatched[0].code,'invalid_mcp_endpoint');assert.equal(external[0].code,'invalid_mcp_endpoint');assert.equal(f.made.length,0);
  await f.bridge.handle({...request('correct'),mcpEndpoint:'http://127.0.0.1:8188/comfyart/mcp?bot_chat=C1'},event=>good.push(event));
  await f.bridge.handle({...request('changed'),mcpEndpoint:'http://127.0.0.1:8188/comfyart/mcp?project=P1'},event=>changed.push(event));
  assert.equal(good.at(-1).error,undefined);assert.equal(changed[0].code,'mcp_binding_conflict');assert.equal(f.calls.filter(row=>row[0]==='followup').length,1);
  await f.bridge.dispose();
});

