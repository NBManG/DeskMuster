"""GET /v1/page: what the web page in front says, read by us and not by the model that works on it. Reading only.

Everything runs in a world of its own next to the page's scripts, so a page can neither notice it nor change what the questions mean.
What comes back is still the page's own words and is passed on as text, nothing more.
"""
import ipaddress
import json
import socket
import subprocess
import time
from urllib.parse import urlsplit

import text_zh as zh
from guard import Browser, host

TEXT, FIELDS, VALUE, ADDRESS, FRAMES = 20_000, 200, 2_000, 2_000, 30
LIMIT = 4        # seconds for everything
SLICE = 150      # milliseconds a page may be kept from its own work, for each frame
OWN = ('about:blank', 'chrome://newtab/', 'chrome://new-tab-page/', 'file:///usr/share/deskmuster/start.html')   # nothing is open in these

READ = r'''(TEXT, FIELDS, VALUE, SLICE) => {
  const end = performance.now() + SLICE, tidy = (t) => t.replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  const short = (t) => tidy(String(t || '').replace(/\s+/g, ' ')).slice(0, 200)
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'SELECT', 'INPUT', 'IFRAME', 'FRAME', 'OBJECT', 'EMBED', 'HEAD', 'svg'])
  const parts = [], fields = []
  let length = 0, cut = false, more = false
  const add = (t) => { if (t !== '\n' || parts.at(-1) !== '\n') { parts.push(t); length += t.length } }
  const named = (e) => short([...(e.labels || [])].map((l) => l.innerText).join(' ') || e.getAttribute('aria-label') || e.placeholder || e.getAttribute('data-placeholder') || e.title || e.name || e.id)
  const field = (e, tag) => {
    const type = tag === 'INPUT' ? e.type : tag === 'TEXTAREA' ? 'textarea' : tag === 'SELECT' ? 'select' : 'editor'
    if (['hidden', 'submit', 'button', 'reset', 'image'].includes(type)) { if (type !== 'hidden' && e.value) add(' ' + e.value + ' '); return }
    if (fields.length >= FIELDS) { more = true; return }
    const secret = type === 'password' || /password|one-time-code|cc-csc/.test(e.autocomplete || '') || !['none', ''].includes(getComputedStyle(e).webkitTextSecurity || '')
    const row = { name: named(e), type: secret ? 'password' : type }
    if (secret) row.filled = !!(e.value ?? e.innerText)
    else if (type === 'checkbox' || type === 'radio') row.checked = e.checked
    else {
      const value = tag === 'SELECT' ? [...e.selectedOptions].map((o) => o.text.trim()).join(', ') : type === 'file' ? [...e.files].map((f) => f.name).join(', ') : type === 'editor' ? tidy(e.innerText) : e.value
      row.value = value.slice(0, VALUE)
      if (value.length > VALUE) row.cut = true
    }
    fields.push(row)
  }
  const walk = (nodes) => {
    for (const n of nodes) {
      if (cut) return
      if (length > TEXT || performance.now() > end) { cut = true; return }
      if (n.nodeType === 3) { if (n.data.trim()) add(n.data.replace(/\s+/g, ' ')); else if (length) add(' '); continue }
      if (n.nodeType !== 1) continue
      const tag = n.tagName
      if (tag === 'BR') { add('\n'); continue }
      const style = getComputedStyle(n)
      if (style.display === 'none') continue
      const seen = style.display === 'contents' || n.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })
      if (!seen && style.visibility === 'visible') continue   // inside something hidden a child can be visible again
      if (seen && (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT')) { field(n, tag); continue }
      if (SKIP.has(tag)) continue
      if (seen && n.isContentEditable && !(n.parentElement && n.parentElement.isContentEditable)) { field(n, tag); continue }
      if (!seen) { walk(n.children); continue }
      const block = !/^(inline|contents)/.test(style.display) && !/^table-cell/.test(style.display)
      if (block) add('\n')
      if (tag === 'IMG' && n.alt) add(' [' + short(n.alt) + '] ')
      const given = tag === 'SLOT' ? n.assignedNodes() : []
      walk(given.length ? given : (n.shadowRoot || n).childNodes)
      add(block ? '\n' : /^table-cell/.test(style.display) ? ' | ' : '')
    }
  }
  if (!innerWidth || !innerHeight || !document.documentElement) return null
  walk([document.body || document.documentElement])
  const text = tidy(parts.join(''))
  return { url: location.href, title: document.title, text: text.slice(0, TEXT), cut: cut || text.length > TEXT, fields, more, loaded: performance.timeOrigin / 1000,
    status: performance.getEntriesByType('navigation')[0]?.responseStatus || 0 }
}'''


def place(url):
    """Where a page comes from. What the model wrote itself is no proof of anything, and it can only come from this computer."""
    kind, rest = url.partition(':')[::2]
    if kind in ('file', 'data'):
        return kind
    if kind == 'blob' and not rest.startswith('http') or kind not in ('http', 'https', 'blob'):
        return 'other'
    name = urlsplit(url.removeprefix('blob:')).hostname or ''
    if host(url):
        return 'internet'
    here = {name for name in ('localhost', socket.gethostname())} | set(subprocess.run(['hostname', '-I'], capture_output=True, text=True, timeout=2).stdout.split())
    try:
        own = name in here or name.endswith('.localhost') or ipaddress.ip_address(name).is_loopback or ipaddress.ip_address(name).is_unspecified
    except ValueError:
        own = False
    return 'this-computer' if own else 'local-network'


class Page(Browser):
    loaded, status = None, 0      # when the page that was read came up and what the server said, for bill.py

    def lines(self, link, ends):
        """Requests over one connection, all of them done by the same time."""
        count = 0

        def ask(method, **params):
            nonlocal count
            count += 1
            link.send(json.dumps(dict(id=count, method=method, params=params)))
            while (row := json.loads(link.recv(timeout=max(ends - time.monotonic(), .01)))).get('id') != count:
                pass
            return row.get('result') or {}
        return ask

    def frames(self, tab, ends):
        """What each frame of this process says. A frame that is gone or does not let itself be read is None."""
        from websockets.sync.client import connect
        with connect(tab['webSocketDebuggerUrl'], open_timeout=1, close_timeout=.5, max_size=16 << 20) as link:
            ask = self.lines(link, ends)
            tree, found = [ask('Page.getFrameTree').get('frameTree')], []
            while tree and len(found) < FRAMES:
                here = tree.pop(0)
                if not here:
                    found.append(None)
                    continue
                tree += here.get('childFrames') or []
                world = ask('Page.createIsolatedWorld', frameId=here['frame']['id'], worldName='deskmuster-page').get('executionContextId')
                said = world and ask('Runtime.evaluate', contextId=world, returnByValue=True, timeout=1000,
                                     expression=f'({READ})({TEXT}, {FIELDS}, {VALUE}, {SLICE})')
                found.append((said['result'].get('value') or {}) if said and 'result' in said and 'exceptionDetails' not in said else None)
            return found, bool(tree)

    def read(self):
        """The page in front, or none. state: ok, none (no page is open), silent (it is open and does not answer; only address and title are known)."""
        ends = time.monotonic() + LIMIT
        try:
            tabs = self.tabs()
        except OSError:
            return dict(state='none', page=None, others=[])
        pages = [t for t in tabs if t['type'] == 'page']   # the one used last comes first
        front, silent = None, []
        for tab in pages:
            try:
                found = self.ask(tab, ('Runtime.evaluate', dict(returnByValue=True, timeout=500, expression='document.visibilityState')), timeout=.7)
                if found['result'].get('value') == 'visible':
                    front = tab
                    break
            except Exception:
                silent.append(tab)   # busy, or with a question of its own open
            if time.monotonic() > ends - 1:
                break
        front = front or next(iter(silent), None)
        listed = lambda t: {'url': t['url'][:ADDRESS], 'from': place(t['url']), 'title': t['title'][:300]}
        others = [listed(t) for t in pages if t is not front and t['url'] not in OWN][:20]
        if not front or front['url'] in OWN:
            return dict(state='none', page=None, others=others)
        page = dict(listed(front), text=None, fields=[], cut=False)
        if front in silent:
            return dict(state='silent', page=page, others=others)
        family = [front]
        for tab in family:   # frames of other sites run in processes of their own
            family += [t for t in tabs if t['type'] == 'iframe' and t.get('parentId') == tab['id']]
        parts = []
        for tab in family[:FRAMES]:
            try:
                found, more = self.frames(tab, ends)
            except Exception:
                found, more = [None], False
            if tab is front and found[0] is None:
                return dict(state='silent', page=page, others=others)
            page['cut'] |= more or None in found
            parts += [f for f in found if f]
        if parts:
            self.loaded, self.status = parts[0].get('loaded'), parts[0].get('status') or 0
            page.update({'url': parts[0]['url'][:ADDRESS], 'from': place(parts[0]['url']), 'title': parts[0]['title'][:300]})
        text = ''
        for n, part in enumerate(parts):
            page['fields'] += part['fields']
            page['cut'] |= part['cut'] or part['more']
            if n and part['text']:
                text += zh.EMBEDDED_PAGE + part['url'][:200] + ']\n'
            text += part['text']
        page['cut'] |= len(text) > TEXT or len(page['fields']) > FIELDS or len(family) > FRAMES
        page.update(text=text[:TEXT], fields=page['fields'][:FIELDS])
        return dict(state='ok', page=page, others=others)
