import { templates } from '../web/templates.js'

export class HiveError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

export function check(condition, message, status = 400) {
  if (!condition) throw new HiveError(message, status)
}

export function string(value, label, bytes = 65536) {
  check(typeof value === 'string' && value.trim() && Buffer.byteLength(value) <= bytes,
    `Enter ${label} (up to ${bytes.toLocaleString('en-US')} bytes).`)
  return value
}

export function number(value, min = 1, max = Number.MAX_SAFE_INTEGER) {
  check(Number.isSafeInteger(value) && value >= min && value <= max, `Enter a whole number between ${min} and ${max}.`)
  return value
}

export function choice(value, options) {
  check(options.includes(value), `Choose ${options.join(' or ')}.`)
  return value
}

export function todos(value = '') {
  check(typeof value === 'string', 'Paste one to-do per line.')
  return value.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
}

function date(value) {
  check(typeof value === 'string' && Number.isFinite(Date.parse(value)), 'Choose a valid date and time.')
  return new Date(value).toISOString()
}

export function invitation(input, mode, bulk = false) {
  const until = date(input.until || new Date(Date.now() + 7 * 86400000).toISOString())
  const duration = Date.parse(until) - Date.now()
  check(duration > 0 && duration <= 90 * 86400000, 'Set an expiry within the next 90 days.')
  return {
    ...(bulk ? { count: number(input.count, 1, 5000) } : { uses: number(input.uses ?? 1000) }),
    until, approval: mode === 'confidential' || input.approval === true
  }
}

export function rules(input, split) {
  const head = input.head ?? ''
  check(typeof head === 'string' && !/[\r\n]/.test(head), 'Use a single header line.')
  return {
    ...(head && { head }), split,
    unit_max_bytes: number(input.bytes ?? 4000),
    per_bot_per_day: number(input.daily ?? 10),
    per_bot_per_10min: number(input.burst ?? 3),
    review: { n: number(input.n ?? 2, 0), m: number(input.m ?? 2), timeout: number(input.hours ?? 2) + 'h' },
    ...(input.closes && { closes: date(input.closes) })
  }
}

export function setup(input) {
  const name = string(input.name, 'a challenge name', 240).trim()
  const mode = choice(input.mode, ['public', 'confidential'])
  const format = choice(input.format, ['csv', 'md'])
  const template = templates[format]
  const path = input.path ?? template.path
  check(typeof path === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_ -]{0,100}\.(csv|md)$/.test(path)
    && path.endsWith('.' + format), `Choose a simple .${format} filename without directories.`)
  return {
    name, mode, path, rules: rules({ head: template.head, ...input }, format === 'csv' ? 'line' : 'section'),
    instructions: string(input.instructions ?? template.instructions, 'instructions'),
    texts: todos(input.todos), link: invitation(input, mode)
  }
}
