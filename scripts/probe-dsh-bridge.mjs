#!/usr/bin/env node
/** Read-only ComfyArt/DSH Host contract probe. No profile boot, prompts, tools, or file I/O. */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const argv = process.argv.slice(2);
const flag = name => argv.includes(name);
function option(name, fallback) {
  const i = argv.indexOf(name);
  if (i < 0) return fallback;
  if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error('argument-value-missing');
  return argv[i + 1];
}
const emit = value => console.log(JSON.stringify(value));
const readEndpoints = new Set(['agentPresets/list', 'agentPresets/read', 'skills/list', 'session/state', 'session/projections']);
const dshRoot = option('--dsh-root', 'E:/dsh/desktop/resources/app/dsh');
const sessionId = option('--session-id');
const cookieEnv = option('--cookie-env', 'DSH_BRIDGE_COOKIE');
const appUrlEnv = option('--app-url-env', 'DSH_BRIDGE_APP_URL');
const timeoutMs = Number(option('--timeout-ms', '7000'));
if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60000) throw new Error('invalid-timeout');
const requireAtDsh = createRequire(pathToFileURL(resolve(dshRoot, 'package.json')));
const load = specifier => import(pathToFileURL(requireAtDsh.resolve(specifier)).href);
const summary = result => result.ok ? { ok: true } : { ok: false, code: result.error.code };
const endpointOf = input => new URL(input, 'http://probe.invalid/').pathname.replace(/^\/api\//u, '');

async function compose(transport) {
  const [{ Context }, { default: TypertRegistry }, Connection, Gateway, SessionRemote, PresetRemote] = await Promise.all([
    load('@deepseek-ai/cordis'), load('@deepseek-ai/dsh-typert-registry'),
    load('@deepseek-ai/dsh-client-connection/client'), load('@deepseek-ai/dsh-api-gateway/client'),
    load('@deepseek-ai/dsh-api-session-controller/remote'), load('@deepseek-ai/dsh-agent-preset-registry/remote'),
  ]);
  const ctx = new Context();
  try {
    new TypertRegistry(ctx);
    Connection.installConnection(ctx, { interactions: 'none', transport });
    Gateway.apply(ctx);
    await ctx.remote.$mount(SessionRemote.default);
    await ctx.remote.$mount(PresetRemote.default);
    return { ctx, close: () => ctx.fiber.dispose() };
  } catch (error) {
    await ctx.fiber.dispose();
    throw error;
  }
}

async function selfTest() {
  const calls = [];
  const transport = { rpc: {
    async call(channel, endpoint, payload) {
      if (channel !== '/api' || !readEndpoints.has(endpoint)) throw new Error('probe-read-only-fence');
      calls.push({ endpoint, argumentNames: Object.keys(payload.args) });
      const value = endpoint === 'skills/list' ? { skills: [] } : { presets: [] };
      return { ok: true, value };
    },
    async *open() { throw new Error('unexpected-stream'); },
  } };
  const client = await compose(transport);
  try {
    const skill = await client.ctx.remote.skills.list({ sessionId: 'probe-fixture' });
    const presets = await client.ctx.remote.agentPresets.list();
    if (!skill.ok || !presets.ok) throw new Error('official-client-self-test-failed');
    emit({ mode: 'self-test', ok: true, officialClient: true, calls, networkRequests: 0, profilesBooted: 0, modelRequests: 0 });
  } finally { await client.close(); }
}

async function probe() {
  const configuredAppUrl = process.env[appUrlEnv];
  const address = configuredAppUrl ?? option('--url', 'http://127.0.0.1:61376/');
  const rawUrl = new URL(address);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(rawUrl.hostname) || !['http:', 'https:'].includes(rawUrl.protocol)) throw new Error('probe-requires-loopback-host');
  if (rawUrl.username || rawUrl.password) throw new Error('url-userinfo-not-supported');
  const base = new URL('/', rawUrl);
  const token = configuredAppUrl ? rawUrl.searchParams.get('token') : undefined;
  let cookie = process.env[cookieEnv];
  if (cookie && /[\r\n]/u.test(cookie)) throw new Error('invalid-cookie-input');
  const get = (url, headers = {}) => fetch(url, { method: 'GET', headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  const root = await get(base);
  await root.body?.cancel();
  emit({ phase: 'http', origin: base.origin, method: 'GET', path: '/', status: root.status, authenticationSupplied: Boolean(token || cookie) });
  if (token && !cookie) {
    const connect = new URL('connect', base);
    connect.searchParams.set('token', token);
    connect.searchParams.set('interactions', 'none');
    const response = await get(connect);
    const destination = response.headers.get('location');
    const setCookie = response.headers.getSetCookie?.() ?? [response.headers.get('set-cookie')].filter(Boolean);
    cookie = setCookie.map(value => value.split(';', 1)[0]).join('; ');
    await response.body?.cancel();
    const correctDestination = destination && new URL(destination, connect).origin === base.origin && new URL(destination, connect).pathname === '/api/remote.mux';
    emit({ phase: 'connect', method: 'GET', path: '/connect', status: response.status, cookieReceived: Boolean(cookie), muxDestinationVerified: Boolean(correctDestination) });
    if (response.status !== 302 || !cookie || !correctDestination) return;
  }
  if (!cookie) {
    emit({ phase: 'contract', status: 'authentication-not-supplied', liveNativeSkills: 'not-verified', liveNativeTools: 'not-verified', modelRequests: 0 });
    return;
  }
  const gatewayRequire = createRequire(requireAtDsh.resolve('@deepseek-ai/dsh-api-gateway/package.json'));
  const WebSocket = gatewayRequire('ws');
  const sockets = [];
  const transport = {
    streamBaseUrl: base.href,
    async fetch(input, init) {
      const url = new URL(input, base);
      if (url.origin !== base.origin || init.method !== 'POST' || !readEndpoints.has(endpointOf(url))) throw new Error('probe-read-only-fence');
      const headers = new Headers(init.headers);
      headers.set('cookie', cookie);
      const signal = init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
      return fetch(url, { ...init, headers, signal, redirect: 'error' });
    },
    createWebSocket(url) {
      const target = new URL(url);
      if (target.host !== base.host || target.pathname !== '/api/remote.mux') throw new Error('probe-mux-target-fence');
      const socket = new WebSocket(target, { headers: { Cookie: cookie }, handshakeTimeout: timeoutMs });
      sockets.push(socket);
      return socket;
    },
  };
  const client = await compose(transport);
  try {
    const presets = await client.ctx.remote.agentPresets.list();
    emit({ phase: 'presets', ...summary(presets), ...(presets.ok ? { presets: presets.value.presets.map(row => ({ id: row.id, isDefault: row.isDefault, broken: row.broken !== undefined })) } : {}) });
    if (!sessionId) {
      emit({ phase: 'session', status: 'dedicated-session-id-not-supplied', sessionEnumeration: false, modelRequests: 0 });
      return;
    }
    const skills = await client.ctx.remote.skills.list({ sessionId });
    emit({ phase: 'skills', ...summary(skills), ...(skills.ok ? { count: skills.value.skills.length, skills: skills.value.skills.map(row => ({ name: row.name, modelInvocable: row.modelInvocable })) } : {}) });
    const state = await client.ctx.remote.session.state({ sessionId });
    emit({ phase: 'state', ...summary(state), ...(state.ok ? { active: state.value.active, running: state.value.running, pendingInputCount: state.value.pendingInput.length } : {}) });
    const projections = await client.ctx.remote.session.projections({ sessionId });
    const values = projections.ok ? projections.value?.values : undefined;
    emit({ phase: 'projections', ...summary(projections), ...(values ? { agentPreset: values.agentPreset, hasWorkingDirectory: typeof values.workingDirectory === 'string', hasInbox: values.inbox !== undefined } : {}) });
    emit({ phase: 'complete', officialClient: true, profilesBooted: 0, sessionCreates: 0, modelRequests: 0, liveNativeTools: 'not-verified-by-metadata-alone' });
  } finally {
    await client.close();
    for (const socket of sockets) if (socket.readyState < 2) socket.terminate();
    cookie = undefined;
  }
}

try { await (flag('--self-test') ? selfTest() : probe()); }
catch (error) {
  // No URL, credential, response body, stack, or raw transport error is printed.
  emit({ phase: 'error', name: error?.name ?? 'Error', code: typeof error?.code === 'string' && /^[a-z0-9/_-]+$/iu.test(error.code) ? error.code : 'probe-failed', modelRequests: 0 });
  process.exitCode = 1;
}
