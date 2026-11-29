import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm, access, readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { createProjectBridge, listenProjectBridge, loadNativeModules, apply as applyBridge } from './host.mjs';

function fixture({manual=false,workspace='E:/dsh/workspace/comfyart-workbench',registry,config={}}={}) {
  const calls = []; const made = []; const listeners = new Map();
  const completions=new Map(), starts=[],waiters=[];
  const nextStart=()=>starts.length?Promise.resolve(starts.shift()):new Promise(resolve=>waiters.push(resolve));
  const ctx = {
    workspaceRegistry:registry,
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
  const bridge=createProjectBridge(ctx,{workspace,preset:'complete',...config},native);
  return {bridge,calls,made,ctx,listeners,native,nextStart,complete:id=>completions.get(id)?.()};
}
const request=(id,projectId='P1',chatId='C1')=>({v:1,id,op:'send',projectId,chatId,input:'hello'});
const operation=(op,id=op,extra={})=>({v:1,id,op,projectId:'P1',chatId:'C1',...extra});
async function invoke(bridge,input){const events=[];await bridge.handle(input,event=>events.push(event));return events;}

test('real Cordis runtime installs and shares native MCP tools for a Desktop-first Agent',{skip:!process.env.DSH_DESKTOP_RUNTIME_ROOT,timeout:20000},async t=>{
  const require=createRequire(path.join(process.env.DSH_DESKTOP_RUNTIME_ROOT,'package.json'));
  const load=specifier=>import(pathToFileURL(require.resolve(specifier)).href);
  const [cordis,scopeModule,promptModule,toolsModule,native]=await Promise.all([load('@deepseek-ai/cordis'),load('@deepseek-ai/dsh-scope'),load('@deepseek-ai/dsh-system-prompt'),load('@deepseek-ai/dsh-tools'),loadNativeModules(process.env.DSH_DESKTOP_RUNTIME_ROOT)]);
  const rpc=[];const server=createServer(async(req,res)=>{
    if(req.method!=='POST'){res.writeHead(req.method==='DELETE'?200:405);res.end();return;}
    let body='';for await(const chunk of req)body+=chunk;
    const message=JSON.parse(body);rpc.push(message.method);
    if(message.id===undefined){res.writeHead(202);res.end();return;}
    let result;
    if(message.method==='initialize')result={protocolVersion:message.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'canvas-runtime-fixture',version:'1.0.0'}};
    else if(message.method==='tools/list')result={tools:[{name:'canvas_probe',description:'Synthetic canvas test tool',inputSchema:{type:'object',properties:{}}}]};
    else if(message.method==='tools/call')result={content:[{type:'text',text:'canvas runtime fixture'}]};
    else {res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({jsonrpc:'2.0',id:message.id,error:{code:-32601,message:'Not implemented in fixture'}}));return;}
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({jsonrpc:'2.0',id:message.id,result}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port,root=new cordis.Context();let scope,first,second;
  t.after(async()=>{await first?.dispose();await second?.dispose();await scope?.dispose();await root.fiber.dispose();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  await root.plugin(promptModule.default,{});await root.plugin(toolsModule.default,{});
  const f=fixture({registry:{archivedSessionIds:[]}});const id=(await invoke(f.bridge,operation('session_state','runtime-id')))[0].sessionId;await f.bridge.dispose();
  let enqueued=0;const agent={id,session:{header:{id,cwd:path.resolve('E:/dsh/workspace/comfyart-workbench'),agentPreset:'complete'}},status:'idle',model:{select(){}},followup(){assert.ok(root.tools.get('mcp__workbench__canvas_probe',agent),'native scoped MCP tool must be registered before enqueue');enqueued++;},whenIdle:async()=>{},cancel(){}};
  scope=scopeModule.createScope(root,agent);agent.ctx=scope.ctx;f.ctx.agents.get=value=>value===id?agent:undefined;
  f.ctx.agents.create=async()=>assert.fail('borrow must not create an Agent');f.ctx.agents.resume=async()=>assert.fail('borrow must not acquire a second writer');
  const config={workspace:'E:/dsh/workspace/comfyart-workbench',preset:'complete',mcpOrigins:[origin]};
  first=createProjectBridge(f.ctx,config,native);second=createProjectBridge(f.ctx,config,native);
  const mcpEndpoint=origin+'/comfyart/mcp?bot_chat=C1';
  const a=await invoke(first,{...request('runtime-first'),mcpEndpoint});assert.equal(a.at(-1).error,undefined);
  const b=await invoke(second,{...request('runtime-second'),mcpEndpoint});assert.equal(b.at(-1).error,undefined);
  assert.equal(enqueued,2);assert.equal(rpc.filter(method=>method==='initialize').length,1);assert.equal(rpc.filter(method=>method==='tools/list').length,1);
  assert.equal(f.calls.some(row=>row[0]==='mount'),false);assert.equal(root.tools.get('mcp__workbench__canvas_probe'),undefined);
  await first.dispose();assert.ok(root.tools.get('mcp__workbench__canvas_probe',agent));
  await second.dispose();assert.equal(root.tools.get('mcp__workbench__canvas_probe',agent),undefined);assert.notEqual(scope.ctx.fiber.uid,null,'borrower cleanup must leave the native Agent scope alive');
});

test('Desktop-first live Session receives scoped canvas MCP once without remounting its preset',async t=>{
  const f=fixture();const initial=await invoke(f.bridge,request('before-desktop-restart'));const token=initial.at(-1).resume_token,previous=f.made[0];await f.bridge.dispose();
  let activated=false,plugins=0;const desktopCtx={...previous.ctx,plugin:async(module,config)=>{plugins++;assert.equal(module,f.native.mcpClient);assert.equal(config.serverName,'workbench');await module.apply(desktopCtx,config);}};
  f.native.mcpClient={name:'canvas-live-fixture',apply:async()=>{activated=true;}};
  const desktopAgent={...previous,ctx:desktopCtx,followup(message){assert.equal(activated,true,'canvas MCP must be ready before enqueue');return previous.followup.call(this,message);}};
  f.ctx.agents.get=id=>id===desktopAgent.id?desktopAgent:undefined;f.ctx.agents.create=async()=>{assert.fail('live Session must not be recreated');};f.ctx.agents.resume=async()=>{assert.fail('live Session must not take another writer');};
  const mounts=f.calls.filter(row=>row[0]==='mount').length;
  const first=createProjectBridge(f.ctx,{workspace:'E:/dsh/workspace/comfyart-workbench',preset:'complete'},f.native),second=createProjectBridge(f.ctx,{workspace:'E:/dsh/workspace/comfyart-workbench',preset:'complete'},f.native);t.after(async()=>{await first.dispose();await second.dispose();});
  const a=await invoke(first,{...request('desktop-live-first'),resume_token:token});assert.equal(a.at(-1).error,undefined);assert.equal(plugins,1);
  const b=await invoke(second,{...request('desktop-live-second'),resume_token:token});assert.equal(b.at(-1).error,undefined);assert.equal(plugins,1);assert.equal(f.calls.filter(row=>row[0]==='mount').length,mounts);
  const disposals=f.calls.filter(row=>row[0]==='dispose').length;await first.dispose();await second.dispose();assert.equal(f.calls.filter(row=>row[0]==='dispose').length,disposals);
});

test('a create/session collision recovers by resume while a foreign writer never gets a second writer',async t=>{
  const f=fixture();f.ctx.sessions={get:()=>undefined};f.ctx.sessionPersistence={stat:async()=>undefined};
  const resumes=[];
  f.ctx.agents.create=async options=>{
    const agent={id:options.sessionId,session:{header:{cwd:options.meta.cwd,agentPreset:options.meta.agentPreset}},ctx:{on:()=>()=>{},plugin:async()=>{},get:()=>undefined},model:{select:()=>{}},followup(){},whenIdle:()=>Promise.resolve(),cancel(){}};
    resumes.push(agent);throw Object.assign(new Error('session already exists'),{name:'SessionAlreadyExistsError'});};
  f.ctx.agents.resume=async options=>{const agent=resumes.shift();await options.setup(agent.ctx,agent);return {agent,dispose:async()=>f.calls.push(['race-resume-dispose',agent.id])};};
  const raced=await invoke(f.bridge,request('created-elsewhere'));assert.equal(raced.at(-1).error,undefined);assert.equal(f.ctx.agents.get?.(raced[0].sessionId),undefined);
  const other=fixture();const known={header:{id:f.ctx.agents.get?f.ctx.agents.get()?.id:'comfyart-known',cwd:path.join(os.tmpdir(),'known-session-cwd'),agentPreset:'complete'}};other.ctx.agents.get=()=>undefined;other.ctx.sessionPersistence={stat:async()=>known};other.ctx.agents.resume=async()=>{throw Object.assign(new Error('owned'),{name:'SessionAlreadyOwnedError'});};
  const busy=await invoke(other.bridge,{...request('writer-busy'),resume_token:null});assert.equal(busy[0].code,'session_writer_busy');assert.equal(other.made.length,0);await other.bridge.dispose();
});

test('resume metadata with a malformed cwd is rejected on every passive and active operation',async t=>{
  const registry={archivedSessionIds:[]};const f=fixture({registry});t.after(()=>f.bridge.dispose());
  const original=await invoke(f.bridge,request('token-original'));
  const claims=JSON.parse(Buffer.from(original.at(-1).resume_token,'base64url').toString('utf8'));claims.cwd={path:'not-a-string'};
  const resume_token=Buffer.from(JSON.stringify(claims)).toString('base64url');
  for(const op of ['session_state','session_history','skills','send']){
    const result=await invoke(f.bridge,{...request('malformed-'+op),op,resume_token});assert.equal(result[0].code,'invalid_resume_token');
  }
  assert.equal(f.calls.filter(row=>row[0]==='followup').length,1);
});

test('an archive arriving during asynchronous setup still blocks Skills admission',async t=>{
  const registry={archivedSessionIds:[]};const f=fixture({registry});t.after(()=>f.bridge.dispose());
  const id=(await invoke(f.bridge,operation('session_state','race-id')))[0].sessionId;
  f.ctx.agentPresets.resolve=async()=>{registry.archivedSessionIds.push(id);return {id:'complete'};};
  const events=await invoke(f.bridge,operation('skills','raced-skills'));
  assert.equal(events[0].code,'session_archived');
});

test('missing native capabilities are explicit and teardown never archives implicitly',async()=>{
  const missing=fixture();
  assert.equal((await invoke(missing.bridge,operation('session_state')))[0].code,'archive_unavailable');
  assert.equal((await invoke(missing.bridge,operation('archive')))[0].code,'archive_unavailable');
  assert.equal((await invoke(missing.bridge,{...request('missing-workspace'),workspacePath:'E:/dsh/workspace/selected'}))[0].code,'workspace_unavailable');
  const hello=(await invoke(missing.bridge,{v:1,id:'missing-capabilities',op:'hello'}))[0];assert.equal(hello.capabilities.workspaces,false);assert.equal(hello.capabilities.sessionState,false);assert.equal(hello.capabilities.sessionHistory,false);await missing.bridge.dispose();
  const archives=[];const f=fixture({registry:{archivedSessionIds:[],archiveSession:async id=>archives.push(id)},config:{archiveOnClose:true}});
  assert.equal((await invoke(f.bridge,operation('session_history')))[0].code,'history_unavailable');
  await invoke(f.bridge,request('teardown-preserves-visible'));await f.bridge.dispose();assert.deepEqual(archives,[]);
});

test('real Cordis optional history follows provider availability without hard dependencies',{skip:!process.env.DSH_DESKTOP_RUNTIME_ROOT,timeout:10000},async t=>{
  const require=createRequire(path.join(process.env.DSH_DESKTOP_RUNTIME_ROOT,'package.json'));
  const {Context}=await import(pathToFileURL(require.resolve('@deepseek-ai/cordis')).href);
  const root=new Context(),f=fixture({registry:{archivedSessionIds:[]}});let bridge,consumer,queryProvider,disposed=0;
  t.after(async()=>{await bridge?.dispose();await f.bridge.dispose();await root.fiber.dispose();});
  await root.plugin({name:'history-required-fixture',apply(ctx){
    for(const key of ['agents','agentPresets','agentDefaultModel','llm','workspaceRegistry'])ctx.provide(key,f.ctx[key]);
  }});
  await root.plugin({name:'history-optional-consumer',inject:['agents','agentPresets','agentDefaultModel','llm','workspaceRegistry'],apply(ctx){
    consumer=ctx;bridge=createProjectBridge(ctx,{workspace:'E:/dsh/workspace/comfyart-workbench'},f.native);
  }});
  const hello=async id=>(await invoke(bridge,{v:1,id,op:'hello'}))[0];
  assert.equal((await hello('query-absent')).capabilities.sessionHistory,false);
  const provideQuery=async text=>queryProvider=await root.plugin({name:'history-query-fixture',apply(ctx){
    ctx.provide('sessions',{get:()=>undefined});ctx.provide('sessionPersistence',{stat:async()=>undefined});
    ctx.provide('sessionQuery',{observeSession:async id=>({header:{id},events:[{seq:0,surfaceOp:'append',type:'assistant/message',data:{message:{content:[{type:'text',text}]}}}],cursor:0,[Symbol.dispose](){disposed++;}})});
  }});
  await provideQuery('first native answer');
  for(const key of ['sessionQuery','sessions','sessionPersistence']){
    assert.throws(()=>consumer[key],/without inject/,'real sibling providers must exercise the dynamic injection guard');
    assert.ok(consumer.get(key),'Cordis public get must expose each available optional provider');
  }
  assert.equal((await hello('query-present')).capabilities.sessionHistory,true);
  const first=(await invoke(bridge,operation('session_history','runtime-first-history')))[0];
  assert.equal(first.event,'session_history');assert.deepEqual(first.messages.map(row=>row.text),['first native answer']);assert.equal(disposed,1);
  await queryProvider.dispose();
  assert.equal((await hello('query-removed')).capabilities.sessionHistory,false);
  assert.equal((await invoke(bridge,operation('session_history','runtime-missing-history')))[0].code,'history_unavailable');
  await provideQuery('replacement native answer');
  assert.equal((await hello('query-replaced')).capabilities.sessionHistory,true);
  const second=(await invoke(bridge,operation('session_history','runtime-second-history')))[0];
  assert.deepEqual(second.messages.map(row=>row.text),['replacement native answer']);assert.equal(disposed,2);assert.equal(f.made.length,0);
});

test('native human transcript omits model-only surface replacement summaries',async t=>{
  const f=fixture({registry:{archivedSessionIds:[]}});t.after(()=>f.bridge.dispose());const id=(await invoke(f.bridge,operation('session_state','surface-id')))[0].sessionId;
  const message=(seq,type,text,surfaceOp)=>({seq,time:1700000000000+seq,type,surfaceOp,data:{message:{content:[{type:'text',text}]}}});
  const events=[message(0,'user/message','human input','append'),message(1,'assistant/message','human reply','append'),message(2,'user/message','INTERNAL SUMMARY',{op:'replace',startSeq:0,endSeq:1})];
  f.ctx.sessionQuery={observeSession:async()=>({header:{id,cwd:'E:/dsh/workspace/comfyart-workbench'},events,cursor:2,[Symbol.dispose](){}})};
  const history=(await invoke(f.bridge,operation('session_history','human-surface')))[0];
  assert.deepEqual(history.messages.map(row=>row.text),['human input','human reply']);assert.equal(JSON.stringify(history).includes('INTERNAL SUMMARY'),false);assert.equal(history.hasMore,false);
});

test('native history is bounded, sequenced, passive and excludes non-message data',async t=>{
  const registry={archivedSessionIds:[]};const f=fixture({registry});t.after(()=>f.bridge.dispose());
  const id=(await invoke(f.bridge,operation('session_state','history-id')))[0].sessionId;registry.archivedSessionIds.push(id);
  const entry=(seq,type,text,extra={})=>({seq,time:1700000000000+seq,type,surfaceOp:'append',data:{message:{content:[{type:'text',text}]},...extra}});
  const events=[entry(0,'system/message','SYSTEM SECRET'),entry(1,'user/message','first user'),entry(2,'assistant/message','first answer'),entry(3,'tool/result','TOOL SECRET'),entry(4,'user/message','second user'),entry(5,'assistant/message','second answer',{message:{content:[{type:'reasoning',text:'REASONING SECRET'},{type:'text',text:'second answer'}]}}),{seq:6,time:1700000000006,type:'session/title',data:{title:'Native title'}}];
  let disposed=0,reads=0;f.ctx.sessionQuery={observeSession:async value=>{reads++;assert.equal(value,id);return {header:{id,cwd:'E:/dsh/workspace/old-cwd'},events,cursor:6,projections:{values:{title:'Native title'}},[Symbol.dispose](){disposed++;}};}};
  const history=(await invoke(f.bridge,operation('session_history','history',{maxMessages:2})))[0];
  assert.equal(history.event,'session_history');assert.equal(history.sessionId,id);assert.equal(history.title,'Native title');assert.equal(history.archived,true);
  assert.deepEqual(history.messages.map(row=>[row.id,row.role,row.text]),[[id+':4','user','second user'],[id+':5','assistant','second answer']]);
  assert.equal(history.hasMore,true);assert.equal(history.limited,true);assert.equal(history.cursor,6);assert.equal(history.nextBeforeSeq,4);
  assert.equal(JSON.stringify(history).includes('SECRET'),false);assert.equal(disposed,1);assert.equal(f.made.length,0);assert.deepEqual(registry.archivedSessionIds,[id]);
  const older=(await invoke(f.bridge,operation('session_history','older',{maxMessages:2,beforeSeq:4})))[0];assert.deepEqual(older.messages.map(row=>row.text),['first user','first answer']);assert.equal(older.hasMore,false);
  const invalid=(await invoke(f.bridge,operation('session_history','invalid-limit',{maxMessages:201})))[0];assert.equal(invalid.code,'invalid_request');assert.equal(reads,2);
  const token=(await invoke(f.bridge,operation('session_history','invalid-scope',{resume_token:'e30'})))[0];assert.equal(token.code,'invalid_resume_token');assert.equal(reads,2);
  assert.equal((await invoke(f.bridge,{v:1,id:'history-capability',op:'hello'}))[0].capabilities.sessionHistory,true);
});

test('MCP origins explicitly admit independent ports and configured endpoint paths only',async t=>{
  const f=fixture({config:{mcpOrigins:['http://127.0.0.1:8190','http://127.0.0.1:8191/custom/mcp']}});t.after(()=>f.bridge.dispose());
  const allowed=await invoke(f.bridge,{...request('independent-port'),mcpEndpoint:'http://127.0.0.1:8190/comfyart/mcp?bot_chat=C1'});
  assert.equal(allowed.at(-1).error,undefined);assert.equal(f.calls.find(row=>row[0]==='plugin')[1].url,'http://127.0.0.1:8190/comfyart/mcp?bot_chat=C1');
  const custom=await invoke(f.bridge,{...request('custom-path','P2','C2'),mcpEndpoint:'http://127.0.0.1:8191/custom/mcp?bot_chat=C2'});assert.equal(custom.at(-1).error,undefined);
  for(const [suffix,url] of [['wrong-port','http://127.0.0.1:8192/comfyart/mcp?project=P3'],['wrong-path','http://127.0.0.1:8190/other?project=P3'],['wrong-origin','http://example.com:8190/comfyart/mcp?project=P3'],['duplicate','http://127.0.0.1:8190/comfyart/mcp?project=P3&project=P3']]){
    assert.equal((await invoke(f.bridge,{...request(suffix,'P3','C3'),mcpEndpoint:url}))[0].code,'invalid_mcp_endpoint');
  }
});

test('persisted identity resumes its original cwd and live reuse never takes a second writer',async t=>{
  const f=fixture();const first=await invoke(f.bridge,request('original-before-restart'));const id=first[0].sessionId,agent=f.made[0],cwd=agent.session.header.cwd;await f.bridge.dispose();
  const registrations=[],attached=[];f.ctx.workspaceRegistry={archivedSessionIds:[],create:async(dir,title)=>{registrations.push([dir,title]);return {id:'legacy-workspace',path:dir,attachSession:async value=>attached.push(value)};}};
  f.ctx.sessions={get:()=>undefined};f.ctx.sessionPersistence={stat:async value=>{assert.equal(value,id);return {header:{...agent.session.header,id}};}};
  f.ctx.agents.get=()=>undefined;f.ctx.agents.create=async()=>{throw Object.assign(new Error('duplicate id'),{name:'SessionAlreadyExistsError'});};
  let resumes=0;f.ctx.agents.resume=async options=>{resumes++;assert.equal(options.resumeSessionId,id);assert.equal(options.meta,undefined);await options.setup(agent.ctx,agent);return {agent,dispose:async()=>f.calls.push(['resumed-owner-dispose',id])};};
  const recovered=createProjectBridge(f.ctx,{workspace:'E:/dsh/workspace/comfyart-workbench',preset:'complete',sessionCwd:'E:/dsh/workspace/changed-new-default'},f.native);t.after(()=>recovered.dispose());
  const restored=await invoke(recovered,{...request('recovered-without-token'),workspacePath:'E:/dsh/workspace/selected-elsewhere',workspaceName:'New selection'});
  assert.equal(restored.at(-1).error,undefined);assert.equal(restored[0].sessionId,id);assert.equal(resumes,1);
  assert.deepEqual(registrations,[[cwd,undefined]]);assert.deepEqual(attached,[id]);assert.equal(agent.session.header.cwd,cwd);
  f.ctx.agents.get=value=>value===id?agent:undefined;const beforeMounts=f.calls.filter(row=>row[0]==='mount').length;
  const borrowed=createProjectBridge(f.ctx,{workspace:'E:/dsh/workspace/comfyart-workbench',preset:'complete'},f.native);
  const result=await invoke(borrowed,{...request('borrow-live'),resume_token:restored.at(-1).resume_token});
  assert.equal(result.at(-1).error,undefined);assert.equal(resumes,1);assert.equal(f.calls.filter(row=>row[0]==='mount').length,beforeMounts);
  await borrowed.dispose();assert.equal(f.calls.filter(row=>row[0]==='resumed-owner-dispose').length,0);
  await recovered.dispose();assert.equal(f.calls.filter(row=>row[0]==='resumed-owner-dispose').length,1);
});

test('selected workspace registers its canonical cwd and attaches the native Session',async t=>{
  const cwd=await mkdtemp(path.join(os.tmpdir(),'comfyart-selected-workspace-'));t.after(()=>rm(cwd,{recursive:true,force:true}));
  const registrations=[],attached=[];const ws={id:'workspace-selected',path:cwd,title:'DSH selected',attachSession:async id=>attached.push(id)};
  const registry={archivedSessionIds:[],create:async(dir,title)=>{registrations.push([dir,title]);return ws;}};
  const f=fixture({registry});t.after(()=>f.bridge.dispose());
  const events=await invoke(f.bridge,{...request('selected-workspace'),workspacePath:cwd,workspaceName:'Chosen title'});
  assert.equal(events.at(-1).error,undefined);
  assert.deepEqual(registrations,[[cwd,'Chosen title']]);assert.deepEqual(attached,[events[0].sessionId]);
  assert.equal(f.calls.find(row=>row[0]==='create')[1].meta.cwd,cwd);
  let skillsCwd;f.ctx.agentPresets.serviceFor=()=>({list:async options=>{skillsCwd=options.cwd;return [];}});
  await invoke(f.bridge,operation('skills','selected-skills'));assert.equal(skillsCwd,cwd);
  const hello=(await invoke(f.bridge,{v:1,id:'v2',op:'hello'}))[0];
  assert.equal(hello.capabilities.version,'bridge-v2');assert.equal(hello.capabilities.workspaces,true);assert.equal(hello.capabilities.sessionState,true);
});

test('archive is explicit and passive state plus Skills never restore a Session',async t=>{
  const changes=[];const registry={archivedSessionIds:[],archiveSession:async(id,options)=>{changes.push(['archive',id,options]);registry.archivedSessionIds.push(id);},unarchiveSession:async id=>{changes.push(['unarchive',id]);registry.archivedSessionIds=registry.archivedSessionIds.filter(value=>value!==id);}};
  const f=fixture({registry});t.after(()=>f.bridge.dispose());
  const state=(await invoke(f.bridge,operation('session_state')))[0];
  assert.equal(state.event,'session_state');assert.equal(state.archived,false);assert.equal(f.made.length,0);
  registry.archivedSessionIds.push(state.sessionId);
  assert.equal((await invoke(f.bridge,request('archived-send')))[0].code,'session_archived');
  assert.equal((await invoke(f.bridge,operation('skills')))[0].code,'session_archived');
  assert.equal((await invoke(f.bridge,operation('session_state','still-archived')))[0].archived,true);
  assert.deepEqual(changes,[]);assert.equal(f.made.length,0);
  assert.equal((await invoke(f.bridge,operation('unarchive')))[0].archived,false);
  await invoke(f.bridge,request('restored-send'));assert.equal(f.made.length,1);
  assert.equal((await invoke(f.bridge,operation('archive')))[0].archived,true);
  assert.equal((await invoke(f.bridge,request('second-archived-send')))[0].code,'session_archived');
  assert.equal(changes.filter(row=>row[0]==='unarchive').length,1);
});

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

