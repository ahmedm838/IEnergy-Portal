/* Company structure
   - Every active employee, by sector, then department, then level from
     the top down, as set in the tracker's Settings (sectors, departments,
     levels) and the Employee Database (each person's department and
     level).
   - Open to whoever Settings > Page access lets in (users and admins to
     start with). The names come from employee_directory(), which gives
     everyone's name, title, department and level and nothing more, so
     the page shows the whole company without opening anybody's record.
*/

const $ = (id) => document.getElementById(id)

const state = { sectors: [], departments: [], levels: [], people: [], me: null }

/* Arabic letters folded so a search finds أحمد as احمد, and so on. */
const fold = (s) => String(s ?? '').toLowerCase()
  .replace(/[ً-ْـ]/g, '')
  .replace(/[أإآٱ]/g, 'ا')
  .replace(/ى/g, 'ي')
  .replace(/ة/g, 'ه')

async function load() {
  const supabase = await IEnergyAuth.getClient()
  /* The three small lists are kept in this tab for a while
     (IEnergyAuth.cachedLookup); only the people are asked for every
     time. Wrapped back into { data, error } so the rest reads the same. */
  const lookup = (key, query) => IEnergyAuth.cachedLookup(key, async () => {
    const r = await query
    if (r.error) throw r.error
    return r.data || []
  }).then((data) => ({ data, error: null }), (error) => ({ data: null, error }))
  const [sectors, departments, levels, people] = await Promise.all([
    lookup('cs-sectors', supabase.from('sectors').select('id, name, name_ar, sort_order').order('sort_order').order('id')),
    lookup('cs-departments', supabase.from('departments').select('id, name, name_ar, sector_id, sort_order').order('sort_order').order('id')),
    lookup('cs-levels', supabase.from('employee_levels').select('id, code, name, rank').order('rank', { ascending: false })),
    supabase.rpc('employee_directory'),
  ])
  for (const r of [sectors, departments, levels, people]) if (r.error) throw r.error
  state.sectors = sectors.data || []
  state.departments = departments.data || []
  state.levels = levels.data || []
  state.people = people.data || []
}

const levelOf = (id) => state.levels.find((l) => l.id === id) || null
const rankOf = (p) => levelOf(p.level_id)?.rank ?? -1

function el(tag, cls, text) {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text != null) e.textContent = text
  return e
}

function personRow(p) {
  const row = el('div', 'cs-person')
  if (state.me && p.id === state.me) row.classList.add('is-me')
  const lvl = levelOf(p.level_id)
  const badge = el('span', `cs-level cs-l${lvl?.rank ?? 0}`, lvl?.code || '—')
  badge.title = lvl?.name || 'No level'
  // English name only, on one line. (Search still finds people by
  // their Arabic name.)
  const names = el('div', 'cs-names')
  const name = el('span', 'cs-name', p.name || '')
  name.title = p.name || ''
  names.append(name)
  const title = el('div', 'cs-title', p.title || p.si_title || '')
  row.append(badge, names, title)
  return row
}

function draw() {
  const q = fold($('search').value.trim())
  const tree = $('tree')
  tree.innerHTML = ''
  const matches = (p, dept, sector) => !q || [p.name, p.arabic_name, p.title, p.si_title, String(p.code),
    dept?.name, dept?.name_ar, sector?.name, sector?.name_ar].some((v) => fold(v).includes(q))

  let shown = 0
  const sectorBlocks = [...state.sectors, { id: null, name: 'No sector', name_ar: '' }]
  for (const sector of sectorBlocks) {
    const depts = state.departments.filter((d) => (d.sector_id ?? null) === sector.id)
    if (sector.id === null) depts.push({ id: null, name: 'No department', name_ar: '' })
    const block = el('section', 'cs-sector')
    const head = el('header', 'cs-sector-head')
    head.append(el('h3', '', sector.name))
    const count = el('span', 'cs-count')
    head.append(count)
    block.append(head)
    let inSector = 0
    const grid = el('div', 'cs-depts')
    // Departments led by the most senior people first: compare each
    // department's ranks from the top down (highest level, then the next,
    // and so on), so a department with an L6 comes before one whose top
    // is L5. Vacant departments go last, then by their usual order.
    const ranksOf = (dept) => state.people
      .filter((p) => (p.department_id ?? null) === dept.id)
      .map(rankOf)
      .sort((a, b) => b - a)
    const keyed = depts.map((dept, i) => ({ dept, i, ranks: ranksOf(dept) }))
    keyed.sort((a, b) => {
      if (!a.ranks.length || !b.ranks.length) return (b.ranks.length ? 1 : 0) - (a.ranks.length ? 1 : 0) || a.i - b.i
      for (let k = 0; k < Math.min(a.ranks.length, b.ranks.length); k++) {
        if (a.ranks[k] !== b.ranks[k]) return b.ranks[k] - a.ranks[k]
      }
      return b.ranks.length - a.ranks.length || a.i - b.i
    })
    let deptsShown = 0
    for (const { dept } of keyed) {
      const inDept = state.people.filter((p) => (p.department_id ?? null) === dept.id)
      const people = inDept
        .filter((p) => matches(p, dept, sector))
        .sort((a, b) => rankOf(b) - rankOf(a) || String(a.name).localeCompare(String(b.name)))
      // Every real department is shown, vacant or not. The "No
      // department" bucket only when somebody is in it. While searching,
      // a department with no match shows only if its own name (or its
      // sector's) matches.
      const deptMatches = !q || [dept.name, dept.name_ar, sector.name, sector.name_ar].some((v) => fold(v).includes(q))
      if (!people.length && (dept.id === null || inDept.length || !deptMatches)) continue
      inSector += people.length
      deptsShown++
      const vacant = !inDept.length
      const card = el('div', vacant ? 'cs-dept is-vacant' : 'cs-dept')
      const dh = el('div', 'cs-dept-head')
      dh.append(el('h4', '', dept.name))
      dh.append(el('span', 'cs-count', vacant ? 'Vacant' : String(people.length)))
      card.append(dh)
      if (vacant) card.append(el('div', 'cs-vacant', 'No employees yet'))
      for (const p of people) card.append(personRow(p))
      grid.append(card)
    }
    if (!deptsShown) continue
    count.textContent = `${inSector} ${inSector === 1 ? 'person' : 'people'}`
    block.append(grid)
    tree.append(block)
    shown += inSector
  }

  const total = state.people.length
  $('summary').textContent = q
    ? `${shown} of ${total} people match.`
    : `${total} people in ${state.departments.length} departments across ${state.sectors.length} sectors.`
  $('status').hidden = !!shown || !!tree.children.length
  $('status').textContent = q ? 'Nobody matches that search.' : 'No employees to show yet.'
}

/* The levels in their own panel beside the structure, one under the
   other from the top level down (state.levels is loaded highest rank
   first), each with how many people hold it. */
function drawLevels() {
  const box = $('levels')
  box.innerHTML = ''
  for (const l of state.levels) {
    const item = el('li', 'cs-legend')
    const n = state.people.filter((p) => p.level_id === l.id).length
    item.append(el('span', `cs-level cs-l${l.rank}`, l.code), el('span', 'cs-legend-name', l.name), el('span', 'cs-count', String(n)))
    box.append(item)
  }
}

function fillPageBar() {
  const me = IEnergyAuth.getProfile && IEnergyAuth.getProfile()
  if (!me) return
  state.me = me.id
  const who = $('whoami')
  who.textContent = ''
  who.append(el('span', 'who-name', me.name || ''))
  const LABEL = { super_admin: 'Super admin', admin: 'Admin', finance: 'Finance', user: 'User' }
  const badge = $('roleBadge')
  badge.textContent = (IEnergyAuth.roleName && IEnergyAuth.roleName(me)) || LABEL[me.trackerRole] || me.trackerRole || ''
  badge.className = 'role-badge' + (me.trackerRole === 'super_admin' ? ' is-super' : me.trackerRole === 'admin' ? ' is-admin' : '')
  badge.hidden = false
  const slot = $('themeSlot')
  const toggle = document.querySelector('.theme-toggle')
  if (slot && toggle) slot.appendChild(toggle)
}

async function onAuthed() {
  fillPageBar()
  try {
    await load()
    drawLevels()
    draw()
  } catch (err) {
    $('summary').textContent = ''
    $('status').hidden = false
    $('status').textContent = `Could not load the company structure: ${err.message || err}`
  }
  $('search').addEventListener('input', draw)
}

const out = $('logoutBtn')
out.addEventListener('click', () => {
  out.disabled = true
  out.textContent = 'Signing out…'
  IEnergyAuth.signOutAndLeave('../index.html')
})
IEnergyAuth.ensureAuth({ allowedRoles: ['admin', 'user'], page: 'company-structure', homeHref: '../index.html', onAuthed })
