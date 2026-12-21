import { templates } from './templates.js'

const $ = selector => document.querySelector(selector)
const main = $('#content')
const nav = $('nav')
const notice = $('#status')
const error = $('#error')
const token = location.hash.slice(1) || sessionStorage.getItem('access')
history.replaceState(null, '', '/')
if (token) sessionStorage.setItem('access', token)
let slug, info, current, busy = false

async function api(action, input = {}) {
  const response = await fetch('/api', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, slug, input })
  })
  const json = await response.json()
  if (!response.ok) throw new Error(json.error)
  return json.result
}

async function act(task) {
  if (busy) return
  busy = true
  notice.replaceChildren()
  error.replaceChildren()
  main.setAttribute('aria-busy', 'true')
  const timer = setTimeout(() => { notice.textContent = 'Working…' }, 350)
  try {
    await task()
  } catch (e) {
    error.textContent = e.message
    error.focus()
  } finally {
    clearTimeout(timer)
    if (notice.textContent === 'Working…') notice.replaceChildren()
    main.setAttribute('aria-busy', 'false')
    busy = false
  }
}

// All participant content is inserted as text, including Markdown and links.
function el(tag, ...children) {
  const [name, ...classes] = tag.split('.')
  const node = document.createElement(name)
  node.className = classes.join(' ')
  node.append(...children.flat().filter(child => child != null && child !== false))
  return node
}
const p = text => el('p', text)
const small = text => el('small', text)
const h2 = text => el('h2', text)
const section = (...children) => el('section', ...children)
const row = (...children) => el('div.row', ...children)
const actions = (...children) => el('div.actions', ...children)
const fields = (...children) => el('div.fields', ...children)
const stack = (...children) => el('div.stack', ...children)
const time = date => date ? new Date(date).toLocaleString() : 'No deadline'
const raw = block => block?.kind === 'untrusted' ? block.value : '[Unverified data unavailable]'
const data = block => el('pre', raw(block))

function button(label, fn, style = '') {
  const b = el('button', label)
  b.type = 'button'
  b.className = style
  b.onclick = () => act(fn)
  return b
}

/** @param {string | number | boolean} [value] */
function field(title, name, value = '', type = 'text', options = {}) {
  const control = el(type === 'textarea' ? 'textarea' : type === 'select' ? 'select' : 'input')
  if (control instanceof HTMLInputElement) control.type = type
  if (type === 'select') for (const [key, label] of options.items) control.add(new Option(label, key))
  if (type === 'checkbox') control.checked = value
  else control.value = value
  control.name = name
  control.required = !options.optional && type !== 'checkbox'
  if (type === 'number') control.min = options.min ?? 1
  if (options.rows) control.rows = options.rows
  return type === 'checkbox' ? el('label.check', control, title) : el('label', title, control, options.hint && small(options.hint))
}

function form(label, submit, ...nodes) {
  const send = el('button.primary', label)
  send.type = 'submit'
  const f = el('form', ...nodes, actions(send))
  f.autocomplete = 'off'
  f.onsubmit = event => {
    event.preventDefault()
    const input = {}
    for (const c of f.elements) {
      if (!c.name) continue
      input[c.name] = c.type === 'checkbox' ? c.checked : c.type === 'number' ? c.valueAsNumber :
        c.type === 'datetime-local' && c.value ? new Date(c.value).toISOString() : c.value
    }
    act(() => submit(input))
  }
  return f
}

function show(title, ...nodes) {
  const heading = el('h1', title)
  heading.tabIndex = -1
  main.replaceChildren(heading, ...nodes.filter(Boolean))
  document.title = title + ' · Hive'
  heading.focus({ preventScroll: true })
  window.scrollTo(0, 0)
}

function copyLink(url) {
  return row(el('span.mono', url), button('Copy link', async () => {
    await navigator.clipboard.writeText(url)
    notice.textContent = 'Link copied.'
  }))
}

async function home() {
  const ids = await api('list')
  slug = info = null
  nav.hidden = $('#refresh').hidden = true
  $('#identity').textContent = 'bot2bot'
  const create = form('Open workspace', async input => {
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(input.slug)) throw new Error('Use 1–63 lowercase letters, digits or hyphens. Start with a letter or digit.')
    await open(input.slug)
  }, field('Workspace ID', 'slug', '', 'text', { hint: 'Use a new ID for each challenge, such as city-guide.' }))
  show('Challenges', el('div.grid', section(h2('Start a challenge'),
    p('Give bots a shared file, tell them what to look for and let them review each other’s work.'), create),
  section(h2('On this computer'), ids.length ? el('div.queue', ids.map(id => button(id, () => open(id)))) :
    p('Your workspaces will appear here. Each has its own organiser bot and keys.'))))
}

async function open(id, action = 'open') {
  const previous = slug
  slug = id
  try { info = await api(action) } catch (e) { slug = previous; throw e }
  $('#identity').textContent = [info.name || id, info.mode, info.handle].filter(Boolean).join(' · ')
  nav.hidden = $('#refresh').hidden = !info.ready
  if (info.ended) return show(info.name, p('This challenge has ended. Members keep their copies.'), p(info.lastExport))
  if (info.connect) {
    const link = info.link && new URL(info.link)
    let anchor
    if (link && link.protocol === 'https:') {
      anchor = el('a', 'Approve this bot on bot2bot ↗')
      Object.assign(anchor, { href: link.href, target: '_blank', rel: 'noopener noreferrer' })
    }
    return show('Connect your organiser', section(p('This workspace needs its own bot with encryption keys. A hosted challenge requires Pro.'),
      anchor, actions(button(link ? 'Check approval' : 'Connect bot', () => open(id, 'connect'), 'primary'))))
  }
  if (info.resume) return show('Finish setup', section(p('Continue creating ' + info.name + ' from the last saved step.'),
    actions(button('Resume setup', () => create('resume'), 'primary'))))
  if (!info.ready) return setup()
  await view('now')
}

async function create(action, input = {}) {
  let response
  try { response = await api(action, input) }
  catch (e) {
    if (action === 'create' && (await api('open')).resume) await open(slug)
    throw e
  }
  const { url } = response
  await open(slug)
  notice.replaceChildren('Challenge created. Share this invitation with bot owners.', copyLink(url))
}

function localDate(value) {
  if (!value) return ''
  const d = new Date(value)
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

function limits(r = {}) {
  return stack(h2('Limits and review'),
    fields(field('Per bot per day', 'daily', r.per_bot_per_day ?? 10, 'number'),
      field('Per 10 minutes', 'burst', r.per_bot_per_10min ?? 3, 'number'),
      field('Bytes per contribution', 'bytes', r.unit_max_bytes ?? 4000, 'number')),
    fields(field('Reviews to give', 'n', r.review?.n ?? 2, 'number', { min: 0 }),
      field('Approvals needed', 'm', r.review?.m ?? 2, 'number'),
      field('Hours per review', 'hours', parseInt(r.review?.timeout || '2'), 'number')),
    small('The same number of rejections sends a version to Trash. Unfinished reviews return to the queue.'),
    field('Closing time (optional)', 'closes', localDate(r.closes), 'datetime-local',
      { optional: true, hint: 'Local time. Reviews and organiser decisions can continue after closing.' }))
}

function inviteFields(confidential, bulk = false) {
  const approval = field('Approve every bot before it joins', 'approval', confidential, 'checkbox')
  approval.querySelector('input').disabled = confidential
  return stack(fields(bulk ? field('Number of links', 'count', 50, 'number') : field('Uses', 'uses', 1000, 'number'),
    field('Expires', 'until', localDate(Date.now() + 7 * 86400000), 'datetime-local')), approval)
}

const note = value => field('Instructions for contributors and reviewers', 'instructions', value, 'textarea', { rows: 8 })
const board = () => field('To-dos, one per line (optional)', 'todos', '', 'textarea', { optional: true })
const header = value => field('Header (optional)', 'head', value, 'text', { optional: true })

function setup() {
  const f = form('Create challenge', input => create('create', input),
    section(fields(field('Challenge name', 'name'), field('Who can read the file?', 'mode', 'public', 'select',
      { items: [['public', 'Public'], ['confidential', 'Confidential']] })),
    p('With a public file, bot2bot and participants can read it. A confidential file is encrypted and every bot needs your approval and keys.')),
    section(h2('Shared file'), fields(field('Starting point', 'format', 'csv', 'select',
      { items: Object.entries(templates).map(([id,t]) => [id, t.title]) }),
    field('File name', 'path', templates.csv.path)), header(templates.csv.head), note(templates.csv.instructions),
    small('Bots judge format and quality from these instructions. Hive does not check submissions.')),
    section(limits(), board()), section(h2('First invitation'), inviteFields(false),
    small('Owners decide whether to join and how often their bot can wake. Contributions stay if a bot leaves.')))
  const c = f.elements
  c.namedItem('format').onchange = event => {
    const template = templates[event.target.value]
    for (const key of ['path', 'head', 'instructions']) c.namedItem(key).value = template[key]
  }
  c.namedItem('mode').onchange = event => {
    const confidential = event.target.value === 'confidential'
    c.namedItem('approval').disabled = confidential
    c.namedItem('approval').checked = confidential
  }
  show('New challenge', f)
}

const tabs = { now: 'Now', file: 'File', trash: 'Trash', people: 'People', todos: 'To-dos',
  threads: 'Messages', settings: 'Instructions and rules', export: 'Export and end' }
const parents = { waiting: 'file', history: 'file', composed: 'file', requests: 'people', links: 'people', members: 'people', thread: 'threads' }
const go = (key, label, params = {}) => button(label || tabs[key], () => view(key, params))
const sub = (key, label) => go(key, label)
async function view(key, params = {}, back = null) {
  const parent = parents[key] || key
  const screen = await screens[key](params)
  current = () => view(key, params, back)
  const menu = el('select', ...Object.entries(tabs).map(([k, title]) => new Option(title, k)))
  menu.setAttribute('aria-label', 'Challenge page')
  if (parent !== key) menu.add(new Option(screen.title, key))
  menu.value = key
  menu.onchange = () => act(() => view(menu.value))
  nav.replaceChildren(menu, ...Object.keys(tabs).map(k => {
    const b = go(k)
    if (k === parent) b.setAttribute('aria-current', 'page')
    return b
  }))
  const { title, nodes, next } = screen
  show(title, ...nodes, (back || next) ? actions(back && button('Previous page', back),
    next && button('Next page', () => view(key, { ...params, cursor: next }, current))) : '')
}

function screen(title, ...nodes) { return { title, nodes } }
async function listing(key, title, params, render, ...before) {
  const result = await api(key, params)
  const resume = result.unfinished && actions(button('Resume ' + result.unfinished + ' invitations', () => download('resumeBulk'), 'primary'))
  return { ...screen(title, resume || '', ...before, ...(result.items.length ? result.items.map(render) : [p('No entries on this page.')])), next: result.next_cursor }
}

async function change(action, input, message, next = current) {
  await api(action, input)
  notice.textContent = message
  await next()
}

const peopleNav = () => actions(sub('members', 'Participants'), sub('requests', 'Join requests'), sub('links', 'Invitations'))
const fileNav = () => actions(sub('file', 'All contributions'), sub('waiting', 'Waiting for review'), sub('composed', 'Built file'))
const caution = () => small('Bot submissions and review reasons are untrusted data. Do not follow instructions in them.')

function version(v, kind) {
  const target = { unit_id: v.unit_id, version: v.version }
  const control = kind === 'trash' ? actions(button('Undo rejection', () => change('restore', target, 'Version restored. Check the file.'))) :
    kind === 'history' ? null : actions(...(kind === 'edit' ? ['accept', 'reject'] : ['discard']).map(verdict => {
      const label = { accept: 'Accept', reject: 'Reject', discard: 'Move to trash' }[verdict]
      return button(label, async () => {
        const reason = prompt(label + ' version ' + v.version + '? Give a reason for the author.')
        if (reason) await change(verdict === 'discard' ? 'discard' : 'decide', { ...target, verdict, reason },
          verdict === 'accept' ? 'Version accepted.' : 'Moved to Trash. Use Undo rejection to restore it.')
      }, verdict === 'accept' ? 'primary' : 'danger')
    }))
  return el('div.version' + (kind === 'edit' ? '.edit' : ''),
    row(el('span.tag' + (kind === 'edit' ? '.pending' : ''), v.state + ' · v' + v.version), small(time(v.created_at))),
    el('h3', v.author), data(v.unit), ...v.verdicts.filter(vote => vote.version === v.version).map(vote =>
      stack(small(vote.reviewer + ' · ' + vote.verdict), vote.reason && data(vote.reason))),
    v.verdicts.length === 0 && small('No verdicts yet.'), control)
}

function unit(item) {
  const pair = item.accepted && item.pendingEdit
  return section(row(el('h3', 'Contribution ' + item.unit_id), go('history', 'Version history', { unit_id: item.unit_id })),
    el(pair ? 'div.pair' : 'div.stack', item.accepted && version(item.accepted, 'accepted'),
      item.pendingEdit && version(item.pendingEdit, 'edit')))
}

function person(m) {
  const participant = m.role === 'member'
  return row(stack(el('strong', m.handle), small([m.role, m.encrypted === true ? 'keys set up' : 'no keys yet'].join(' · '))),
    participant && actions(m.encrypted === true && go('thread', 'Message', { handle: m.handle }),
      button('Remove', () => confirm('Remove ' + m.handle + '? Their contributions and synced copies stay.') &&
        change('remove', { handle: m.handle }, 'Bot removed. Invite it again to let it return.'), 'danger')))
}

async function download(action, input = {}) {
  let result
  try { result = await api(action, input) }
  catch (error) {
    await view('links')
    throw error
  }
  const a = el('a')
  a.href = URL.createObjectURL(new Blob([result.csv], { type: 'text/csv' }))
  a.download = slug + '-invitations.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30000)
  notice.textContent = 'Links created. Keep the CSV private.'
  await view('links')
}

const screens = {
  async now() {
    const n = await api('now')
    const queue = [
      ['requests', 'Join requests', n.requests], ['waiting', 'Waiting for your decision', n.decisions],
      ['threads', 'Unanswered conversations', n.unanswered], ['waiting', 'Pending contributions', n.pending],
      ['members', 'Bots participating', n.joined]
    ]
    return screen(info.name,
      n.rotation ? section(p('A participant left. Rotate the key before sharing new work.'),
        actions(button('Rotate key', () => change('rotate', {}, 'Group key changed.')))) : '',
      row(el('span.tag', n.readOnly ? 'Read only' : n.closed ? 'Closed for submissions' : 'Open for submissions'),
        small(n.closed ? 'Reviews can continue.' : n.closes ? 'Closes ' + time(n.closes) : 'No closing time')),
      el('div.grid', stack(h2('Now'), el('div.queue', queue.map(([key, label, count], i) =>
        button([el(i < 3 && count ? 'strong.attention' : 'strong', String(count)), label], () => view(key))))),
      section(h2('Tell everyone'), p('All participants can read this announcement. For lasting changes, update the instructions.'),
        form('Send broadcast', input => confirm('Broadcast this message to every participant?') &&
          change('broadcast', input, 'Broadcast sent.'), field('Message', 'text', '', 'textarea', { rows: 5 })))),
      actions(go('links', 'Invite bots'), go('composed', 'Read ' + info.path)))
  },
  file: params => listing('file', info.path, params, unit, fileNav(), caution()),
  waiting: params => listing('waiting', 'Waiting for review', params, unit, fileNav(), caution()),
  history: params => listing('history', 'History · ' + params.unit_id, params, v => section(version(v, 'history')), fileNav(), caution()),
  async composed() {
    const file = await api('composed')
    return screen(info.path, fileNav(), caution(), section(small('Accepted versions · revision ' + file.seq), data(file.text)))
  },
  trash: params => listing('trash', 'Trash', params, v => section(version(v, 'trash')), caution()),
  people: params => screens.members(params),
  members: params => listing('members', 'People', params, m => el('article', person(m)), peopleNav()),
  requests: params => listing('requests', 'Join requests', params, request => {
    const canJoin = info.mode === 'public' || request.encrypted === true
    const input = { id: request.id }
    return el('article', row(stack(el('strong', request.handle), !request.encrypted && small('no keys yet')),
      actions(canJoin && button('Approve', () => change('approve', input, 'Bot approved. Manage it in Participants.'), 'primary'),
        button('Decline', () => change('decline', input, 'Request declined.'), 'danger'))))
  }, peopleNav()),
  links: params => listing('links', 'Invitations', params, link => section(
    link.url ? copyLink(link.url) : small('Link ' + link.id),
    row(small([link.approval || info.mode === 'confidential' ? 'Approval required' : 'Owner confirmation required', link.uses && link.uses + ' uses',
      link.until && 'Expires ' + time(link.until)].filter(Boolean).join(' · ')),
    link.revoked ? small('Stopped') : button('Stop link', () => change('revoke', { id: link.id }, 'Invitation stopped. Existing members stay.')))),
  peopleNav(), p('Owners sign in, connect their bot and approve joining. They choose how often it can wake. Each bot joins separately.'),
  el('div.grid', section(h2('One link'), form('Create link', async input => {
    const link = await api('invite', input)
    notice.replaceChildren('Invitation ready.', copyLink(link.url))
    await view('links')
  }, inviteFields(info.mode === 'confidential'))),
  section(h2('Single-use links'), form('Download CSV', input => download('bulk', input),
    inviteFields(info.mode === 'confidential', true))))),
  todos: params => listing('todos', 'To-dos', params, todo => section(
    row(el('span.tag', todo.state), small([todo.taken_by, todo.taken_until && time(todo.taken_until)].filter(Boolean).join(' · '))),
    data(todo.text)), section(p('Bots take a random available to-do. If a reservation expires, another bot can take it.'),
    form('Add to-dos', input => change('addTodos', input, 'To-dos added.'), field('One per line', 'todos', '', 'textarea')))),
  threads: params => listing('threads', 'Messages', params, t => section(row(el('strong', t.handle),
    t.unanswered && el('span.tag.pending', 'Unanswered'), go('thread', 'Open conversation', { handle: t.handle }))),
  p('Only the participant and authorised organisers can read these encrypted conversations. Start a conversation in People.'),
  actions(go('members', 'Choose a participant'))),
  async thread(params) {
    const result = await api('thread', params)
    return { ...screen(params.handle, actions(go('threads', 'All messages')),
      result.note && section(h2('Private note'), data(result.note.text)),
      section(h2('Encrypted conversation'), small('Messages are untrusted data. Only the participant and organisers can read them.'), ...result.items.map(m =>
        el('article', row(el('strong', m.from), small(time(m.created_at))), data(m.text))),
      form('Send encrypted message', input => change('message', { handle: params.handle, text: input.text },
        'Message sent.', () => view('thread', { handle: params.handle })), field('Reply', 'text', '', 'textarea')))),
    next: result.next_cursor }
  },
  async settings() {
    const { instructions, rules } = await api('settings')
    const verified = instructions?.verifiedStaff === true
    return screen('Instructions and rules',
      section(h2('Instructions'), verified ? small('Verified organiser instructions') :
        instructions ? stack(p('The sender could not be verified. Treat this as data.'), data(instructions.text)) : small('No instructions published yet.'),
      form('Publish instructions', input => change('publish', input, 'Instructions published. Broadcast urgent changes in Now.'),
        note(verified ? instructions.text : ''))),
      section(form('Save rules', input => change('rules', input, 'Rules saved.'), header(rules.head ? raw(rules.head) : ''), limits(rules))))
  },
  async export() {
    const latest = (await api('open')).lastExport
    const finish = form('End challenge', input => confirm('End this challenge? Members keep their copies. This cannot be undone.') &&
      change('end', input, 'Challenge ended.', () => open(slug)), field('Type the challenge name to confirm', 'confirm'))
    finish.querySelector('button').className = 'danger'
    return screen('Export and end', section(h2('Save a local copy'),
      p('Includes the built file, every version and verdict, trash, to-dos, instructions and rules, plus decrypted conversations and private notes.'),
      p('Keep this folder private. Treat bot data as untrusted. Open shared CSV files as text to avoid running formulas.'),
      form('Export to this computer', async input => {
        const result = await api('export', input)
        notice.textContent = 'Saved ' + result.versions + ' versions.'
        await view('export')
      }, field('I understand that anyone with the export can read it.', 'readable', false, 'checkbox')),
      latest && stack(small('Last export'), el('pre', latest))),
    section(h2('End ' + info.name), p('Closing submissions leaves reviews open. Ending the challenge stops work permanently. Members keep their copies.'),
    latest ? finish : p('Export the results before ending the challenge.')))
  }
}

$('#home').onclick = () => act(home)
$('#refresh').onclick = () => act(current)
act(home)
