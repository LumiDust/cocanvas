#!/usr/bin/env node
/** Post-restart acceptance: full native DSH agent via the project bridge, no GPU and no image generation. */
import { readFileSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const descriptorPath = process.argv.includes('--descriptor')
  ? process.argv[process.argv.indexOf('--descriptor') + 1]
  : path.join(root, '.runtime', 'dsh-bridge.json')
const project = process.argv.includes('--project') ? process.argv[process.argv.indexOf('--project') + 1] : '06bebaf4'
const chat = process.argv.includes('--chat') ? process.argv[process.argv.indexOf('--chat') + 1] : ''
let descriptor
try { descriptor = JSON.parse(readFileSync(descriptorPath, 'utf8')) }
catch (error) {
  console.error(JSON.stringify({ ok: false, stage: 'descriptor', message: 'Bridge is not mounted yet: ' + error.message, hint: 'Restart DSH once; the inserted module publishes this descriptor on load.' }, null, 2))
  process.exit(3)
}
const pipe = descriptor.pipe || descriptor.path
if (!pipe) { console.error(JSON.stringify({ ok: false, stage: 'descriptor', message: 'Descriptor has no pipe name' })); process.exit(3) }
let seq = 0
const run = (op, extra = {}) => new Promise((resolve, reject) => {
  const id = 'e2e-' + (++seq)
  const socket = net.connect(pipe)
  let buffer = ''
  const timer = setTimeout(() => { socket.destroy(); reject(new Error(op + ' timed out')) }, 120000)
  socket.setEncoding('utf8')
  socket.on('connect', () => socket.write(JSON.stringify({ v: 1, id, op, projectId: project, chatId: chat || project, ...extra }) + '\n'))
  socket.on('data', (chunk) => {
    buffer += chunk
    for (const line of buffer.split('\n').slice(0, -1)) {
      let frame
      try { frame = JSON.parse(line) } catch { continue }
      if (frame.id !== id && frame.id !== undefined && !String(frame.id).startsWith(id)) continue
      if (frame.event === 'accepted') { resolve({ accepted: true, frame }); clearTimeout(timer); socket.end(); return }
      if (['hello', 'models', 'skills', 'status', 'error', 'done'].includes(frame.event)) { resolve(frame); clearTimeout(timer); socket.end(); return }
    }
    buffer = buffer.split('\n').pop() ?? ''
  })
  socket.on('error', (error) => { clearTimeout(timer); reject(error) })
})
const out = { ok: false, descriptor: { pipe, workspace: descriptor.workspace, preset: descriptor.preset ?? null } }
try {
  const hello = await run('hello')
  out.hello = { event: hello.event, version: hello.version ?? null, nativeAgent: hello.capabilities?.nativeAgent ?? null }
  const skills = await run('skills', { mcpEndpoint: 'http://127.0.0.1:8188/comfyart/mcp?bot_chat=' + (chat || project) })
  const names = (skills.skills ?? []).map((s) => s.name ?? s.id ?? String(s))
  out.nativeSkills = { count: names.length, sample: names.slice(0, 12), source: skills.source ?? null }
  out.session = { sessionId: skills.sessionId ?? null, resumeToken: !!skills.resume_token }
  out.ok = !!out.hello.nativeAgent && names.length > 0
  if (!out.ok) out.reason = names.length ? 'bridge reports no full native agent' : 'native Skill catalogue is empty (preset may have been replaced)'
} catch (error) {
  out.reason = String(error.message ?? error)
}
console.log(JSON.stringify(out, null, 2))
process.exit(out.ok ? 0 : 1)
