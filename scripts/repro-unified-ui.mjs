#!/usr/bin/env node
/** Real ComfyArt UI regression; no source changes, generation or downloads. */
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';

const root = fileURLToPath(new URL('../', import.meta.url));
const cdpUrl = process.env.CDP_URL || 'http://127.0.0.1:9224';
const appUrl = process.env.COMFYART_URL || 'http://127.0.0.1:8188/comfyart/';
const originalProject = '06bebaf4';
const projectId = randomUUID().replaceAll('-', '').slice(0, 8);
const startUrl = new URL(appUrl);
startUrl.searchParams.set('project', projectId);
startUrl.searchParams.set('new', '1');
const receiptPath = root + 'receipts/unified-ui-baseline.json';
const screenshotPath = root + 'receipts/unified-ui-baseline.png';
const evidence = {
  schema: 1, startedAt: new Date().toISOString(), command: 'node scripts/repro-unified-ui.mjs',
  scope: { originalProject, projectId, startUrl: startUrl.href, sourceUntouched: true },
  guard: { installedBeforeNavigation: false, selfTest: [], blocked: [], allowedWrites: [],
    counts: { prompt: 0, installation: 0, otherPost: 0, protectedWrite: 0 },
    appCounts: { prompt: 0, installation: 0, otherPost: 0, protectedWrite: 0 },
    continuedPromptPosts: 0, continuedInstallationPosts: 0 },
  events: [], assertions: [], cleanup: {},
};
const event = (type, details = {}) => evidence.events.push({ at: new Date().toISOString(), type, ...details });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

class CDP {
  constructor(socket) {
    this.socket = socket; this.serial = 0; this.pending = new Map(); this.listeners = [];
    socket.addEventListener('message', message => {
      const value = JSON.parse(String(message.data));
      if (value.id) {
        const p = this.pending.get(value.id); if (!p) return;
        this.pending.delete(value.id); clearTimeout(p.timer);
        if (value.error) p.reject(new Error(value.error.message)); else p.resolve(value.result);
      } else for (const listener of this.listeners) listener(value);
    });
  }
  static async connect(url) {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
    return new CDP(socket);
  }
  send(method, params = {}) {
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  on(listener) { this.listeners.push(listener); }
  close() { this.socket.close(); }
}

let browser, page, ownTarget;
let phase = 'startup';
let guardFatal;
let screenshot;
const isPrompt = path => /(?:^|\/)prompt\/?$/.test(path);
const isInstallation = path => /install|download|(?:model|manager).*(?:fetch|update|clone)/i.test(path);
const pendingInterceptions = new Set();
async function evaluate(expression) {
  const response = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.text + ': ' + (response.exceptionDetails.exception?.description || ''));
  return response.result.value;
}
async function waitFor(expression, label, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (guardFatal) throw guardFatal;
    const value = await evaluate(expression);
    if (value) return value;
    await delay(100);
  }
  const state = await evaluate('({url:location.href,text:document.body?.innerText?.slice(0,2500)})');
  throw new Error('UI timeout: ' + label + ' ' + JSON.stringify(state));
}
async function click(expression, label) {
  const rect = await waitFor('(() => {const e=' + expression + ';if(!e)return null;const r=e.getBoundingClientRect();return r.width&&r.height?{x:r.x+r.width/2,y:r.y+r.height/2,disabled:e.disabled,text:e.textContent.trim(),className:e.className}:null})()', label);
  if (rect.disabled) throw new Error('UI click target disabled: ' + label);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
  event('ui-click', { label, ...rect });
}
function check(id, pass, expected, actual) { evidence.assertions.push({ id, pass: !!pass, expected, actual }); }

try {
  if (startUrl.origin !== new URL(appUrl).origin || projectId === originalProject) throw new Error('Project isolation failed');
  const version = await (await fetch(cdpUrl + '/json/version')).json();
  evidence.browser = { product: version.Browser, node: process.version };
  browser = await CDP.connect(version.webSocketDebuggerUrl);
  const before = await browser.send('Target.getTargets');
  evidence.existingTargets = before.targetInfos.filter(t => t.type === 'page').map(t => ({ id: t.targetId, url: t.url, title: t.title }));
  const created = await browser.send('Target.createTarget', { url: 'about:blank', background: true });
  ownTarget = created.targetId; evidence.scope.targetId = ownTarget;
  const targets = await (await fetch(cdpUrl + '/json/list')).json();
  const target = targets.find(t => t.id === ownTarget);
  if (!target) throw new Error('Created CDP target not listed');
  page = await CDP.connect(target.webSocketDebuggerUrl);
  page.on(message => {
    if (message.method === 'Fetch.requestPaused') {
      const task = (async () => {
        const p = message.params;
        const request = p.request;
        const url = new URL(request.url);
        const method = request.method.toUpperCase();
        const isProbe = Object.entries(request.headers).some(([k,v])=>k.toLowerCase()==='x-ui-repro-guard-probe' && v==='1');
        let reason = null;
        if (method === 'POST' && isPrompt(url.pathname)) reason = 'prompt';
        else if (method === 'POST' && isInstallation(url.pathname)) reason = 'installation';
        else if (method === 'POST') reason = 'otherPost';
        else if (!['GET','HEAD','OPTIONS'].includes(method) && !(url.origin === startUrl.origin && ['/comfyart/projects/' + projectId, '/api/comfyart/projects/' + projectId].includes(url.pathname) && method === 'PUT')) reason = 'protectedWrite';
        if (reason) {
          evidence.guard.counts[reason]++;
          if (!isProbe) evidence.guard.appCounts[reason]++;
          evidence.guard.blocked.push({ phase, isProbe, method, path: url.pathname, reason });
          await page.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' });
        } else {
          if (!['GET','HEAD','OPTIONS'].includes(method)) evidence.guard.allowedWrites.push({ method, path: url.pathname });
          await page.send('Fetch.continueRequest', { requestId: p.requestId });
        }
      })().catch(error => { guardFatal = error; });
      pendingInterceptions.add(task); task.finally(() => pendingInterceptions.delete(task));
    }
  });
  await page.send('Page.enable');
  await page.send('Runtime.enable');
  await page.send('Network.enable');
  await page.send('Network.setBypassServiceWorker', { bypass: true });
  await page.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  evidence.guard.installedBeforeNavigation = true;
  event('guard-installed', { targetId: ownTarget, url: 'about:blank' });
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: "document.addEventListener('click',e=>{const b=e.target.closest?.('button');if(b)window.__uiReproClicks=(window.__uiReproClicks||[]).concat([{text:b.textContent.trim(),title:b.title,className:b.className,trusted:e.isTrusted}])},true)" });
  await page.send('Page.navigate', { url: startUrl.href });
  event('own-target-navigate', { url: startUrl.href });
  await waitFor('!!document.querySelector(".ca-dock .ca-split__chev")', 'generation dock');
  phase = 'guard-self-test';
  for (const path of ['/prompt','/api/prompt','/comfyart/models/install','/comfyart/models/download']) {
    const result = await evaluate('(async()=>{try{await fetch(' + JSON.stringify(startUrl.origin + path) + ',{method:"POST",headers:{"Content-Type":"application/json","X-UI-Repro-Guard-Probe":"1"},body:JSON.stringify({__ui_repro_guard_probe__:true})});return "UNEXPECTED_RESPONSE"}catch{return "blocked"}})()');
    evidence.guard.selfTest.push({ path, result });
  }
  if (evidence.guard.counts.prompt !== 2 || evidence.guard.counts.installation !== 2) throw new Error('Guard self-test failed');
  phase = 'app';
  check('isolated-project', await evaluate('new URL(location.href).searchParams.get("project")') === projectId, projectId, await evaluate('location.href'));
  await click('document.querySelector(".ca-dock .ca-split__chev")', 'open generation type menu');
  await click('[...document.querySelectorAll(".ca-menu__item")].find(e => /^(视频生成|Video generation)/i.test(e.textContent.trim()))', 'create empty video generator');
  await waitFor('!!document.querySelector(".ca-gen__prompt")', 'video generator prompt editor');
  await click('[...document.querySelectorAll(".ca-gen__modes button")].find(e=>/^(参考生视频|Reference.*video)$/i.test(e.textContent.trim()))', 'switch to reference-to-video mode');
  await waitFor('[...document.querySelectorAll(".ca-gen__modes button")].some(e=>e.dataset.on===String(true) && /参考生视频|Reference.*video/i.test(e.textContent))', 'reference-to-video selected');
  evidence.initial = await evaluate(`(() => ({
    url: location.href,
    generatorID: document.querySelector('.ca-gen-card')?.closest('[data-shape-id]')?.getAttribute('data-shape-id') || null,
    generatorCount: document.querySelectorAll('.ca-gen-card').length,
    prompt: document.querySelector('.ca-gen__prompt')?.value,
    modeButtons: [...document.querySelectorAll('.ca-gen__modes button')].map(e=>({text:e.textContent.trim(),selected:e.getAttribute('data-on')==='true'})),
    modelPills: [...document.querySelectorAll('.ca-gen__pill')].map(e=>({text:e.textContent.trim(),disabled:e.disabled})),
    send: (()=>{const e=document.querySelector('.ca-gen__send');return e?{disabled:e.disabled,title:e.title}:null})(),
    panelButtons: [...document.querySelectorAll('.ca-gen button')].map(e=>({text:e.textContent.trim(),title:e.title,ariaLabel:e.getAttribute('aria-label'),disabled:e.disabled})),
    optimizeButtons: [...document.querySelectorAll('.ca-gen button,[data-testid="optimize-prompt"]')].filter(e=>/优化|optimi[sz]e|enhance prompt/i.test([e.textContent,e.title,e.getAttribute('aria-label')].join(' '))).map(e=>({text:e.textContent.trim(),title:e.title,disabled:e.disabled})),
    clicks: window.__uiReproClicks || []
  }))()`);
  check('reference-video-mode', evidence.initial.modeButtons.some(b=>b.selected && /参考生视频|Reference.*video/i.test(b.text)), 'reference-to-video mode is selected through the UI', evidence.initial.modeButtons);
  check('one-empty-generator', evidence.initial.generatorCount === 1 && evidence.initial.prompt === '', 'one selected empty video generator', { count: evidence.initial.generatorCount, prompt: evidence.initial.prompt });
  await click('[...document.querySelectorAll(".ca-gen__pill")].find(e => /H3|Wan|Kling|Seedance|Veo|Sora|视频|video/i.test(e.textContent)) || [...document.querySelectorAll(".ca-gen__pill")].at(-1)', 'open video model menu');
  await waitFor('!!document.querySelector(".ca-models")', 'opened video model menu');
  evidence.modelMenu = await evaluate('({present:!!document.querySelector(".ca-models"),html:document.querySelector(".ca-models")?.outerHTML,optionCount:document.querySelectorAll(".ca-models .ca-menu__item").length})');
  evidence.models = await evaluate('[...document.querySelectorAll(".ca-models .ca-menu__item")].map(e=>({label:e.querySelector(".ca-model>span")?.textContent.trim()||e.textContent.trim(),text:e.textContent.trim(),disabled:e.disabled,ariaDisabled:e.getAttribute("aria-disabled"),notInstalled:/未安装|not installed/i.test(e.textContent)}))');
  const localH3 = evidence.models.find(m => /WB-H3-Ref2VA-5s/i.test(m.label)) || null
  evidence.h3Option = localH3 || evidence.models.find(m => /MiniMax\s*H3/i.test(m.label) && !m.disabled) || evidence.models.find(m => /MiniMax\s*H3/i.test(m.label)) || null
  evidence.menuLabels = evidence.models.map(m => m.label)
  if (evidence.h3Option && !evidence.h3Option.disabled && evidence.h3Option.ariaDisabled !== 'true') {
    await click(`[...document.querySelectorAll(".ca-models .ca-menu__item")].find(e=>${JSON.stringify(evidence.h3Option?.label ?? 'MiniMax')} && e.textContent.includes(${JSON.stringify(evidence.h3Option?.label ?? 'MiniMax')}))`, 'select local H3 workflow');
    evidence.afterH3Selection = await evaluate('({pills:[...document.querySelectorAll(".ca-gen__pill")].map(e=>e.textContent.trim()),prompt:document.querySelector(".ca-gen__prompt")?.value})');
    await click('[...document.querySelectorAll(".ca-gen__pill")].find(e=>/H3/i.test(e.textContent))', 'reopen selected H3 menu for evidence');
  }
  const selectedText = (evidence.afterH3Selection?.pills || evidence.initial.modelPills.map(p=>p.text)).find(t => /H3/i.test(t)) || null;
  check('h3-option-selectable', !!evidence.h3Option && !evidence.h3Option.disabled && evidence.h3Option.ariaDisabled !== 'true', 'the local H3 workflow is a selectable video option', evidence.h3Option);
  check('h3-not-marked-missing', !!evidence.h3Option && !evidence.h3Option.notInstalled && !!selectedText && !/未安装|not installed/i.test(selectedText), 'the local H3 workflow is not marked 未安装 and is selected', { option: evidence.h3Option, selectedText, menuLabels: evidence.menuLabels });
  check('prompt-optimize-control', evidence.initial.optimizeButtons.length > 0, 'AI prompt optimization button exists on the selected video generator', evidence.initial.optimizeButtons);
  evidence.final = await evaluate('({url:location.href,text:document.body.innerText,clicks:window.__uiReproClicks||[],generatorID:document.querySelector(".ca-gen-card")?.closest("[data-shape-id]")?.getAttribute("data-shape-id")})');
  screenshot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(screenshotPath, Buffer.from(screenshot.data, 'base64'));
  evidence.screenshot = { file: 'receipts/unified-ui-baseline.png', sha256: createHash('sha256').update(Buffer.from(screenshot.data,'base64')).digest('hex') };
  check('no-generation-or-installation', evidence.guard.appCounts.prompt === 0 && evidence.guard.appCounts.installation === 0 && evidence.guard.appCounts.protectedWrite === 0, 'no generation, installation, download or protected-project writes from UI', evidence.guard.appCounts);
  event('assertions-complete');
} catch (error) {
  evidence.harnessError = error.stack || String(error);
  if (page && !screenshot) {
    try { evidence.errorDom = await evaluate('({url:location.href,text:document.body?.innerText})'); const shot = await page.send('Page.captureScreenshot', {format:'png'}); await writeFile(screenshotPath,Buffer.from(shot.data,'base64')); } catch (captureError) { evidence.captureError = String(captureError); }
  }
} finally {
  if (ownTarget && browser) {
    try {
      if (pendingInterceptions.size) await Promise.all([...pendingInterceptions]);
      const closed = await browser.send('Target.closeTarget', { targetId: ownTarget });
      evidence.cleanup.closedOwnTarget = closed.success;
      let after = await browser.send('Target.getTargets');
      for (let i=0; i<20 && after.targetInfos.some(t=>t.targetId===ownTarget); i++) { await delay(50); after=await browser.send('Target.getTargets'); }
      evidence.cleanup.ownTargetAbsent = !after.targetInfos.some(t=>t.targetId===ownTarget);
      evidence.cleanup.remainingTargets = after.targetInfos.filter(t=>t.type==='page').map(t=>({id:t.targetId,url:t.url,title:t.title}));
      evidence.cleanup.existingTargetUrlsPreserved = evidence.existingTargets.every(t=>evidence.cleanup.remainingTargets.some(a=>a.id===t.id && a.url===t.url));
    } catch (error) { evidence.cleanup.error = String(error); }
  }
  if (ownTarget) {
    check('own-target-closed', evidence.cleanup.closedOwnTarget && evidence.cleanup.ownTargetAbsent, 'own target is closed and absent', evidence.cleanup.ownTargetAbsent);
    check('existing-target-urls-preserved', evidence.cleanup.existingTargetUrlsPreserved, 'all pre-existing target IDs and URLs remain', evidence.cleanup.existingTargetUrlsPreserved);
  }
  if (guardFatal) evidence.harnessError = guardFatal.stack || String(guardFatal);
  page?.close(); browser?.close();
  evidence.finishedAt = new Date().toISOString();
  evidence.verdict = evidence.harnessError ? 'HARNESS_ERROR' : evidence.assertions.every(a=>a.pass) ? 'GREEN' : 'RED';
  evidence.exitCode = evidence.harnessError ? 2 : evidence.verdict === 'RED' ? 1 : 0;
  await writeFile(receiptPath, JSON.stringify(evidence, null, 2) + '\n');
}
console.log('[' + evidence.verdict + '] unified-ui regression');
console.log('project=' + projectId + ' generator=' + (evidence.initial?.generatorID || evidence.final?.generatorID || 'unknown'));
console.log('model=' + (evidence.h3Option?.label || 'MiniMax H3 (missing from options)'));
for (const a of evidence.assertions) console.log((a.pass ? 'PASS ' : 'FAIL ') + a.id + ': ' + JSON.stringify(a.actual));
if (evidence.harnessError) console.log(evidence.harnessError);
console.log('blocked=' + JSON.stringify(evidence.guard.counts) + ' appAttempts=' + JSON.stringify(evidence.guard.appCounts));
console.log('cleanup=' + JSON.stringify(evidence.cleanup));
console.log('receipt=receipts/unified-ui-baseline.json screenshot=receipts/unified-ui-baseline.png');
process.exitCode = evidence.exitCode;
