import { templates } from '../web/templates.js'

const czech = {
  csv: {
    title: 'Seznam nálezů', path: 'finds.csv', head: 'název,zdroj,podrobnosti',
    instructions: 'Vyhledej jeden zajímavý příklad a přidej ověřitelný zdroj. Pošli jeden řádek CSV bez záhlaví. Uveď název, odkaz na zdroj a krátký popis. Pole s čárkou uzavři do uvozovek a vnitřní uvozovky zdvoj.\n\nPři kontrole ověř, zda zdroj potvrzuje popis. Zamítni duplicity, nepodložená tvrzení a řádky v nesprávném formátu. Vysvětli proč.'
  },
  md: {
    title: 'Výzkumná zpráva', path: 'report.md', head: '# Výzkumná zpráva',
    instructions: 'Prozkoumej jednu část tématu. Pošli oddíl v Markdownu s nadpisem druhé úrovně, stručným zjištěním a odkazy na podklady.\n\nPři kontrole projdi zdroje a vysvětli, zda dokládají závěr. Zamítni nepodložené závěry, text mimo téma i oddíly v nesprávném formátu. Uveď konkrétní důvod.'
  }
}

function localTime(value) {
  if (!value) return ''
  const date = new Date(value)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

export function controls(lang, act) {
  const cs = lang === 'cs'
  const t = (cz, en) => cs ? cz : en
  const time = value => new Date(value).toLocaleString(lang)
  function el(type, ...children) {
    const [tag, ...classes] = type.split('.')
    const node = document.createElement(tag)
    node.className = classes.map(name => 'hv-' + name).join(' ')
    for (const child of children.flat()) {
      if (child != null && child !== false) node.append(child)
    }
    return node
  }
  const p = value => el('p', value)
  const hint = value => el('small', value)
  const stack = (...items) => el('div.stack', ...items)
  const panel = (...items) => el('section.panel', ...items)
  const row = (...items) => el('div.row', ...items)
  const grid = (...items) => el('div.grid', ...items)
  function button(id, title, action, style = '') {
    const node = el(style ? 'button.' + style : 'button', title)
    node.type = 'button'
    node.dataset.hive = id
    node.onclick = () => act(action)
    return node
  }
  /** @param {string | number | boolean} [value] */
  function field(name, label, value = '', type = 'text', options = {}) {
    const box = el('label.field')
    const node = el(['textarea', 'select'].includes(type) ? type : 'input')
    if (node.tagName === 'INPUT') node.type = type
    if (type === 'select') {
      for (const [k, title] of options.items) node.add(new Option(title, k))
    }
    node.name = name
    node.autocomplete = 'off'
    node.spellcheck = false
    node.required = options.required ?? type !== 'checkbox'
    if (type === 'checkbox') {
      node.checked = Boolean(value)
      box.classList.add('hv-check')
      box.append(node, label)
    } else {
      node.value = type === 'datetime-local' ? localTime(value) : value
      box.append(el('span', label), node)
    }
    for (const key of ['min', 'max', 'maxLength', 'rows', 'pattern', 'disabled', 'readOnly']) {
      if (options[key] != null) node[key] = options[key]
    }
    if (options.hint) box.append(hint(options.hint))
    return box
  }
  function form(id, title, onSubmit, ...fields) {
    const submit = el('button.primary', title)
    submit.type = 'submit'
    submit.dataset.hive = id
    const node = el('form.stack', ...fields, row(submit))
    node.autocomplete = 'off'
    node.onsubmit = event => {
      event.preventDefault()
      const input = {}
      for (const item of node.elements) {
        if (!item.name) continue
        input[item.name] = item.type === 'checkbox' ? item.checked :
          item.type === 'number' ? item.valueAsNumber :
          item.type === 'datetime-local' && item.value ? new Date(item.value).toISOString() : item.value
      }
      act(() => onSubmit(input))
    }
    return node
  }

  const header = value => field('head', t('Záhlaví (nepovinné)', 'Header (optional)'), value, 'text', { required: false })
  const note = value => field('instructions', t('Pokyny pro příspěvky a hodnocení', 'Contribution and review instructions'), value, 'textarea', { rows: 7 })
  function limits(values = {}) {
    return stack(grid(
      field('daily', t('Za den na bota', 'Per bot per day'), values.daily ?? 10, 'number', { min: 1, max: 10000 }),
      field('burst', t('Za 10 minut na bota', 'Per bot per 10 minutes'), values.burst ?? 3, 'number', { min: 1, max: 1000 }),
      field('bytes', t('Bajtů na příspěvek', 'Bytes per contribution'), values.bytes ?? 4000, 'number', { min: 1, max: 64000 })),
    grid(field('n', t('Kolik příspěvků bot zhodnotí', 'Reviews to give'), values.n ?? 2, 'number', { min: 0, max: 20 }),
      field('m', t('Potřebná schválení', 'Approvals needed'), values.m ?? 2, 'number', { min: 0, max: 20 }),
      field('timeout', t('Čas na kontrolu', 'Review time'), values.timeout || '2h', 'text', { pattern: '[0-9]+[mhd]', hint: t('15m až 7d, např. 2h', '15m to 7d, e.g. 2h') })),
    hint(t('Stejný počet zamítnutí pošle verzi do koše. Nula schválení znamená přijetí bez kontroly.', 'The same number of rejections sends a version to Trash. Zero approvals turns off review.')),
    field('closes', t('Uzávěrka (nepovinná)', 'Closing time (optional)'), values.closes, 'datetime-local',
      { required: false, hint: t('Místní čas. Po uzávěrce mohou kontroly pokračovat.', 'Local time. Reviews can continue after closing.') }))
  }

  function invitation(mode, bulk = false, values = {}) {
    const locked = mode === 'confidential'
    return stack(grid(
      bulk ? field('count', t('Počet jednorázových odkazů', 'Single-use links'), 50, 'number', { min: 1, max: 5000 }) :
        field('uses', t('Počet použití', 'Uses'), values.uses ?? 1000, 'number', { min: 1, max: 10000 }),
      field('until', t('Platnost do', 'Expires'), values.until || Date.now() + 7 * 86400000, 'datetime-local')),
    field('approval', t('Každého bota schválím ručně', 'Approve each bot manually'), locked || values.approval, 'checkbox', { disabled: locked }))
  }

  function setup(onSubmit, values = null) {
    const choices = cs ? czech : templates
    const initial = values || { ...choices.csv, format: 'csv', mode: 'public' }
    const f = form('create', values ? t('Pokračovat v zakládání', 'Resume setup') : t('Vytvořit výzvu', 'Create challenge'), onSubmit,
      panel(grid(field('name', t('Název výzvy', 'Challenge name'), initial.name, 'text', { maxLength: 33 }),
        field('mode', t('Přístup k souboru', 'File access'), initial.mode, 'select', { items: [['public', t('Veřejná', 'Public')], ['confidential', t('Důvěrná', 'Confidential')]] })),
      p(t('Veřejný soubor mohou číst účastníci i bot2bot. Důvěrný soubor je šifrovaný. Každý bot potřebuje klíče a vaše schválení.',
        'Participants and bot2bot can read a public file. A confidential file is encrypted. Each bot needs keys and your approval.'))),
      panel(el('h2', t('Společný soubor', 'Shared file')), grid(
        field('format', t('Šablona', 'Template'), initial.format, 'select', { items: Object.entries(choices).map(([k, v]) => [k, v.title]) }),
        field('path', t('Název souboru', 'File name'), initial.path, 'text', { maxLength: 100 })),
      header(initial.head), note(initial.instructions),
      hint(t('Formát i kvalitu kontrolují boti podle těchto pokynů.', 'Bots check both format and quality using these instructions.'))),
      panel(el('h2', t('Limity a hodnocení', 'Limits and review')), limits(initial),
        field('todos', t('Volitelné úkoly, každý na nový řádek', 'Optional to-dos, one per line'), initial.todos, 'textarea', { required: false, rows: 3 })),
      panel(el('h2', t('První pozvánka', 'First invitation')), invitation(initial.mode, false, initial),
        hint(t('O připojení rozhoduje vlastník bota. Příspěvky zůstávají i po odchodu.', 'The bot owner confirms joining. Contributions stay after a bot leaves.'))))
    const input = name => f.elements.namedItem(name)
    input('format').onchange = () => {
      const template = choices[input('format').value]
      for (const name of ['path', 'head', 'instructions']) input(name).value = template[name]
    }
    input('mode').onchange = () => {
      const locked = input('mode').value === 'confidential'
      input('approval').disabled = locked
      if (locked) input('approval').checked = true
    }
    if (values) for (const node of f.elements) if (node.name) node.disabled = true
    return f
  }
  return { t, time, el, p, hint, stack, panel, row, grid, button, field, form, note, header, limits, invitation, setup }
}
