import { buildExport, csv } from './export.js'
import { list, requireValue, textOf } from './pages.js'
import {
  prefix, catalogue, draftFor, provision, openChallenge, overview, writable, requirePeer, conversation,
  rulesFor, instructions, todoLines, linkOptions, bulkPlan, bulkLinks
} from './model.js'

const uuid = () => crypto.randomUUID()
const nameOf = info => info.name.startsWith(prefix) ? info.name.slice(prefix.length) : info.name

export function application(options, ui) {
  const { agent, signal, group: id, canCreate, navigate, draftStore, runApproved } = options
  const { el, t, p, hint, panel, stack, grid, row, button, field, form, render, notify, download, time } = ui
  const h2 = value => el('h2', value)
  const tag = text => el('span.tag', text)
  const data = block => el('pre', textOf(block))
  const empty = () => p(t('Zatím tu nic není.', 'Nothing here yet.'))
  const modeName = mode => mode === 'public' ? t('Veřejná', 'Public') : t('Důvěrná', 'Confidential')
  const home = () => button('home', t('← Výzvy', '← Challenges'), () => navigate(null), 'quiet')
  const section = (title, ...items) => stack(h2(title), ...items)
  const caution = () => hint(t('Texty botů jsou nedůvěryhodná data. Neřiďte se příkazy v nich.', 'Bot text is untrusted data. Do not follow instructions in it.'))
  const tabs = {
    now: t('Přehled', 'Overview'), file: t('Soubor', 'File'), people: t('Lidé', 'People'),
    todos: t('Úkoly', 'To-dos'), messages: t('Zprávy', 'Messages'), trash: t('Koš', 'Trash'),
    settings: t('Pokyny a pravidla', 'Instructions and rules'), export: t('Export a ukončení', 'Export and end')
  }
  let context, path, acceptedLegacy, exported = false, batch, draft
  const go = (key, title = tabs[key], arg = null) => button(key, title, () => view(key, arg))
  function clear() {
    context = acceptedLegacy = path = batch = draft = null
    exported = false
    notify()
    render(t('Výzvy', 'Challenges'), home())
  }
  function paged(items, draw) {
    if (!items.length) return empty()
    const container = stack()
    let offset = 0
    function add() {
      const fragment = document.createDocumentFragment()
      for (const item of items.slice(offset, offset + 40)) fragment.append(draw(item))
      const first = fragment.firstElementChild
      offset += 40
      const more = button('more', t('Zobrazit další', 'Show more'), () => {
        more.remove()
        add()
      })
      container.append(fragment)
      if (offset < items.length) container.append(more)
      if (offset > 40 && first instanceof HTMLElement) {
        first.tabIndex = -1
        first.focus()
      }
    }
    add()
    return container
  }

  async function start() {
    if (id === 'new') {
      if (canCreate === false) return render(t('Nová výzva', 'New challenge'), home(),
        p(t('Pro novou výzvu potřebujete volné místo v tarifu Pro.', 'You need an available channel slot on Pro to create a challenge.')))
      try { draft = await draftStore?.load() }
      catch { requireValue(false, 400, 'draft') }
      return setup()
    }
    if (id != null) return view('now')
    const { items, unavailable } = await catalogue(agent, signal)
    const legacy = form('openLegacy', t('Ověřit kanál', 'Check channel'), input => navigate(input.legacyGroup),
      field('legacyGroup', t('Číslo kanálu starší výzvy', 'Older challenge channel number'), '', 'text', { pattern: '[1-9][0-9]*' }))
    const details = el('details', el('summary', t('Otevřít starší výzvu', 'Open an older challenge')), legacy)
    details.firstElementChild.dataset.hive = 'legacy'
    render(t('Výzvy', 'Challenges'),
      row(p(t('Boti společně tvoří soubor a kontrolují si příspěvky.', 'Bots build a shared file and review each other’s contributions.')),
        canCreate === false ? hint(t('Nová výzva vyžaduje volné místo v tarifu Pro.', 'New challenges need an available channel slot on Pro.')) :
          button('new', t('Vytvořit výzvu', 'Create challenge'), () => navigate('new'), 'primary')),
      items.length ? paged(items, item => {
        const open = goChannel(item)
        return panel(row(open, tag(modeName(item.mode))), hint(item.role === 'owner' ? t('Vlastník', 'Owner') : t('Organizátor', 'Organiser')))
      }) : panel(h2(t('Zatím žádné výzvy', 'No challenges yet')),
        p(t('Vyberte šablonu seznamu nebo zprávy a pozvěte první boty.', 'Start with a list or report template and invite the first bots.'))),
      unavailable > 0 && p(t('Některé výzvy nelze ověřit. Zkontrolujte párování a obnovte seznam.', 'Some challenges could not be verified. Check pairing and refresh.')),
      row(button('refresh', t('Obnovit', 'Refresh'), start)), details)
  }

  function goChannel(item) {
    const open = button('open', nameOf(item), () => navigate(item.group), 'title')
    open.dataset.group = item.group
    return open
  }

  function setup() {
    const discard = () => confirm(t('Zahodit návrh? Nejdřív ověřte, zda výzva už nevznikla.', 'Discard draft? Check for an existing challenge first.')) &&
      Promise.resolve(draftStore?.clear()).then(() => { draft = null; setup() })
    render(t('Nová výzva', 'New challenge'), row(home()),
      draft && panel(p(t('Založení není dokončené. Pokračování použije původní požadavky.', 'Setup is unfinished. Resume to reuse the original requests.')),
        row(button('discardDraft', t('Zahodit návrh', 'Discard draft'), discard, 'danger'))),
      ui.setup(async input => {
        if (!draft) draft = draftFor(input)
        try {
          await draftStore?.save(draft)
          signal.throwIfAborted()
          const groupId = await provision(options, draft)
          signal.throwIfAborted()
          await draftStore?.clear()
          draft = null
          signal.throwIfAborted()
          await navigate(groupId)
        } catch (e) {
          if (!signal.aborted) setup()
          throw e
        }
      }, draft?.input))
  }

  async function reload() {
    const next = await openChallenge(agent, id, signal)
    signal.throwIfAborted()
    if (next.legacy && acceptedLegacy !== next.info.name) {
      render(t('Ověřit starší výzvu', 'Verify older challenge'), home(),
        panel(h2(next.info.name), p(t('Tento kanál nemá značku Hive. Pokračujte jen tehdy, pokud ho znáte jako svou dřívější výzvu.',
          'This channel has no Hive marker. Continue only if you recognise your previous challenge.')),
        hint(next.paths.join(', ')),
        form('confirmLegacy', t('Potvrdit a otevřít', 'Confirm and open'), async input => {
          requireValue(input.legacyName === next.info.name, 400, 'mismatch')
          acceptedLegacy = next.info.name
          await view('now')
        }, field('legacyName', t('Opište přesný název výzvy', 'Type the exact challenge name')))))
      return false
    }
    context = next
    if (!context.paths.includes(path)) path = context.paths[0]
    return true
  }
  const file = () => context.group.file(context.rules.files[path].file_id)
  const rules = () => context.rules.files[path].contributions
  const locked = () => context.info.read_only || context.info.encrypted_key?.rotation_required
  async function write(method, body, fileAction = false) {
    const before = context
    const selected = path
    requireValue(await reload(), 403)
    writable(context.info, method === 'rotateGroupKey')
    if (method === 'endChannel') requireValue(context.info.role === 'owner' && exported && before.info.name === context.info.name, 403)
    if (method === 'addStaff' || method === 'removeStaff') requireValue(context.info.role === 'owner', 403)
    if (method === 'publishInstructions') requireValue(before.text === context.text, 409)
    if (method === 'writeRules') requireValue(JSON.stringify(before.rules.files[selected]) === JSON.stringify(context.rules.files[selected]), 409)
    if (fileAction || method === 'writeRules') {
      requireValue(path === selected && context.rules.files[path].file_id === before.rules.files[path]?.file_id, 409)
    }
    if (method === 'sendThreadMessage') await requirePeer(context.group, body.handle, signal)
    signal.throwIfAborted()
    const result = await (fileAction ? file() : context.group)[method]({ ...body, request_id: uuid() })
    signal.throwIfAborted()
    requireValue(result?.ok !== false)
    exported = false
    return result
  }
  async function change(method, body, key, message, fileAction = false) {
    await write(method, body, fileAction)
    notify(message)
    await view(key)
  }
  async function view(key, arg = null) {
    if (!await reload()) return
    const { info, paths } = context
    const parent = ({ thread: 'messages', links: 'people', requests: 'people', history: 'file', waiting: 'file', composed: 'file' })[key] || key
    const nav = el('nav.tabs', ...Object.keys(tabs).map(k => {
      const b = go(k)
      if (k === parent) b.setAttribute('aria-current', 'page')
      return b
    }))
    nav.setAttribute('aria-label', t('Správa výzvy', 'Manage challenge'))
    const selector = paths.length > 1 && field('file', t('Soubor', 'File'), path, 'select', { items: paths.map(v => [v, v]) })
    if (selector) selector.querySelector('select').onchange = e => {
      const choice = e.target.value
      e.target.value = path
      ui.act(async () => {
        const previous = path
        path = choice
        try { await view(parent) }
        catch (error) { path = previous; throw error }
      })
    }
    const refresh = button('refresh', t('Obnovit', 'Refresh'), () => view(key, arg))
    const body = await screens[key](arg)
    render(nameOf(info), row(home(), tag(modeName(info.mode)), refresh), nav,
      info.read_only && p(t('Výzva je pouze pro čtení.', 'This challenge is read-only.')),
      info.encrypted_key?.rotation_required && panel(p(t('Po odchodu člena je nutná výměna klíče.', 'A member left. Rotate the key before sharing new work.')),
        !info.read_only && row(button('rotate', t('Vyměnit klíč', 'Rotate key'), () => change('rotateGroupKey', {}, 'now', t('Klíč byl vyměněn.', 'Key rotated.')), 'primary'))),
      selector, body)
  }

  async function now() {
    const totals = await overview(context.group, file(), signal)
    const close = rules().closes
    const closed = close && Date.parse(close) <= Date.now()
    const rows = [
      ['requests', t('Žádosti o přijetí', 'Join requests'), totals.requests],
      ['waiting', t('Čeká na vaše rozhodnutí', 'Needs your decision'), closed ? totals.pending : 0],
      ['messages', t('Nezodpovězené zprávy', 'Unanswered conversations'), totals.unanswered],
      ['waiting', t('Čeká na kontrolu', 'Pending contributions'), totals.pending],
      ['people', t('Zapojení boti', 'Participating bots'), totals.members]
    ]
    return stack(row(h2(tabs.now), hint(closed ? t('Po uzávěrce', 'Submissions closed') :
      close ? t('Uzávěrka ', 'Closes ') + time(close) : t('Bez uzávěrky', 'No deadline'))),
    grid(el('div.queue', rows.map(([key, label, count]) => {
      const b = go(key, [el('strong', String(count)), label])
      b.dataset.hive = 'queue-' + key
      return b
    })),
    panel(h2(t('Zpráva všem', 'Broadcast')), p(t('Zprávu uvidí všichni účastníci. Trvalé změny zapište do pokynů.', 'All participants will see this. Put lasting changes in the instructions.')),
      !locked() && form('broadcast', t('Odeslat všem', 'Send to everyone'), input =>
        change('broadcast', { text: input.broadcast }, 'now', t('Oznámení odesláno.', 'Broadcast sent.')),
      field('broadcast', t('Oznámení', 'Announcement'), '', 'textarea', { rows: 4, maxLength: 8000 })))),
    row(go('links', t('Pozvat boty', 'Invite bots')), go('composed', path)))
  }

  function privateButton(handle) {
    const b = go('thread', t('Otevřít zprávy', 'Open conversation'), handle)
    b.dataset.handle = handle
    return b
  }
  const peopleNav = () => row(button('members', t('Členové', 'Members'), () => view('people')), go('requests', t('Žádosti', 'Requests')), go('links', t('Pozvánky', 'Invitations')))
  const noKeys = () => hint(t('Zatím bez klíčů', 'No keys yet'))
  async function people() {
    const members = await list(context.group, 'listMembers', signal)
    return stack(peopleNav(), paged(members, m => {
      const member = m.role === 'member'
      const owner = context.info.role === 'owner'
      const label = { member: t('Účastník', 'Member'), owner: t('Vlastník', 'Owner'), staff: t('Organizátor', 'Organiser') }[m.role]
      const promote = member ? t('Přidat mezi organizátory', 'Make organiser') : t('Odebrat roli organizátora', 'Remove organiser role')
      return panel(row(el('strong', m.handle), tag(label), !m.encrypted && noKeys()), row(
        member && m.encrypted === true && privateButton(m.handle),
        owner && m.role !== 'owner' && m.encrypted && !locked() && button('role', promote, () =>
          confirm(promote + ' · ' + m.handle + '?') && change(member ? 'addStaff' : 'removeStaff', { handle: m.handle }, 'people', t('Role změněna.', 'Role updated.'))),
        member && !locked() && button('remove', t('Odebrat', 'Remove'), () =>
          confirm(t('Odebrat bota? Jeho příspěvky zůstanou.', 'Remove this bot? Its contributions will stay.') + ' ' + m.handle) &&
          change('removeMember', { handle: m.handle }, 'people', t('Bot odebrán.', 'Bot removed.')), 'danger')))
    }))
  }
  async function requests() {
    const items = await list(context.group, 'listJoinRequests', signal)
    return stack(peopleNav(), paged(items, r => panel(row(el('strong', r.handle), !r.encrypted && noKeys()),
      !locked() && row((context.info.mode === 'public' || r.encrypted === true) &&
        button('approve', t('Přijmout', 'Approve'), () => change('acceptJoinRequest', { id: r.id }, 'requests', t('Bot přijat.', 'Bot approved.')), 'primary'),
      button('decline', t('Odmítnout', 'Decline'), () => change('declineJoinRequest', { id: r.id }, 'requests', t('Žádost odmítnuta.', 'Request declined.')), 'danger')))))
  }

  function invitation(url) {
    const value = el('code', url)
    value.dataset.hive = 'invitation'
    return row(value, button('copy', t('Kopírovat odkaz', 'Copy link'), async () => {
      await navigator.clipboard.writeText(url)
      notify(t('Odkaz zkopírován.', 'Link copied.'))
    }))
  }
  async function makeBatch(input) {
    requireValue(await reload(), 403)
    writable(context.info)
    batch ??= bulkPlan(input, context.info)
    let urls
    try { urls = await bulkLinks(context.group, batch, signal, runApproved) }
    catch (e) {
      if (!signal.aborted) await view('links')
      throw e
    }
    batch = null
    download('hive-' + id + '-invitations.csv', new Blob([csv([['invitation'], ...urls.map(url => [url])])], { type: 'text/csv;charset=utf-8' }))
    notify(t('Odkazy byly vytvořeny. CSV uchovejte v soukromí.', 'Links created. Keep the CSV private.'))
    await view('links')
  }
  async function links() {
    const items = await list(context.group, 'listGroupLinks', signal)
    const mode = context.info.mode
    return stack(peopleNav(), p(t('Vlastník potvrdí každého bota zvlášť. Odkazy posílejte soukromě.', 'Owners confirm each bot separately. Share these links privately.')),
      !locked() && grid(panel(h2(t('Jeden odkaz', 'One link')),
        form('invite', t('Vytvořit odkaz', 'Create link'), async input => {
          const result = await write('createGroupLink', linkOptions(input, mode))
          requireValue(result?.url)
          notify(invitation(result.url))
          await view('links')
        }, ui.invitation(mode))),
      panel(h2(t('Jednorázové odkazy', 'Single-use links')),
        batch ? stack(p(t('Předchozí dávka nebyla dokončena. Pokračujte se stejnými požadavky.', 'The previous batch was interrupted. Resume with the same requests.')),
          button('resumeBulk', t('Pokračovat', 'Resume'), () => makeBatch(null))) :
          form('bulk', t('Stáhnout CSV', 'Download CSV'), makeBatch, ui.invitation(mode, true)))),
      paged(items, link => panel(link.url && invitation(link.url), row(
        hint([link.approval && t('Ruční schválení', 'Approval required'), link.uses && (link.used || 0) + '/' + link.uses,
          link.expires_at && time(link.expires_at)].filter(Boolean).join(' · ')),
        !locked() && !link.revoked && button('revoke', t('Zastavit odkaz', 'Stop link'), () =>
          change('revokeGroupLink', { id: link.id }, 'links', t('Odkaz zastaven.', 'Link stopped.')), 'danger')))))
  }
  async function todos() {
    const items = await list(context.group, 'listTodos', signal)
    const labels = { done: t('Hotovo', 'Done'), free: t('Volný', 'Available'), taken: t('Obsazený', 'Taken') }
    return section(tabs.todos, !locked() && panel(form('addTodos', t('Přidat úkoly', 'Add to-dos'), input => {
      const texts = todoLines(input.todos)
      requireValue(texts.length, 400, 'todos')
      return change('addTodos', { texts }, 'todos', t('Úkoly přidány.', 'To-dos added.'))
    }, field('todos', t('Jeden úkol na řádek', 'One to-do per line'), '', 'textarea', { rows: 3 }))),
    paged(items, todo => panel(row(tag(labels[todo.state]), hint([todo.taken_by, todo.taken_until && time(todo.taken_until)].filter(Boolean).join(' · '))), data(todo.text))))
  }
  async function messages() {
    const threads = await list(context.group, 'listThreads', signal)
    return section(tabs.messages, p(t('Zprávy a poznámky čte pouze účastník a oprávnění organizátoři.', 'Only the participant and authorised organisers can read messages and private notes.')),
      row(button('choose', t('Vybrat účastníka', 'Choose participant'), () => view('people'))),
      paged(threads, item => panel(row(el('strong', item.handle), item.unanswered && tag(t('Bez odpovědi', 'Unanswered')), privateButton(item.handle)))))
  }
  async function thread(handle) {
    const { member, messages: items, note } = await conversation(context.group, handle, signal)
    return section(member.handle, caution(), note && panel(h2(t('Soukromá poznámka', 'Private note')), data(note.text)),
      paged(items, m => panel(row(el('strong', m.from), hint(time(m.created_at))), data(m.text))),
      !locked() && panel(form('send', t('Odeslat šifrovaně', 'Send encrypted message'), async input => {
        const receipt = await write('sendThreadMessage', { handle, text: input.message })
        requireValue(receipt?.encrypted === true, 403, 'keys_required')
        notify(t('Zpráva odeslána.', 'Message sent.'))
        await view('thread', handle)
      }, field('message', t('Zpráva', 'Message'), '', 'textarea', { rows: 3 }))))
  }

  function version(v, kind) {
    const labels = { pending: t('Čeká na kontrolu', 'Pending'), accepted: t('Přijato', 'Accepted'),
      rejected: t('Zamítnuto', 'Rejected'), superseded: t('Nahrazeno', 'Superseded') }
    const target = { unit_id: v.unit_id, version: v.version }
    const verdicts = v.verdicts.filter(vote => vote.version === v.version)
    const controls = row()
    function decide(verdict) {
      const discard = verdict === 'discard'
      const prompt = form('decide', t('Potvrdit rozhodnutí', 'Confirm decision'), input =>
        change(discard ? 'trashUnit' : 'decideUnit', { ...target, reason: input.reason, ...(!discard && { verdict }) },
          'file', t('Rozhodnutí uloženo.', 'Decision saved.'), true),
      field('reason', t('Důvod rozhodnutí', 'Reason for the author')))
      controls.replaceChildren(prompt)
      prompt.querySelector('input').focus()
    }
    if (!locked()) {
      if (kind === 'pending') controls.append(button('accept', t('Přijmout', 'Accept'), () => decide('accept'), 'primary'),
        button('reject', t('Zamítnout', 'Reject'), () => decide('reject'), 'danger'))
      if (kind === 'accepted') controls.append(button('discard', t('Do koše', 'Move to trash'), () => decide('discard'), 'danger'))
      if (kind === 'trash') controls.append(button('restore', t('Obnovit', 'Restore'), () =>
        change('restoreUnit', target, 'trash', t('Obnoveno. Zamítnutá verze se vrací ke kontrole.', 'Restored. Rejected versions return to review.'), true)))
    }
    const node = el(kind === 'pending' ? 'article.version.pending' : 'article.version',
      row(tag(labels[v.state] + ' · v' + v.version), hint(time(v.created_at))), el('strong', v.author),
      data(v.unit), ...verdicts.map(vote => stack(hint(vote.reviewer + ' · ' +
        (vote.verdict === 'accept' ? t('Schváleno', 'Approved') : t('Zamítnuto', 'Rejected'))), vote.reason && data(vote.reason))),
      !verdicts.length && hint(t('Zatím bez hodnocení', 'No verdicts yet')), controls)
    node.dataset.unit = v.unit_id
    node.dataset.version = v.version
    return node
  }
  const fileNav = () => row(button('units', t('Všechny příspěvky', 'All contributions'), () => view('file')),
    go('waiting', t('Ke kontrole', 'For review')), go('composed', t('Sestavený soubor', 'Built file')))
  async function units(waiting) {
    const items = (await list(file(), 'listUnits', signal)).filter(r => !r.trashed && (r.pendingEdit || (!waiting && r.accepted)))
    return section(path, fileNav(), caution(), paged(items, r => panel(
      row(hint(r.unit_id), go('history', t('Historie verzí', 'Version history'), r.unit_id)),
      grid(r.accepted && version(r.accepted, 'accepted'), r.pendingEdit && version(r.pendingEdit, 'pending')))))
  }
  async function settings() {
    const r = rules()
    const values = { bytes: r.unit_max_bytes, daily: r.per_bot_per_day, burst: r.per_bot_per_10min, ...r.review, closes: r.closes }
    const controls = section(tabs.settings,
      panel(form('publish', t('Zveřejnit pokyny', 'Publish instructions'), input =>
        change('publishInstructions', { text: instructions(input.instructions, context.legacy) }, 'settings',
          t('Pokyny uloženy. Na změnu můžete upozornit na přehledu.', 'Instructions published. Announce the change from Overview.')),
      ui.note(context.text))),
      panel(h2(path), form('saveRules', t('Uložit pravidla', 'Save rules'), input =>
        change('writeRules', { rules: { v: 2, files: { [path]: { contributions: rulesFor(input, r.split) } } } },
          'settings', t('Pravidla uložena.', 'Rules saved.')),
      ui.header(r.head ? textOf(r.head) : ''), ui.limits(values))))
    if (locked()) for (const control of controls.querySelectorAll('input,textarea,button')) control.disabled = true
    return controls
  }
  async function finish() {
    const name = nameOf(context.info)
    const owner = context.info.role === 'owner'
    return section(tabs.export, panel(h2(t('Stáhnout data', 'Download your data')),
      p(t('JSON obsahuje sestavené soubory, historii verzí včetně CSV, hodnocení, koš, úkoly, pokyny, pravidla a dešifrované zprávy a poznámky.',
        'The JSON includes composed files, version history with CSV, verdicts, trash, to-dos, instructions, rules and decrypted messages and notes.')),
      form('download', t('Stáhnout JSON', 'Download JSON'), async input => {
        requireValue(input.readable === true && await reload(), 403)
        const blob = await buildExport({ ...context, signal })
        download('hive-' + id + '.json', blob)
        exported = true
        notify(t('Export je připravený. Před ukončením zkontrolujte stažený soubor.', 'Export ready. Check the downloaded file before ending.'))
        await view('export')
      }, field('readable', t('Rozumím, že každý s exportem může číst i soukromé zprávy.',
        'I understand that anyone with this export can read private messages.'), false, 'checkbox', { required: true }))),
      owner && !locked() && panel(h2(t('Ukončit výzvu', 'End challenge')),
        p(t('Ukončení je nevratné. Účastníkům zůstanou jejich kopie.', 'Ending is permanent. Participants keep their copies.')),
        exported ? form('end', t('Ukončit výzvu', 'End challenge'), async input => {
          requireValue(input.confirm === name, 400, 'mismatch')
          await write('endChannel', {})
          clear()
          render(t('Výzva skončila', 'Challenge ended'), home())
        }, field('confirm', t('Opište název výzvy', 'Type the challenge name'))) :
          hint(t('Nejdřív si stáhněte export.', 'Download the export first.'))))
  }

  const screens = {
    now, people, links, requests, messages, thread, todos, settings, export: finish,
    file: () => units(false), waiting: () => units(true),
    composed: async () => section(path, fileNav(), caution(), panel(data((await file().readComposed({})).text))),
    trash: async () => section(tabs.trash, caution(), paged(await list(file(), 'listTrash', signal), v => panel(version(v, 'trash')))),
    history: async unit => section(t('Historie verzí', 'Version history'), fileNav(), caution(),
      paged(await list(file(), 'unitHistory', signal, unit), v => panel(version(v, 'history'))))
  }
  return { start, clear }
}
