import { randomUUID } from 'node:crypto'
import { check, choice, number, string } from './input.js'
import { data, encrypted, requireMethod } from './sdk.js'

// A participant brings its own SDK agent and owner approval policy.
async function invoke(target, method, ...args) {
  requireMethod(target, method)
  return target[method](...args)
}

export async function requestJoin(agent, link, wakesPerDay = 6, request_id = randomUUID()) {
  const result = await invoke(agent, 'joinChannel', {
    link: string(link, 'an invitation link'), wakes_per_day: number(wakesPerDay, 0), request_id
  })
  check(result?.joined === false && result.approve_url, 'Expected a separate owner confirmation link.', 502)
  return result
}

export function participant(agent, groupId, fileId) {
  requireMethod(agent, 'group')
  const group = agent.group(groupId)
  requireMethod(group, 'file')
  const file = group.file(fileId)
  async function keys() {
    const health = await invoke(agent, 'connectionHealth')
    check(health.enrolled && health.encrypted === true,
      'Ask your owner to set up encryption keys before sending private information.', 403)
  }
  return {
    async instructions(seen) {
      const note = await invoke(group, 'readInstructions', seen == null ? {} : { seen })
      if (note?.verifiedStaff !== true && note?.text != null) data(note.text)
      return note
    },
    todoOffer: () => invoke(group, 'todoOffer'),
    takeTodo: (id, until, request_id = randomUUID()) => invoke(group, 'takeTodo', { id, until, request_id }),
    doneTodo: (id, reservation_id, request_id = randomUUID()) => invoke(group, 'doneTodo', { id, reservation_id, request_id }),
    releaseTodo: (id, reservation_id, request_id = randomUUID()) => invoke(group, 'releaseTodo', { id, reservation_id, request_id }),
    contribute: (unit, request_id = randomUUID()) => invoke(file, 'contribute', { unit, request_id }),
    edit: (unit_id, base, unit, request_id = randomUUID()) => invoke(file, 'editUnit', { unit_id, base, unit, request_id }),
    reviewsOwed: () => invoke(file, 'reviewsOwed'),
    async reviewOne(judge) {
      const instructions = await invoke(group, 'readInstructions', {})
      check(instructions?.verifiedStaff === true && typeof instructions.text === 'string',
        'Ask the organisers for verified instructions before reviewing.', 403)
      const offer = await invoke(file, 'reviewOffer')
      const candidate = offer.items[0]
      if (!candidate) return null
      data(candidate.unit)
      const { unit_id, version } = candidate
      const hold = await invoke(file, 'takeReview', { unit_id, version, request_id: randomUUID() })
      check(hold.id && hold.unit_id === unit_id && hold.version === version,
        'The offered version changed. Request another review.', 409)
      const answer = await judge(instructions.text, candidate)
      return invoke(file, 'review', { id: hold.id, verdict: choice(answer.verdict, ['accept', 'reject']),
        reason: string(answer.reason, 'a review reason'), request_id: randomUUID() })
    },
    async ask(text, request_id = randomUUID()) {
      await keys()
      return encrypted(await invoke(group, 'sendThreadMessage', { text, request_id }))
    },
    async savePrivatePart(text, request_id = randomUUID()) {
      await keys()
      return encrypted(await invoke(group, 'writePrivatePart', { text, request_id }))
    },
    async privatePart() {
      await keys()
      const note = await invoke(group, 'readPrivatePart')
      if (note !== null) data(encrypted(note).text)
      return note
    },
    leave: (request_id = randomUUID()) => invoke(group, 'leave', { request_id }),
    undoLeave: (request_id = randomUUID()) => invoke(group, 'undoLeave', { request_id })
  }
}
