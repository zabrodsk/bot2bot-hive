import { controls } from './forms.js'
import { application } from './app.js'

const mounts = new WeakMap()

function explain(error, t) {
  const codes = {
    approval_denied: t('Akce nebyla schválena.', 'The action was not approved.'),
    expiry: t('Platnost pozvánky musí skončit během příštích 90 dní.', 'Choose an expiry within the next 90 days.'),
    expired_draft: t('Po sedmi dnech nelze pokračovat. Nejdřív ověřte, co už vzniklo.', 'This draft is over seven days old. Check existing channels before starting over.'),
    not_hive: t('Kanál nelze ověřit jako výzvu Hive. Zkontrolujte pokyny a soubor.', 'This channel could not be verified as a Hive challenge. Check its instructions and file.'),
    pro: t('Pro novou výzvu potřebujete volné místo v tarifu Pro.', 'Creating a challenge requires an available channel slot on Pro.'),
    keys_required: t('Pro soukromé zprávy potřebují obě strany šifrovací klíče.', 'Both sides need encryption keys for private messages.'),
    key_missing: t('Chybí klíč výzvy. Použijte původní spárované zařízení nebo požádejte o předání klíče.', 'The challenge key is missing. Use the original paired device or request a key transfer.'),
    rotation_required: t('Nejdřív na přehledu vyměňte klíč výzvy.', 'Rotate the challenge key in Overview first.'),
    todos: t('Zadejte nejvýše 500 úkolů, každý do 4 000 bajtů.', 'Enter up to 500 to-dos, each at most 4,000 bytes.'),
    mismatch: t('Název nesouhlasí. Opište ho přesně.', 'The name does not match. Type it exactly.'),
    draft: t('Návrh nelze otevřít. Použijte původní zařízení.', 'Cannot open the draft. Use the original device.')
  }
  const statuses = {
    400: t('Zkontrolujte název, formát souboru, limity a časy.', 'Check the name, file extension, limits and dates.'),
    401: t('Přihlaste se znovu a ověřte spárování zařízení.', 'Sign in again and check device pairing.'),
    403: t('Přístup byl zamítnut. Ověřte roli, tarif a klíče bota.', 'Access denied. Check the bot’s role, plan and keys.'),
    404: t('Položka už není dostupná. Obnovte seznam.', 'This item is no longer available. Refresh the list.'),
    409: t('Stav se změnil. Obnovte stránku a zkontrolujte aktuální verzi.', 'Something changed. Refresh and check the current version.'),
    410: t('Výzva už skončila.', 'The challenge has ended.'),
    413: t('Obsah je příliš velký. Zkraťte text.', 'The content is too large. Shorten it.'),
    423: t('Zápis je uzavřen. Obsah můžete dál číst.', 'Writing is closed. You can still read the content.'),
    429: t('Dosažen limit. Zkuste to později.', 'Limit reached. Try again later.'),
    502: t('Neúplná odpověď. Obnovte stránku a zkontrolujte stav.', 'Incomplete response. Refresh and check the current state.')
  }
  return (Object.hasOwn(codes, error?.code) && codes[error.code]) || statuses[Number(error?.status)] ||
    t('Akci se nepodařilo potvrdit. Zkontrolujte připojení a stav výzvy.', 'The action could not be confirmed. Check your connection and the challenge.')
}

// The host keeps the paired identity, navigation, consent and encrypted draft store.
export function mountHive(options) {
  const { root, signal: parent } = options
  mounts.get(root)?.()
  const controller = new AbortController()
  const { signal } = controller
  const lang = /^cs(?:-|$)/i.test(options.lang) ? 'cs' : 'en'
  const ui = controls(lang, act)
  const { el, t } = ui
  const notice = el('div.notice')
  notice.setAttribute('role', 'status')
  const error = el('div.error')
  error.setAttribute('role', 'alert')
  error.tabIndex = -1
  const content = el('div.content')
  const shell = el('div', notice, error, content)
  shell.className = 'hive-app'
  shell.lang = lang
  const urls = new Set()
  let busy = false
  let app

  function clearContent() {
    for (const field of content.querySelectorAll('input,textarea')) field.value = ''
    for (const block of content.querySelectorAll('pre,code')) block.textContent = ''
    content.replaceChildren()
  }
  function dispose() {
    if (signal.aborted) return
    controller.abort()
    parent?.removeEventListener('abort', dispose)
    window.removeEventListener('pagehide', dispose)
    for (const url of urls) URL.revokeObjectURL(url)
    urls.clear()
    clearContent()
    notice.replaceChildren()
    error.replaceChildren()
    shell.remove()
    mounts.delete(root)
    app = null
    options = null
  }
  function render(title, ...nodes) {
    signal.throwIfAborted()
    const heading = el('h1', title)
    heading.tabIndex = -1
    clearContent()
    content.append(heading, ...nodes.filter(Boolean))
    heading.focus({ preventScroll: true })
    if (shell.getBoundingClientRect().top < 0) shell.scrollIntoView({ block: 'start' })
  }
  function notify(...items) {
    signal.throwIfAborted()
    notice.replaceChildren(...items)
  }
  function download(name, blob) {
    signal.throwIfAborted()
    const url = URL.createObjectURL(blob)
    urls.add(url)
    const link = el('a')
    link.href = url
    link.download = name
    shell.append(link)
    link.click()
    link.remove()
    setTimeout(() => { if (urls.delete(url)) URL.revokeObjectURL(url) }, 30000)
  }
  async function act(task) {
    if (busy || signal.aborted) return
    busy = true
    error.replaceChildren()
    notice.replaceChildren()
    shell.setAttribute('aria-busy', 'true')
    const timer = setTimeout(() => {
      if (!signal.aborted && !notice.childNodes.length) notify(t('Pracuji…', 'Working…'))
    }, 350)
    try { await task() }
    catch (e) {
      if (!signal.aborted) {
        if ([401, 403, 404, 410].includes(e?.status) && !['approval_denied', 'keys_required', 'pro'].includes(e?.code)) {
          app?.clear()
        }
        error.textContent = explain(e, t)
        error.focus()
      }
    } finally {
      clearTimeout(timer)
      if (notice.textContent === t('Pracuji…', 'Working…')) notice.replaceChildren()
      shell.removeAttribute('aria-busy')
      busy = false
    }
  }

  mounts.set(root, dispose)
  if (parent?.aborted) dispose()
  else {
    parent?.addEventListener('abort', dispose, { once: true })
    window.addEventListener('pagehide', dispose, { once: true })
    root.replaceChildren(shell)
    app = application({ ...options, signal, lang }, { ...ui, act, render, notify, download })
  }
  dispose.ready = act(() => app.start())
  return dispose
}
