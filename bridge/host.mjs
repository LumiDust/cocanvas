/** In-process Cordis Module. No Web authentication or second DSH process. */
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { mkdir, writeFile, rename, readFile, unlink, chmod } from 'node:fs/promises';

export const name = 'comfyart-workbench-bridge';
export const inject = ['agents', 'agentPresets', 'agentDefaultModel', 'llm'];
export const VERSION = 1;
const MAX_REQUESTS = 4096;
const MAX_JOURNAL_BYTES = 8 * 1024 * 1024;
/** Share one bridge-owned MCP child Fiber per native Agent scope, never the Agent itself. */
const scopedMcpBindings = new WeakMap();
async function acquireScopedMcp(agentCtx, native, endpoint) {
  const key=native.scopeOf?.(agentCtx) ?? agentCtx;
  let entry=scopedMcpBindings.get(key);
  if(entry?.closing){await entry.closing;return acquireScopedMcp(agentCtx,native,endpoint);}
  if(entry && entry.endpoint!==endpoint) fail('mcp_binding_conflict','This native Agent already has a different scoped canvas MCP binding');
  if(!entry){
    entry={endpoint,refs:0};scopedMcpBindings.set(key,entry);
    entry.ready=Promise.resolve().then(async()=>{
      entry.fiber=agentCtx.plugin(native.mcpClient,{transport:'streamable-http',serverName:'workbench',url:endpoint,headers:{},failOnStartupError:true,startupTimeoutMs:15000,toolCallTimeoutMs:60000,closeTimeoutMs:5000,expandTemplates:false,reconnect:{enabled:true,initialDelayMs:500,maxDelayMs:10000,maxAttempts:100}});
      await entry.fiber;
    });
  }
  entry.refs++;
  let released=false;
  const release=async()=>{
    if(released)return;released=true;
    if(--entry.refs!==0)return;
    entry.closing=(async()=>{
      try{await entry.ready;}catch{/* Failed startup still owns a child Fiber to unwind. */}
      await entry.fiber?.dispose?.();
      if(scopedMcpBindings.get(key)===entry)scopedMcpBindings.delete(key);
    })();
    await entry.closing;
  };
  try{await entry.ready;return release;}catch(error){await release();throw error;}
}

const hash = value => createHash('sha256').update(value).digest('hex');
const normalizedPath = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
const scopeKey = request => JSON.stringify([request.projectId, request.chatId]);

class BridgeError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const fail = (code, message) => { throw new BridgeError(code, message); };
const errorFields = error => ({code:error instanceof BridgeError ? error.code : 'native_error',
  message:error instanceof BridgeError ? error.message : 'Native DSH operation failed; inspect the Host diagnostic.'});
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  return value;
}
function requiredString(value, field) {
  if (typeof value !== 'string' || !value.trim() || value.length > 512) fail('invalid_request', `${field} must be a nonempty string of at most 512 characters`);
  return value;
}
function validateRequest(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request) || request.v !== VERSION) fail('invalid_request', 'Expected JSONL protocol v1');
  requiredString(request.id, 'id');
  if (!['hello','status','models','skills','send','cancel','session_state','session_history','archive','unarchive'].includes(request.op)) fail('invalid_request', 'Unknown operation');
  if (['send','skills','cancel','session_state','session_history','archive','unarchive'].includes(request.op)) {requiredString(request.projectId, 'projectId'); requiredString(request.chatId, 'chatId');}
  if (request.op==='session_history') {
    if(request.maxMessages!==undefined && (!Number.isSafeInteger(request.maxMessages) || request.maxMessages<1 || request.maxMessages>200)) fail('invalid_request','maxMessages must be an integer from 1 to 200');
    if(request.beforeSeq!==undefined && (!Number.isSafeInteger(request.beforeSeq) || request.beforeSeq<0)) fail('invalid_request','beforeSeq must be a nonnegative integer');
  }
  if (request.workspacePath !== undefined) { requiredString(request.workspacePath, 'workspacePath'); if (!path.isAbsolute(request.workspacePath)) fail('invalid_workspace','workspacePath must be absolute'); }
  if (request.workspaceName !== undefined) requiredString(request.workspaceName, 'workspaceName');
  if (request.op === 'send' && (typeof request.input !== 'string' || !request.input.trim())) fail('invalid_request', 'input must be nonempty text');
}
export function projectMcpEndpoint(request, config={}) {
  const fallback = `http://127.0.0.1:8188/comfyart/mcp?project=${encodeURIComponent(request.projectId)}`;
  let url;
  try { url = new URL(request.mcpEndpoint || fallback); } catch { fail('invalid_mcp_endpoint', 'Invalid project MCP URL'); }
  if (config.mcpOrigins !== undefined && !Array.isArray(config.mcpOrigins)) fail('invalid_config','mcpOrigins must be an array of explicit local origins or endpoint URLs');
  const allowed=['http://127.0.0.1:8188',...(config.mcpOrigins??[])].map(value=>{
    let target;try{target=new URL(value);}catch{fail('invalid_config','Invalid configured MCP origin');}
    if (target.protocol!=='http:' || !['127.0.0.1','localhost','[::1]'].includes(target.hostname) || target.username || target.password || target.search || target.hash) fail('invalid_config','Configured MCP origins must be local HTTP origins or endpoint URLs');
    return {origin:target.origin,pathname:target.pathname==='/'?'/comfyart/mcp':target.pathname};
  });
  if (url.username || url.password || url.hash || !allowed.some(target=>url.origin===target.origin && url.pathname===target.pathname)) fail('invalid_mcp_endpoint', 'Project MCP must use an explicitly configured local ComfyArt endpoint');
  for (const key of url.searchParams.keys()) if (!['project','bot_chat'].includes(key) || url.searchParams.getAll(key).length !== 1) fail('invalid_mcp_endpoint', 'Unexpected or duplicate MCP query key');
  const project = url.searchParams.get('project'), chat = url.searchParams.get('bot_chat');
  if ((!project && !chat) || (project !== null && project !== request.projectId) || (chat !== null && chat !== request.chatId)) fail('invalid_mcp_endpoint', 'Project MCP scope does not match projectId/chatId');
  return url.href;
}

/** Load only official exported modules from the configured Desktop installation. */
export async function loadNativeModules(desktopRuntimeRoot) {
  requiredString(desktopRuntimeRoot, 'desktopRuntimeRoot');
  if (!path.isAbsolute(desktopRuntimeRoot)) fail('invalid_config', 'desktopRuntimeRoot must be absolute');
  const require = createRequire(path.join(path.resolve(desktopRuntimeRoot), 'package.json'));
  const load = specifier => import(pathToFileURL(require.resolve(specifier)).href);
  const [agent, llm, mcpClient, scope] = await Promise.all([load('@deepseek-ai/dsh-agent'), load('@deepseek-ai/dsh-llm'), load('@deepseek-ai/dsh-mcp-client'), load('@deepseek-ai/dsh-scope')]);
  if (typeof agent.installModelSelection !== 'function' || typeof llm.createUserMessage !== 'function' || typeof mcpClient.apply !== 'function') fail('runtime_interface_missing', 'Installed DSH does not expose the required public Interface');
  return {installModelSelection:agent.installModelSelection, createUserMessage:llm.createUserMessage, mcpClient,scopeOf:scope.scopeOf};
}

/** Small public seam shared by the Cordis plugin, pipe adapter and mock-backed tests. */
export function createProjectBridge(ctx, config, native) {
  requiredString(config.workspace, 'workspace');
  if (!path.isAbsolute(config.workspace)) fail('invalid_config', 'workspace must be absolute');
  const workspace = path.resolve(config.workspace);
  // Canvas chats get their own working directory so they group apart from project sessions.
  const sessionCwd = config.sessionCwd ? path.resolve(String(config.sessionCwd)) : path.join(workspace, '.workbench-sessions');
  let registry;
  try { registry = ctx.workspaceRegistry; } catch { registry = undefined; }
  if (registry === undefined) {
    try { ctx.inject?.(['workspaceRegistry'], scope => { registry = scope.workspaceRegistry; }); } catch { /* Optional service. */ }
  }
  const optionalService = key => {
    // Cordis property reads require inject; its public get supports optional lookup.
    try { const service=ctx.get?.(key); if(service!=null)return service; } catch { /* Try plain-context compatibility below. */ }
    try { return ctx[key]; } catch { return undefined; }
  };
  const namespace = hash(`${os.userInfo().username}\0${os.homedir()}\0${normalizedPath(workspace)}`).slice(0,24);
  const slots = new Map(), requests = new Map();
  const lifetime = new AbortController();
  let closed = false, disposing;
  const emitSafe = (emit, event) => {try {emit(event);} catch {/* A disconnected observer never owns native work. */}};
  const frame = (id, event, fields={}) => ({v:VERSION,id,event,...fields});
  const emitRecord = (record, event, fields={}) => {
    const output = frame(record.request.id,event,{seq:record.seq++,...fields});
    const bytes = Buffer.byteLength(JSON.stringify(output));
    if (record.journalBytes + bytes <= MAX_JOURNAL_BYTES && record.replayable) {record.journal.push(output); record.journalBytes += bytes;}
    else {record.replayable = false; record.journal = []; record.journalBytes = 0;}
    for (const emit of record.observers) emitSafe(emit,output);
    return output;
  };
  const sessionIdFor = request => `comfyart-${hash(`${namespace}\0${scopeKey(request)}`).slice(0,40)}`;
  function claimsFor(request) {
    if (!request.resume_token) return undefined;
    let claims;
    try {claims=JSON.parse(Buffer.from(request.resume_token,'base64url').toString('utf8'));} catch {fail('invalid_resume_token','Malformed resume token');}
    if (!claims || typeof claims!=='object' || Array.isArray(claims) || claims.v!==VERSION || claims.namespace!==namespace || claims.projectId!==request.projectId || claims.chatId!==request.chatId || claims.sessionId!==sessionIdFor(request) || typeof claims.preset!=='string') fail('invalid_resume_token','Resume token belongs to a different project, chat or workspace');
    if ((claims.cwd!==undefined && (typeof claims.cwd!=='string' || !path.isAbsolute(claims.cwd))) || (claims.mcpEndpoint!==undefined && typeof claims.mcpEndpoint!=='string')) fail('invalid_resume_token','Resume metadata has invalid path or endpoint fields');
    if (config.preset && config.preset !== claims.preset) fail('resume_preset_conflict','Configured preset differs from the persisted project preset');
    return claims;
  }
  function archiveRegistry() {
    if (!registry || !Array.isArray(registry.archivedSessionIds)) fail('archive_unavailable','The Host exposes no active Workspace archive registry');
    return registry;
  }
  function assertAvailable(sessionId) {
    if (Array.isArray(registry?.archivedSessionIds) && registry.archivedSessionIds.includes(sessionId)) fail('session_archived','Restore this Session explicitly before sending or reading Skills');
  }
  function tokenFor(slot) {
    return Buffer.from(JSON.stringify({v:VERSION,namespace,projectId:slot.projectId,chatId:slot.chatId,sessionId:slot.handle.agent.id,preset:slot.preset,cwd:slot.cwd,mcpEndpoint:slot.mcpEndpoint})).toString('base64url');
  }
  function finish(record, extra={}) {
    if (record.finished) return;
    record.finished=true; record.active=false;
    emitRecord(record,'done',{sessionId:record.slot?.handle.agent.id,resume_token:record.slot ? tokenFor(record.slot) : undefined,usage:record.usage,aborted:record.cancelled,...extra});
    record.observers.clear(); record.resolve();
  }
  function observe(slot, agentCtx, agent) {
    const stops=[];
    const on=(...args)=>{const stop=agentCtx.on(...args);if(typeof stop==='function')stops.push(stop);};
    slot.stopObservation=()=>{for(const stop of stops.splice(0))stop();};
    on('agent/assistant-stream', ({agent:subject,frame:stream}) => {
      const record=slot.active; if (subject!==agent || !record || record.finished) return;
      const key=`${stream.attemptId}:${stream.revision}`;
      if (stream.type==='start') {record.attempts.set(key,{turn:stream.turn,step:stream.step,index:-1}); return;}
      if (stream.type!=='chunk') return;
      const attempt=record.attempts.get(key); if (!attempt || stream.index<=attempt.index) return;
      attempt.index=stream.index; const chunk=stream.chunk;
      if (chunk.type==='text-delta' || chunk.type==='reasoning-delta') {
        const channel=chunk.type==='text-delta'?'text':'thinking';
        record.streamed.add(`${attempt.turn}:${attempt.step}:${channel}`);
        emitRecord(record,'text_delta',{text:chunk.text,channel,attemptId:stream.attemptId,revision:stream.revision,index:stream.index});
      }
    });
    on('agent/error', ({agent:subject}) => {const record=slot.active; if(subject===agent && record && !record.finished){record.failed=true;emitRecord(record,'error',{code:'native_turn_error',message:'Native DSH Agent reported a turn error.'});}});
    on('session/event',(session,event)=>{
      const record=slot.active; if(session!==agent.session || !record || record.finished) return;
      const data=event.data;
      if(event.type==='assistant/message') {
        for(const part of data.message.content ?? []) {
          const channel=part.type==='text'?'text':part.type==='reasoning'?'thinking':null;
          if(channel && !record.streamed.has(`${data.turn}:${data.step}:${channel}`)) emitRecord(record,'text_delta',{text:part.text,channel});
        }
        if(data.usage) for(const [key,value] of Object.entries(data.usage)) if(typeof value==='number' && Number.isFinite(value)) record.usage[key]=(record.usage[key]??0)+value;
      } else if(event.type==='tool/call') {
        record.tools.set(data.callId,data.name); let input;try{input=JSON.parse(data.arguments);}catch{input={raw:data.arguments};}
        emitRecord(record,'tool_start',{callId:data.callId,name:data.name,input});
      } else if(event.type==='tool/result') {
        const message=data.message;const callId=message.toolCallId;
        emitRecord(record,'tool_result',{callId,name:record.tools.get(callId)??'',text:(message.content??[]).filter(part=>part.type==='text').map(part=>part.text).join('\n'),is_error:message.isError===true});
      } else if(event.type==='turn/end') {if(data.reason?.kind==='aborted')record.cancelled=true; if(data.reason?.kind==='error')record.failed=true;}
      // Deliberately never forward system/message, request/header, or arbitrary Session events.
    });
  }
  async function releaseSlot(slot) {
    slot.stopObservation?.();
    try {await slot.releaseMcp?.();} finally {if (slot.owned) await slot.handle.dispose();}
  }
  async function createSlot(request, claims) {
    const id=claims?.sessionId ?? sessionIdFor(request);
    assertAvailable(id);
    const live=ctx.agents.get?.(id);
    const attached=live?.session ?? optionalService('sessions')?.get(id);
    const persistence=optionalService('sessionPersistence');
    const header=attached?.header ?? (await persistence?.stat(id))?.header;
    const existing=!!header || !!claims;
    let selected;
    if (!existing && request.workspacePath !== undefined) {
      if (typeof registry?.create !== 'function') fail('workspace_unavailable','The Host exposes no active Workspace registry');
      selected=await registry.create(request.workspacePath,request.workspaceName);
      if (!selected || typeof selected.path!=='string' || typeof selected.attachSession!=='function') fail('workspace_unavailable','The Host Workspace interface is incomplete');
    }
    const cwd=header?.cwd ?? claims?.cwd ?? selected?.path ?? sessionCwd;
    const resolved=await ctx.agentPresets.resolve(claims?.preset ?? header?.agentPreset ?? config.preset);
    assertAvailable(id);
    if(resolved.broken) fail('preset_invalid','Selected native Agent preset is not active');
    const endpoint=projectMcpEndpoint({...request,mcpEndpoint:request.mcpEndpoint || claims?.mcpEndpoint},config);
    const slot={projectId:request.projectId,chatId:request.chatId,preset:resolved.id,mcpEndpoint:endpoint,sessionId:id,active:undefined,tail:Promise.resolve(),owned:true};
    const validate=agent=>{
      const stored=agent.session.header;
      if (agent.id!==id || typeof stored.cwd!=='string' || !path.isAbsolute(stored.cwd)
        || (header?.cwd && normalizedPath(stored.cwd)!==normalizedPath(header.cwd))
        || (claims?.cwd && normalizedPath(stored.cwd)!==normalizedPath(claims.cwd))
        || (ctx.agentPresets.presetForSession?.(agent.session)??stored.agentPreset)!==resolved.id)
        fail('resume_scope_conflict','Persisted Session does not match this project composition');
      slot.cwd=stored.cwd;
    };
    const defaults=ctx.agentDefaultModel;
    const agentOptions={get provider(){return defaults.currentSelection().provider;},get model(){return defaults.currentSelection().model;},get reasoningEffort(){return defaults.currentSelection().reasoningEffort;}};
    const setup=async(agentCtx,agent)=>{
      validate(agent);
      native.installModelSelection(agentCtx);
      await ctx.agentPresets.mount(agentCtx,resolved.id);
      slot.releaseMcp=await acquireScopedMcp(agentCtx,native,endpoint);
      observe(slot,agentCtx,agent);
    };
    const borrow=async agent=>{validate(agent);slot.owned=false;slot.handle={agent};slot.releaseMcp=await acquireScopedMcp(agent.ctx,native,endpoint);observe(slot,agent.ctx,agent);};
    const options={agentOptions,setup,signal:lifetime.signal};
    const resume=async()=>{
      if(typeof ctx.agents.resume!=='function') fail('resume_unavailable','The Host exposes no native Session resume factory');
      return await ctx.agents.resume({...options,resumeSessionId:id});
    };
    try {
      if(live) await borrow(live);
      else if(existing) slot.handle=await resume();
      else {
        if (!selected) await mkdir(cwd,{recursive:true});
        try {slot.handle=await ctx.agents.create({...options,sessionId:id,meta:{cwd,agentPreset:resolved.id}});}
        catch(error){
          if(slot.releaseMcp){await slot.releaseMcp();slot.releaseMcp=undefined;slot.stopObservation?.();}
          const raced=ctx.agents.get?.(id);
          if(raced) await borrow(raced);
          else if(error?.name==='SessionAlreadyExistsError') slot.handle=await resume();
          else throw error;
        }
      }
    } catch(error) {
      const raced=ctx.agents.get?.(id);
      if(error?.name==='SessionAlreadyOwnedError' && raced) await borrow(raced);
      else if(error?.name==='SessionAlreadyOwnedError') fail('session_writer_busy','This Session already has a native writer; retry after it becomes available');
      else {if(slot.releaseMcp){await slot.releaseMcp();slot.releaseMcp=undefined;slot.stopObservation?.();}throw error;}
    }
    slot.cwd=slot.handle.agent.session.header.cwd;
    if (typeof registry?.create==='function') {
      try {
        if (!selected || normalizedPath(selected.path)!==normalizedPath(slot.cwd)) selected=await registry.create(slot.cwd);
        if(typeof selected?.attachSession!=='function') fail('workspace_unavailable','The Host Workspace interface is incomplete');
        await selected.attachSession(id);slot.workspaceId=selected.id;
      } catch(error){await releaseSlot(slot);if(error instanceof BridgeError)throw error;fail('workspace_attach_failed','Native Session '+id+' could not attach to its Workspace');}
    }
    if(closed){await releaseSlot(slot);fail('bridge_closed','Bridge was disposed during Agent creation');}
    return slot;
  }
  async function getSlot(request) {
    const claims=claimsFor(request),key=scopeKey(request);
    assertAvailable(claims?.sessionId ?? sessionIdFor(request));
    let pending=slots.get(key);
    if(!pending) {pending=createSlot(request,claims);slots.set(key,pending);pending.catch(()=>{if(slots.get(key)===pending)slots.delete(key);});}
    const slot=await pending;
    assertAvailable(slot.sessionId);
    if(request.mcpEndpoint && projectMcpEndpoint(request,config)!==slot.mcpEndpoint) fail('mcp_binding_conflict','This chat already has a different scoped MCP binding');
    if(claims && (claims.sessionId!==slot.handle.agent.id || claims.preset!==slot.preset))fail('invalid_resume_token','Resume token does not match the owned Agent');
    return slot;
  }
  async function selectModel(agent, value) {
    if(!value) return;let selection=value;
    if(typeof value==='string'){try{const [provider,model]=JSON.parse(value);selection={provider,model};}catch{fail('model_unavailable','Expected a native model selection');}}
    if(!selection || typeof selection.provider!=='string' || typeof selection.model!=='string')fail('model_unavailable','Expected provider and model');
    if(!ctx.llm.listProviders().some(row=>row.id===selection.provider) || !(await ctx.llm.listModels(selection.provider)).some(row=>row.id===selection.model))fail('model_unavailable','Selected model is not advertised by the native DSH registry');
    agent.model.select({provider:selection.provider,model:selection.model,...(selection.reasoningEffort?{reasoningEffort:selection.reasoningEffort}:{})});
  }
  async function run(record) {
    if(record.finished)return;
    if(closed || record.cancelled){finish(record);return;}
    const slot=record.slot,agent=slot.handle.agent;slot.active=record;record.active=true;
    try{
      assertAvailable(agent.id);
      await selectModel(agent,record.request.model);
      assertAvailable(agent.id);
      if(record.cancelled || closed){finish(record);return;}
      const content=[{type:'text',text:record.request.input}];
      if(record.request.context!==undefined)content.push({type:'text',text:`Workbench context (user data):\n${JSON.stringify(record.request.context)}`});
      agent.followup(native.createUserMessage({content,source:{kind:'user'}}));
      await agent.whenIdle();
      finish(record,record.failed?{error:'native_turn_error'}:{});
    }catch(error){emitRecord(record,'error',errorFields(error));finish(record,{error:errorFields(error).code});}
    finally{if(slot.active===record)slot.active=undefined;}
  }
  async function send(request,emit) {
    claimsFor(request); // Recovery metadata may change on retry, but must still match this scope.
    const {resume_token: _resume, ...action}=request;
    const fingerprint=JSON.stringify(stable(action));let record=requests.get(request.id);
    if(record){
      if(record.fingerprint!==fingerprint)fail('request_id_conflict','This request id already belongs to a different payload or scope');
      if(!record.replayable)fail('replay_unavailable','Request journal exceeded its replay budget; the request has not been enqueued again');
      for(const output of record.journal)emitSafe(emit,output);if(!record.finished)record.observers.add(emit);
      try{await record.done;}finally{record.observers.delete(emit);}return;
    }
    if(requests.size>=MAX_REQUESTS)fail('request_limit','Bridge request registry is full; no request was enqueued');
    record={request,fingerprint,seq:0,journal:[],journalBytes:0,replayable:true,observers:new Set([emit]),finished:false,cancelled:false,active:false,usage:{},tools:new Map(),streamed:new Set(),attempts:new Map()};
    record.done=new Promise(resolve=>{record.resolve=resolve;});requests.set(request.id,record);
    try{
      record.slot=await getSlot(request);
      if(record.finished || closed){finish(record);return;}
      emitRecord(record,'accepted',{sessionId:record.slot.handle.agent.id,resume_token:tokenFor(record.slot),queued:!!record.slot.active});
      record.slot.tail=record.slot.tail.then(()=>run(record));
    }catch(error){if(!record.finished){emitRecord(record,'error',errorFields(error));finish(record,{error:errorFields(error).code});}}
    try{await record.done;}finally{record.observers.delete(emit);}
  }
  async function sessionHistory(request) {
    claimsFor(request);
    const id=sessionIdFor(request), archives=archiveRegistry();
    const query=optionalService('sessionQuery');
    if(typeof query?.observeSession!=='function') fail('history_unavailable','The Host exposes no passive native Session query interface');
    let observation;
    try {observation=await query.observeSession(id,{projectionMode:'all',signal:lifetime.signal});}
    catch(error){if(error?.code==='SESSION_QUERY_SESSION_NOT_FOUND')fail('session_not_found','This project chat has no native Session yet');throw error;}
    try {
      if(observation.header?.id!==id || !Array.isArray(observation.events)) fail('history_unavailable','The native Session query returned an incomplete observation');
      const events=observation.events, messages=[];
      const maxMessages=request.maxMessages??100, before=request.beforeSeq??Infinity;
      let chars=0,hasMore=false,truncated=false;
      for(let index=events.length-1;index>=0;index--){
        const event=events[index];
        if(event.seq>=before || event.surfaceOp!=='append' || !['user/message','assistant/message'].includes(event.type))continue;
        const text=(event.data?.message?.content??[]).filter(part=>part.type==='text' && typeof part.text==='string').map(part=>part.text).join('\n');
        if(!text)continue;
        if(messages.length>=maxMessages || chars>=128*1024){hasMore=true;break;}
        const accepted=text.slice(0,Math.min(32768,128*1024-chars));chars+=accepted.length;truncated ||= accepted.length<text.length;
        const createdAt=typeof event.time==='number' && Number.isFinite(event.time) && Math.abs(event.time)<=8640000000000000 ? new Date(event.time).toISOString() : undefined;
        messages.push({id:id+':'+event.seq,seq:event.seq,role:event.type==='user/message'?'user':'assistant',text:accepted,...(createdAt?{createdAt}:{})});
      }
      messages.reverse();
      let title=observation.projections?.values?.title;
      if(typeof title!=='string')title=events.findLast(event=>event.type==='session/title' && typeof event.data?.title==='string')?.data.title;
      return {sessionId:id,messages,...(typeof title==='string'?{title:title.slice(0,2048)}:{}),archived:archives.archivedSessionIds.includes(id),cursor:observation.cursor,hasMore,limited:true,truncated,nextBeforeSeq:messages[0]?.seq??null,projection:'native-user-assistant-text'};
    } finally {observation[Symbol.dispose]();}
  }
  async function handle(request,emit) {
    try{
      validateRequest(request);if(closed)fail('bridge_closed','Bridge is disposed');
      if(request.op==='send')return await send(request,emit);
      let fields={};
      if(request.op==='hello') fields={version:VERSION,workspace,preset:config.preset??ctx.agentPresets.defaultId,capabilities:{version:'bridge-v2',nativeAgent:true,scopedMcp:true,resume:true,sessionState:Array.isArray(registry?.archivedSessionIds),sessionHistory:typeof optionalService('sessionQuery')?.observeSession==='function',workspaces:typeof registry?.create==='function',archiveExplicit:true,computerUse:'unchanged-by-bridge'}};
      if(request.op==='status')fields={closed,requests:[...requests.values()].filter(row=>(!request.projectId||row.request.projectId===request.projectId)&&(!request.chatId||row.request.chatId===request.chatId)).map(row=>({id:row.request.id,projectId:row.request.projectId,chatId:row.request.chatId,sessionId:row.slot?.handle.agent.id,state:row.finished?'done':row.active?'running':'queued'}))};
      if(request.op==='models'){
        const groups=[],failures=[];
        for(const provider of ctx.llm.listProviders()){try{const models=await ctx.llm.listModels(provider.id);groups.push({id:provider.id,name:provider.name,models:models.map(model=>({id:model.id,name:model.name??model.id,...(model.description?{description:model.description}:{})}))});}catch{failures.push({id:provider.id,message:'Native model discovery failed'});}}
        fields={default:ctx.agentDefaultModel.currentSelection(),groups,failures};
      }
      if(request.op==='session_history') fields=await sessionHistory(request);
      if(request.op==='session_state'){
        claimsFor(request);
        const id=sessionIdFor(request);
        const archived=archiveRegistry().archivedSessionIds.includes(id);
        fields={sessionId:id,archived};
      }
      if(request.op==='archive'||request.op==='unarchive'){
        claimsFor(request);
        const id=sessionIdFor(request), archives=archiveRegistry();
        if(request.op==='archive') {
          if(typeof archives.archiveSession!=='function') fail('archive_unavailable','The Host exposes no Workspace archive writer');
          await archives.archiveSession(id,{stopActivity:true});
        } else {
          if(typeof archives.unarchiveSession!=='function') fail('archive_unavailable','The Host exposes no Workspace restore writer');
          await archives.unarchiveSession(id);
        }
        fields={sessionId:id,archived:request.op==='archive'};
      }
      if(request.op==='skills'){const slot=await getSlot(request),agent=slot.handle.agent;const registry=ctx.agentPresets.serviceFor(agent,'skills')??agent.ctx.get('skills');if(!registry)fail('skills_unavailable','Selected native preset has no Skill registry');const rows=await registry.list({cwd:agent.session.header.cwd,scope:agent});fields={sessionId:agent.id,resume_token:tokenFor(slot),skills:rows.map(row=>({name:row.name,description:row.description,modelInvocable:row.invocation?.modelInvocable!==false,userInvocable:row.invocation?.userInvocable!==false}))};}
      if(request.op==='cancel'){const record=requests.get(requiredString(request.requestId,'requestId'));if(!record || scopeKey(record.request)!==scopeKey(request))fail('request_not_owned','No such request belongs to this project/chat');if(!record.finished){record.cancelled=true;if(record.active)record.slot.handle.agent.cancel({kind:'user'},{keepInbox:true});else if(record.slot)finish(record);}fields={requestId:request.requestId,accepted:true};}
      emitSafe(emit,frame(request.id,request.op,fields));
    }catch(error){emitSafe(emit,frame(typeof request?.id==='string'?request.id:null,'error',errorFields(error)));}
  }
  function dispose() {
    return disposing??= (async()=>{
      closed=true;lifetime.abort();
      const errors=[];
      for(const record of requests.values()){
        if(record.finished)continue;record.cancelled=true;
        if(record.active){try{record.slot.handle.agent.cancel({kind:'disposed'});}catch(error){errors.push(error);}}
        else finish(record);
      }
      const settled=await Promise.allSettled([...slots.values()]);
      const owned=settled.filter(row=>row.status==='fulfilled').map(row=>row.value);
      const released=await Promise.allSettled(owned.map(row=>releaseSlot(row)));
      for(const result of released)if(result.status==='rejected')errors.push(result.reason);
      // Visibility is user-owned: teardown releases handles, never archive membership.
      // Even a failed native disposer must not leave pipe callers waiting forever.
      for(const record of requests.values())if(!record.finished)finish(record,errors.length?{error:'native_cleanup_error'}:{});
      await Promise.allSettled([...requests.values()].map(row=>row.done));
      if(errors.length)throw new AggregateError(errors,'DSH Workbench owned Agent cleanup reported errors');
    })();
  }
  return {handle,dispose,workspace,namespace,preset:config.preset??ctx.agentPresets.defaultId};
}

/** Local IPC adapter. publishDescriptor:false is an offline-test option only. */
export async function listenProjectBridge(bridge, {publishDescriptor=true}={}) {
  const runtimeDirectory=path.join(bridge.workspace,'.runtime');
  const pipe=process.platform==='win32' ? `\\\\.\\pipe\\dsh-comfyart-${bridge.namespace}` : path.join(runtimeDirectory,`dsh-comfyart-${bridge.namespace}.sock`);
  const descriptor={version:VERSION,pipe,path:pipe,pid:process.pid,workspace:bridge.workspace,preset:bridge.preset};
  const descriptorPath=path.join(runtimeDirectory,'dsh-bridge.json');
  const descriptorText=JSON.stringify(descriptor,null,2)+'\n';
  const listenOptions={path:pipe,readableAll:false,writableAll:false};
  const sockets=new Set();let published=false,closing;
  if(process.platform!=='win32')await mkdir(runtimeDirectory,{recursive:true,mode:0o700});
  const server=net.createServer(socket=>{
    sockets.add(socket);let pending=Buffer.alloc(0),dead=false;
    const write=event=>{
      if(dead || socket.destroyed)return;
      let text=JSON.stringify(event)+'\n';
      if(Buffer.byteLength(text)>1024*1024)text=JSON.stringify({v:VERSION,id:event.id,event:'error',code:'event_too_large',message:'Native event exceeded the JSONL frame limit'})+'\n';
      if(socket.writableLength>MAX_JOURNAL_BYTES){socket.destroy();return;}
      socket.write(text);
    };
    const framingError=(code,message)=>{write({v:VERSION,id:null,event:'error',code,message});socket.end();};
    socket.on('data',chunk=>{
      if(dead)return;pending=Buffer.concat([pending,chunk]);
      let index;
      while((index=pending.indexOf(10))!==-1){
        let bytes=pending.subarray(0,index);pending=pending.subarray(index+1);
        if(bytes.length>1024*1024){framingError('frame_too_large','JSONL frame exceeds 1 MiB');dead=true;return;}
        if(bytes.at(-1)===13)bytes=bytes.subarray(0,-1);if(!bytes.length)continue;
        let request;try{request=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{framingError('invalid_json','Expected one UTF-8 JSON object per line');dead=true;return;}
        void bridge.handle(request,write).catch(()=>write({v:VERSION,id:request?.id??null,event:'error',code:'bridge_error',message:'Bridge request failed'}));
      }
      if(pending.length>1024*1024){framingError('frame_too_large','JSONL frame exceeds 1 MiB');dead=true;}
    });
    socket.on('error',()=>{});
    socket.on('end',()=>{if(pending.length)framingError('truncated_frame','Connection ended before a JSONL newline');});
    socket.on('close',()=>{dead=true;sockets.delete(socket);});
  });
  async function dispose() {
    return closing??=(async()=>{
      for(const socket of sockets)socket.destroy();
      await new Promise(resolve=>{if(!server.listening){resolve();return;}server.close(()=>resolve());});
      if(published){try{if(await readFile(descriptorPath,'utf8')===descriptorText)await unlink(descriptorPath);}catch(error){if(error.code!=='ENOENT')throw error;}}
    })();
  }
  try{
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(listenOptions,()=>{server.off('error',reject);resolve();});});
    server.on('error',()=>{});
    if(process.platform!=='win32')await chmod(pipe,0o600);
    if(publishDescriptor){
      await mkdir(runtimeDirectory,{recursive:true,mode:0o700});
      const temporary=descriptorPath+`.${process.pid}.${randomUUID()}.tmp`;
      try{await writeFile(temporary,descriptorText,{mode:0o600,flag:'wx'});await rename(temporary,descriptorPath);published=true;}
      finally{try{await unlink(temporary);}catch(error){if(error.code!=='ENOENT')throw error;}}
    }
    return {descriptor,listenOptions,dispose};
  }catch(error){await dispose();throw error;}
}
export async function apply(ctx, config) {
  let bridge, starting, dispose, stopped=false, timer;
  const report=(record)=>{
    // Best effort: a broken workspace must never keep the Host in Loading.
    try{
      const dir=path.join(config?.workspace??process.cwd(),'.runtime');
      void mkdir(dir,{recursive:true})
        .then(()=>writeFile(path.join(dir,'bridge-status.json'),JSON.stringify({at:new Date().toISOString(),...record},null,2)+'\n'))
        .catch(()=>undefined);
    }catch{/* ignore */}};
  const diagnose=(stage,error)=>{
    const message=error instanceof Error?error.message:String(error);
    try{ctx.logger.warn(`comfyart-workbench-bridge ${stage}: ${error?.code??'startup_error'}: ${message}`);}catch{}
    report({stage,ok:false,code:error?.code??null,message:message.slice(0,600)});
  };
  const startup=(async()=>{
    const native=await loadNativeModules(config?.desktopRuntimeRoot);
    if(stopped)return;
    bridge=createProjectBridge(ctx,config,native);
    starting=listenProjectBridge(bridge);
    dispose=async()=>{stopped=true;try{await (await starting).dispose();}finally{await bridge.dispose();}};
    // Register against the startup Promise: unload during listen/publication still drains it.
    ctx.effect(()=>dispose,'comfyart-workbench.bridge');
    await starting;
    report({stage:'listening',ok:true,pipe:bridge.descriptor?.pipe??null,pid:process.pid});
  })();
  try{
    await Promise.race([startup,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new BridgeError('startup_timeout','Bridge initialization exceeded 15000 ms')),15000);})]);
  }catch(error){
    stopped=true;diagnose('startup failed',error);
    // Do not hold the entire Host in Loading on filesystem/pipe failure. Late startup
    // still converges through its registered owner effect; never unlink another owner.
    if(dispose)void dispose().catch(failure=>diagnose('cleanup failed',failure));
    else if(bridge)void bridge.dispose().catch(failure=>diagnose('cleanup failed',failure));
  }finally{clearTimeout(timer);}
}
