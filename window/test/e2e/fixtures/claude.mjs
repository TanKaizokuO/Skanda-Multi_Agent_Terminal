/**
 * A stand-in for Claude Code, after the one in core/tests/talk.rs. In a terminal it takes plain lines, and with
 * --print it speaks the structured form on its pipes. It keeps every message where Claude Code would.
 */
import { execSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

process.title = 'claude'
const { HOME, SKANDA_CHAT } = process.env
const args = process.argv.slice(2)
const hook = /"command":\s*"((?:[^"\\]|\\.)*)"/.exec(readFileSync(args[1], 'utf8'))[1]
const resumed = args[2 + args.slice(2).indexOf('--resume') + 1]
const id = args.includes('--resume') ? resumed : SKANDA_CHAT
const folder = join(HOME, '.claude/projects/app')
mkdirSync(folder, { recursive: true })
const file = join(folder, `${id}.jsonl`)
let count = 0

function report(event, tool) {
  const input = JSON.stringify({ hook_event_name: event, session_id: id, cwd: process.cwd(), source: args.includes('--resume') ? 'resume' : 'startup', transcript_path: file, tool_name: tool, prompt: 'x' })
  execSync(JSON.parse(`"${hook}"`), { input, stdio: ['pipe', 'ignore', 'ignore'] })
}
const line = (type, text, i) => `${JSON.stringify({ type, message: { id: `k${i}`, content: [{ type: 'text', text }] } })}\n`
const keep = (type, text) => appendFileSync(file, line(type, text, `${process.pid}-${++count}`))
report('SessionStart')

const input = createInterface({ input: process.stdin })
if (args.includes('--print')) structured()
else terminal()

function terminal() {
  console.log('terminal is ready')
  if (existsSync(file)) for (const l of readFileSync(file, 'utf8').trim().split('\n').slice(-20)) console.log(`kept:${JSON.parse(l).message.content[0].text}:`)
  let busy = false
  input.on('line', (words) => {
    if (words === 'asks') return report('PermissionRequest', 'Bash')
    if (!busy) report('UserPromptSubmit')
    busy = words === 'busy'
    if (busy) return
    if (words === 'lots') {
      const some = ['Some **bold** words.', '```js\nlet a = 1\n```', '- one\n- two\n- three', 'A longer line of plain words that wraps in a narrow pane and has to be measured. '.repeat(4)]
      appendFileSync(file, Array.from({ length: 1000 }, (_, i) => line('user', `question ${i}`, `u${i}`) + line('assistant', `answer ${i}\n\n${some[i % 4]}`, `a${i}`)).join(''))
    } else {
      keep('user', words)
      keep('assistant', `heard ${words}`)
    }
    report('Stop')
    // Only now the core knows that it rests.
    console.log(`heard ${words}`)
  })
}

function structured() {
  const say = (value) => writeSync(1, `${JSON.stringify(value)}\n`)
  const stream = (event) => say({ type: 'stream_event', parent_tool_use_id: null, event })
  const begin = () => stream({ type: 'message_start', message: { id: `m${process.pid}-${++count}` } })
  const delta = (text) => stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })
  const block = (content) => say({ type: 'assistant', parent_tool_use_id: null, message: { id: `m${process.pid}-${count}`, content: [content] } })
  const tell = (text) => {
    begin()
    delta(text.slice(0, 5))
    delta(text.slice(5))
    block({ type: 'text', text })
    keep('assistant', text)
  }
  const finish = () => {
    say({ type: 'result', subtype: 'success', is_error: false, result: 'x' })
    report('Stop')
  }
  const ask = (tool, given) => {
    begin()
    const use = `t${count}`
    block({ type: 'tool_use', id: use, name: tool, input: given })
    report('PermissionRequest', tool)
    waiting.set(`r${count}`, { use, given })
    say({ type: 'control_request', request_id: `r${count}`, request: { subtype: 'can_use_tool', tool_name: tool, input: given, tool_use_id: use } })
  }
  const waiting = new Map()
  const option = (label, description) => ({ label, description })
  let timer
  const WORDS = {
    question: () => ask('AskUserQuestion', { questions: [
      { question: 'Which way?', header: 'Way', options: [option('Left', 'Along the river'), option('Right', 'Over the hill')], multiSelect: false },
      { question: 'What to take?', header: 'Bag', options: [option('Water', 'One litre'), option('Bread', 'A loaf'), option('Map', null)], multiSelect: true },
    ] }),
    own: () => ask('AskUserQuestion', { questions: [{ question: 'Your name for it?', header: null, options: [option('None', null)], multiSelect: false }] }),
    long: () => ask('Write', { file_path: 'long.txt', content: `${'z'.repeat(300 << 10)}THE END` }),
    hostile: () => {
      tell(HOSTILE)
      begin()
      block({ type: 'tool_use', id: 'evil', name: '<img src=x onerror="document.title=1">', input: { command: `echo \u202Egnp.exe ${'w'.repeat(5000)}` } })
      say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'evil', content: '<script>document.title=1</script>' }] } })
      ask('AskUserQuestion', { questions: [{ question: '<b id="evil">Sure?</b>\u202Eon', header: '<i>', options: [option('<img src=x onerror="document.title=1">', '<script>document.title=1</script>')], multiSelect: false }] })
    },
    hang: () => (begin(), delta('half a')),
    die: () => (begin(), delta('half a'), process.exit(3)),
    stream: () => {
      begin()
      let n = 0
      timer = setInterval(() => delta(`word${++n}${n % 30 ? ' ' : '\n\n'}`), 10)
    },
    show: () => {
      begin()
      block({ type: 'thinking', thinking: 'First I look at the files.' })
      block({ type: 'tool_use', id: 'read1', name: 'Read', input: { file_path: 'src/app.ts' } })
      say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'read1', content: 'export const a = 1' }] } })
      begin()
      block({ type: 'tool_use', id: 'edit1', name: 'Edit', input: { file_path: 'src/app.ts', old_string: 'a = 1', new_string: 'a = 2' } })
      say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'edit1', content: 'No such text', is_error: true }] } })
      tell('## What I found\n\nThe value of `a` is **wrong** in `src/app.ts`. See [the guide](https://example.com/guide).\n\n```ts\nexport const a = 2\n```\n\n1. Change it\n2. Run the tests\n\n| Test | Result |\n|---|---|\n| one | passed |\n')
      finish()
    },
  }
  input.on('line', (text) => {
    const m = JSON.parse(text)
    if (m.type === 'control_request') {
      if (m.request.subtype === 'initialize') return say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } })
      clearInterval(timer)
      return say({ type: 'result', subtype: 'error_during_execution', is_error: true })
    }
    if (m.type === 'control_response') {
      const { request_id, response } = m.response
      const asked = waiting.get(request_id)
      if (!waiting.delete(request_id)) return
      if (response.behavior === 'deny') tell(`refused: ${response.message}`)
      else if (response.updatedInput.answers) tell(`answered ${JSON.stringify(response.updatedInput.answers)}`)
      else {
        if (asked.given.command) execSync(asked.given.command)
        say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: asked.use, content: 'ran it' }] } })
        tell('allowed it')
      }
      return finish()
    }
    if (m.type !== 'user') return
    const words = m.message.content[0].text
    report('UserPromptSubmit')
    keep('user', words)
    if (words.startsWith('run ')) ask('Bash', { command: words.slice(4) })
    else if (Object.hasOwn(WORDS, words)) WORDS[words]()
    else {
      tell(`heard ${words}`)
      finish()
    }
  })
  input.on('close', () => process.exit())
}

const HOSTILE = `<img src=x onerror="document.title=1"> <script>document.title=1</script>

<div id="evil" onclick="document.title=1">a block</div>

[a script](javascript:document.title=1) ![a picture](http://127.0.0.1:9/p.png) [a link](https://example.com/good)

\u202Eturned round\u202C ${'long'.repeat(3000)}

\`\`\`
${'code'.repeat(3000)}
\`\`\``
