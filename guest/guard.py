"""Second line behind the rules given to the model: decides from what is really on the screen whether an action needs a person.

NOCA hands the approval function only a tool name and arguments. This module looks up what the element number, reference or
screen position stands for, right before the action: the button's text, its form, the page address, amounts of money.
Four kinds stop: pay, send, login, delete. A longer text or a file for a web site the task does not name stops too. It reads the screen only and never acts. It is a net with holes, not a proof.
"""
import guard_zh as labels
from guard_zh import (
    WORDS, MONEY, PRICE_RANGE, PRICE_INFO, PAID_ACTION, PRICE, PAY_LINK,
    SUMMARY, QUIET, NAVIGATION, AMBIGUOUS, DEED, PLAIN, SUBMIT,
    WRITES,
)
from contextlib import suppress
import fnmatch
import ipaddress
import itertools
import json
import os
import re
import subprocess
import sys
import time
import unicodedata
import urllib.error
import urllib.request
from urllib.parse import unquote, unquote_plus, urlsplit
from pathlib import Path

import text_zh as zh
import dm_machine
import dialogs
import opening
from kept import HOME, Kept, There

CDP = 'http://127.0.0.1:35427'
URLS = dict(pay=r'/(pay|payment|checkout|check-out|cashier|order/confirm|billing)\b', login=r'/(login|log-in|signin|sign-in|sign-up|register|oauth2?|sso|passport)\b',
            send=r'/(compose|send|publish)\b', delete=r'/(delete|remove)\b')
URLS = {kind: re.compile(words, re.I) for kind, words in URLS.items()}


def payment_link(label):
    words = clean_label(PRICE.sub(' ', unicodedata.normalize('NFKC', label)))
    return PAY_LINK.fullmatch(words) or DEED.fullmatch(words) or PAY_LINK.fullmatch(words.replace(' ', ''))


def priced(label):
    text = unicodedata.normalize('NFKC', label).strip()
    return MONEY.search(text) and not PRICE_RANGE.fullmatch(text)


# The name of a program, not the same letters inside a path or a file name: `-path ~/.local/share/Trash` deletes nothing, ~/.ssh and
# mail.txt send nothing. A program path may also be quoted, stored in a variable, or started by a wrapper.
WRAPPER = re.compile(r'\b(?:sudo|env|exec|eval|nohup|command|xargs|timeout|nice|setsid|stdbuf|watch|systemd-run|if|while|then|do|execdir)\b|\b\w+=\S+|\*', re.I)


def program(names):
    # Look for a program name first. Only inspect its path when we actually find one.
    return (rf'(?:(?<![\w./])|(?<=bin/)|(?<=\.)(?=\w+\s*\()|(?P<path>/))(?:{names})\b'
            r'(?!/|\.(?:txt|md|csv|json|xml|html?|pdf|docx?|xlsx?|pptx?|od[tsp]|eml|log|py|sh|js|png|jpe?g|zip|tar|gz)\b)')


TRASH = re.compile(r'\b[Tt]rash\b')
MOVES = re.compile(r'\b(?:mv|rsync|move|renames?|renameSync)\b|\.replace\b|\bln\s+-f\b|:\s*>')
SHELL = dict(
    delete=re.compile(r'(?<!--)' + program(r'rm|rmdir|unlink|shred|trash(?!-list)|truncate') + r'|\.(rm|rmdir|unlink|truncate|trash)\b\s*[(),\]]|'
                      r'-delete\b|os\.(remove|unlink|rmdir)|shutil\.rmtree', re.I),
    send=re.compile(program(r'sendmail|mailx?|mutt|msmtp|scp|sftp|rsync|ftp|ssh|ncat|nc|telnet') + r'|\bgit\s+push\b|smtplib|requests\.(post|put|patch|delete)', re.I),
    # Never allowed and never asked: a person cannot judge it, and a yes would open the way to the programs that ask.
    # Driving the browser or the mouse from a command would go around the checks below.
    forbidden=re.compile(r'35427|'
                       # The name alone is not enough, a list of programs to look for may hold it: what it is told to do counts.
                       r'\bxdotool["\']?\s+-\s*($|[<|;&])|'
                       r'\bydotool["\']?\s+(key|type|click|mousemove|stdin|recorder|bakers)\b|\bxte\s+(-|["\']?(key|str|mouse|sleep|usleep))|'
                       r'XTEST|Input\.dispatch|import\s+pyautogui|'
                       # Pressing through the accessibility bus goes around the checks as well, and freezes a program that opens a dialog.
                       r'(?is:atspi\b.*\bdo_?action)|\b(import|from)\s+dogtail\b|'
                       # The three controllers, this daemon and its model bridge, their keys and records. An address has to
                       # stand next to the port: 8000 alone is just a number.
                       # If a space is the separator, take the first one. Trying every split of long padding is quadratic.
                       r'(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|::1\]?|10\.0\.2\.15|\bnc\s+\S+|/dev/tcp/[^/\s]+)["\']?(?:\s*[:,/]|[^\S ]* )\s*["\']?(800[012]|8070|8090)\b|'
                       r'\bnoca/(token|key\.pem)|NOCA_SERVICE|share/deskmuster/noca|qemu_fw_cfg|\bdaemon\.py\b|\bdeskmuster\.(service|socket)\b|'
                       r'/proc/[^/\s]+/(mem|environ)\b|\b(ptrace|gdb|gcore)\b'))


# When a command and its argument can be arbitrarily far apart, scan the rest only once.
END = re.compile(r'[;&|\n]')
END_COMMAND = re.compile(r'[;&|]')
LINE = re.compile(r'\n')
FETCH = [(re.compile(name, re.I), re.compile(arg, re.I)) for name, arg in (
    (r'\bcurl\b', r'\s-((?-i:[A-Za-z]*[dFT])|[A-Za-z]*X\s*["\']?(POST|PUT|PATCH|DELETE))|--(data|form|upload|json|request)'),
    (r'\bwget\b', r'--(post|method|body)'), (r'urlopen\(', 'data='))]
DRIVE = re.compile(r'\bxdotool["\']?\s+(?!get|search|version|help)')
ACTION = re.compile(r'\b(key(down|up)?|type|click|mouse\w+|window\w+|set_\w+|behave\w*|exec)\b')


def paired(command, first, second, boundary=None):
    start = 0
    while hit := first.search(command, start):
        stop = boundary and boundary.search(command, hit.end())
        if second.search(command, hit.end(), stop.start() if stop else len(command)):
            return hit
        if not stop:
            break
        start = stop.end()
    return None


def shell_hit(kind, command):
    if kind == 'forbidden':
        return (SHELL[kind].search(command) or paired(command, DRIVE, ACTION, END)
                or paired(command, re.compile(r'\bxdotool\s+search\b'), re.compile(r'\b(key|type|click|mousemove|windowactivate)\b'), LINE))
    if kind == 'send':
        for name, argument in FETCH:
            if hit := paired(command, name, argument):
                return hit
    if kind == 'delete' and TRASH.search(command) and (move := MOVES.search(command)):
        return move
    start = 0
    for hit in SHELL[kind].finditer(command):
        if not hit['path']:
            return hit
        # If the previous path was just an argument, no wrapper preceded it. Don't scan that part again.
        prefix = END.split(command[start:hit.start() + 1])[-1]
        *before, path = prefix.rsplit(None, 1)
        if not before or WRAPPER.search(before[0]) or re.search(r'''[('"`={]''', before[0][-1] + path):
            return hit
        start = hit.start()
    return None


# An outer closing quote before &&, ; or | does not start another part of the filename.
WORD = r'''(?:[^\s"';&|()<>`]|(?!(?<=\S)["'][ \t]*[;&|])(?:"[^"\n]*"|'[^'\n]*'))+'''
ARG = r'''(?:\\.|"[^"\n]*"|'[^'\n]*'|[^\s\\"';&|()<>])+'''   # the same, with \\ before a space
RM = re.compile(rf'\brm((?:[ \t]+(?!\d?>){WORD})+)')
RM_END = re.compile(r'''['"](?:\s|[;&|]|$)|\s*(?:$|[;&|\n)]|\d?>)''')
SCRIPT = re.compile(r'\.(sh|bash|py|pl|rb|js|mjs|desktop)$')

LOOK = r'''function() {
  // Named form controls can shadow even "elements", "action", "innerText" and methods.
  const read = (el, key) => Reflect.get(Object.getPrototypeOf(el), key, el)
  const closest = (el, selector) => Element.prototype.closest.call(el, selector)
  const clean = (t) => (t || '').replace(/\s+/g, ' ').trim()
  const el = read(this, 'nodeType') === 1 ? this : read(this, 'parentElement')
  if (!el) return null
  const hit = closest(el, 'iframe,frame,object,embed,button,a,input,select,textarea,label,summary,[role=button],[role=link],[role=menuitem],[onclick]') || el
  const attr = key => Element.prototype.getAttribute.call(hit, key)
  const tag = read(hit, 'tagName').toLowerCase(), type = read(hit, 'type') || ''
  const value = tag === 'input' && /^(button|submit|reset|image)$/.test(type) ? read(hit, 'value') : ''
  const label = clean([...new Set([read(hit, 'innerText'), value, attr('aria-label'), attr('title'), attr('alt')].filter(Boolean))].join(' ')).slice(0, 200)
  const said = [read(hit, 'innerText'), attr('aria-label'), attr('title'), ...[...Element.prototype.querySelectorAll.call(hit, 'img[alt]')].map(e => e.alt)].map(clean).filter(Boolean).slice(0, 6)
  const form = 'form' in Object.getPrototypeOf(hit) ? read(hit, 'form') : closest(hit, 'form')
  const box = closest(hit, 'form,dialog,[role=dialog],[role=alertdialog]') || form
  const text = box ? clean(read(box, 'innerText')) : ''
  const near = read(hit, 'parentElement')
  const doc = read(hit, 'ownerDocument')
  const controls = form ? [...read(form, 'elements')] : []
  const submit = controls.find(e => (e.tagName === 'BUTTON' && e.type === 'submit') || (e.tagName === 'INPUT' && /submit|image/.test(e.type)))
  let password = false, payment = false, card = false, hidden = ''
  for (const e of controls) {
    if (e.tagName !== 'INPUT' || /^(button|submit|reset|image)$/.test(e.type)) continue
    const name = [e.autocomplete, e.name, e.id, e.placeholder, e.getAttribute('aria-label'), ...[...(e.labels || [])].map(l => l.innerText)]
      .join(' ').toLowerCase().replace(/[\s_-]/g, '')
    // Chinese forms also use local names for card numbers and amounts.
    const isCard = /cardnumber|ccnum|creditcard|cardno|''' + labels.CARD + r'''/.test(name)
    const isPassword = e.type === 'password'
    if (!isPassword && !isCard && !/amount|''' + labels.AMOUNT + r'''/.test(name)) continue
    if (e.type === 'hidden' || !e.checkVisibility({checkOpacity: true, checkVisibilityCSS: true})) {
      hidden = isPassword ? 'login' : 'pay'
    } else if (isPassword) password = true
    else {
      payment = true
      card ||= isCard
    }
  }
  const all = selector => [...Document.prototype.querySelectorAll.call(doc, selector)]
  // What is drawn in a frame starts inside its border and padding, and may be drawn larger or smaller than it is.
  const r = /^(iframe|frame|object|embed)$/.test(tag) && hit.getBoundingClientRect(), style = r && getComputedStyle(hit)
  const offset = r && [[r.left, r.width / hit.offsetWidth, hit.clientLeft + parseFloat(style.paddingLeft)],
    [r.top, r.height / hit.offsetHeight, hit.clientTop + parseFloat(style.paddingTop)]]
  const size = r && [hit.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
                     hit.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)]
  const center = r && [hit.offsetWidth / 2 - offset[0][2], hit.offsetHeight / 2 - offset[1][2]]
  const editable = read(hit, 'isContentEditable')
  const buttonsNear = root => [...Element.prototype.querySelectorAll.call(root, 'button,input[type=submit],[role=button]')]
    .filter(e => e.getClientRects().length).map(e => e.innerText || e.value || e.getAttribute('aria-label') || e.title).join(' | ')
  let nearby = ''
  if (editable || tag === 'input' || tag === 'textarea') {
    for (let p = near, i = 0; p && i < 3; p = read(p, 'parentElement'), i++) {
      nearby = buttonsNear(p)
      if (nearby || p === box || read(p, 'tagName') === 'BODY') break
    }
  }
  // How much is written in a box, and its line breaks: characters, or elements in an editor of its own.
  const written = tag === 'textarea' || tag === 'input' ? hit.value : editable ? read(hit, 'innerText') || '' : ''
  const count = pattern => (written.match(pattern) || []).length
  const filled = [count(/[^\s\u200b\ufeff]/g), count(/\n/g), editable ? Element.prototype.querySelectorAll.call(hit, 'br,div,p,li').length : 0]
  // The browser itself keeps a form back while a field is wrong, and a button that is switched off does nothing.
  // A script behind any other button or link asks nobody.
  const native = tag === 'button' ? hit.type === 'submit' : tag === 'input' && !/^(button|reset)$/.test(hit.type)
  const valid = form && native && !read(form, 'noValidate') && !(submit && submit.formNoValidate) ? !Element.prototype.matches.call(form, ':invalid') : true
  const dead = Element.prototype.matches.call(hit, ':disabled')
  // A form that only looks something up: one text field, and it says so.
  const typed = form ? [...read(form, 'elements')].filter((e) => /^(INPUT|TEXTAREA)$/.test(e.tagName) && !/^(hidden|submit|button|image|reset|checkbox|radio)$/.test(e.type)) : tag === 'input' ? [hit] : []
  const search = typed.length === 1 && (!form || read(form, 'method') === 'get') && (typed[0].type === 'search' || !!(form && Element.prototype.matches.call(form, '[role=search]'))
    || /^(q|wd|kw|query|keywords?|search\w*|term)$/i.test(typed[0].name || typed[0].id) || /''' + labels.SEARCH + r'''|\bsearch\b/i.test([typed[0].placeholder, typed[0].getAttribute('aria-label'), typed[0].title].join(' ')))
  // A search form of a page: whatever else stands in it, sending it off only looks something up. 'said': it calls itself a search; 'named': only its field is called q or the like.
  // The browser reports GET for a form that says nothing, a chat box run by a script too. So GET is written there, or an address that is not this very page.
  const finds = (() => {
    const own = key => (Element.prototype.getAttribute.call(form, key) || '').trim()
    if (!form || !search || typed[0].type === 'password' || attr('formaction') || attr('formmethod') || (submit && (submit.hasAttribute('formaction') || submit.hasAttribute('formmethod')))) return ''
    const has = selector => !!Element.prototype.querySelector.call(form, selector)
    if (has('input[type=password],input[type=file],[contenteditable]:not([contenteditable=false]),iframe') || Element.prototype.matches.call(form, '[hx-post],[hx-put],[hx-patch],[hx-delete],[data-hx-post],[data-hx-put],[data-hx-patch],[data-hx-delete],[data-method]') || ['hx-post', 'hx-put', 'hx-patch', 'hx-delete'].some(key => attr(key) !== null || attr('data-' + key) !== null)) return ''
    const to = own('action'), here = new URL(read(doc, 'URL')), role = Element.prototype.matches.call(form, '[role=search]')
    if (/^javascript:/i.test(to)) return ''
    if (own('method').toLowerCase() !== 'get' && (!to || to.startsWith('#'))) return ''
    let there
    try { there = to ? new URL(read(form, 'action'), read(doc, 'baseURI')) : here } catch { return '' }
    const part = words => new RegExp('(^|[/_.-])(' + words + ')([/_.-]|$)', 'i')
    // An address that says it is a search, or the form does. Without that a share, an order or a tag that is picked by searching looks the same.
    // /search/reply is a reply all the same.
    const does = part('share|forward|invite|comments?|reply|messages?|msg|im|chat|posts?|feedback|contact|mail|sms|notify|order|cart|pay|transfer|donate|subscribe|register|remove|drop|del|delete|add|create|new|save|update|edit|submit').test(there.pathname)
    const sure = !does && (role || part('s|so|search\\w*|find|query|lookup|results?').test(there.pathname) || /(^|\.)(search|s|so)\./i.test(there.host))
    if (!sure && (does || has('input[type=checkbox],input[type=radio],select') || closest(form, 'dialog,[role=dialog],[role=alertdialog]'))) return ''
    // Something written goes along with it, where nobody sees it. The marks a search page keeps for itself are no words.
    if (typed[0].form && [...read(form, 'elements')].some(e => e.type === 'hidden' && e.value.length >= 20 && ((e.value.match(/\p{Script=Han}/gu) || []).length >= 10 || (e.value.match(/\S\s+(?=\S)/g) || []).length >= 4))) return ''
    const says = typed[0].type === 'search' || /''' + labels.SEARCH + r'''|\bsearch\b/i.test([typed[0].placeholder, typed[0].getAttribute('aria-label'), typed[0].title].join(' '))
    // The results of a search are on the page the form goes to. Then its own field stands in the address. A chat box with its first words in the address is no such page.
    const path = url => url.origin + url.pathname.replace(/\/+$/, '')
    if (path(there) === path(here) && !(typed[0].name && here.searchParams.has(typed[0].name) && (sure || typed[0].tagName === 'INPUT')) && !(own('method').toLowerCase() === 'get' && (sure || says && typed[0].tagName === 'INPUT'))) return ''
    return sure && (role || says) ? 'said' : 'named'
  })()
  // Return and the first button send the form off. Any other one in it runs a script of its own: it clears the field, or the list of old searches.
  const looks = finds && (hit === submit || hit === typed[0])
  // Whether arrows and the like only move something here. A list, a slider, a date or a radio button takes a new value from them, a field for text opens its suggestions,
  // and what a div or an element of the page's own does nobody can say.
  const glides = /^(HTML|BODY|MAIN|SECTION|ARTICLE|CANVAS|A|BUTTON)$/.test(read(el, 'tagName')) && !editable
    && ![...read(el, 'attributes')].some(a => a.name === 'role' ? a.value !== 'application' : /^aria-(?!label$|describedby$|hidden$)/.test(a.name))
    && !closest(el, '[role=slider],[role=spinbutton],[role=listbox],[role=option],[role=radio],[role=radiogroup],[role=combobox],[role=menu],[role=menubar],[role=tab],[role=tablist],[role=tree],[role=grid],[role=toolbar],select,label,fieldset')
  // A click beside the links and buttons in a header or a list reaches none of them. Which plain links are in there: what they say is not what is clicked.
  const button = e => e.getAttribute('role') === 'button' || e.hasAttribute('onclick')
  // One that is made to be clicked itself, a card or a row, runs a script of its own: then its links say what it does.
  const live = getComputedStyle(hit).cursor === 'pointer' || Element.prototype.matches.call(hit, '[tabindex]:not([tabindex^="-"]),[role=option],[role=tab],[role=row],[role=cell],[role=gridcell],[role=radio],[role=checkbox]')
  const plain = live || Element.prototype.matches.call(hit, 'iframe,frame,object,embed,button,a,input,select,textarea,label,summary,[role=button],[role=link],[role=menuitem],[onclick]') || editable ? [] :
    [...Element.prototype.querySelectorAll.call(hit, 'a[href]')].filter(e => e.getClientRects().length && !button(e) && !e.closest('form')).slice(0, 60)
      .filter(e => { const before = doc.createRange(); before.setStart(hit, 0); before.setEndBefore(e); return clean(before.toString()).length < 200 })   // the label ends there, what comes later is not in it
      .map(e => ({ text: clean(e.innerText), href: e.getAttribute('href') })).filter(e => e.text)
  const clickable = !!closest(hit, '[role=button],[role=link],[role=menuitem],[onclick],summary')
  return { tag, type, label, valid, dead, search, finds, looks, glides, offset, size, center, editable, nearby, clickable, filled, plain, said, acts: tag === 'a' && button(hit), erases: tag === 'a' && (button(hit) || /^(delete|post|put|patch)$/i.test(attr('data-method') || '')), name: clean(attr('name') || attr('id')).slice(0, 80), hasForm: !!form,
    button: attr('role') === 'button' || attr('onclick') !== null, buttonRole: attr('role') === 'button',
    href: tag === 'a' ? (attr('href') || '') : '', box: text.slice(0, 1500),
    near: text ? text.slice(-400) : near ? clean(read(near, 'innerText')).slice(0, 400) : '',
    action: form ? (attr('formaction') !== null && read(hit, 'formAction') || read(form, 'action')) : '',
    password, payment, card, hidden,
    total: /[¥￥$€£]\s?\d|\d\s?(''' + labels.CURRENCY + r'''|USD|CNY|SGD|EUR|GBP)/i.test(form && form !== box ? read(form, 'innerText') : text),
    submit: submit ? clean(submit.innerText || (submit.tagName === 'INPUT' ? submit.value : '')) : '', url: read(doc, 'URL'), title: clean(read(doc, 'title')),
    heads: clean(all('h1,h2').slice(0, 5).map(e => e.innerText).join(' ')).slice(0, 300),
    buttons: clean(all('button,input[type=submit],[role=button]').slice(0, 40).map(e => e.innerText || e.value).join(' | ')).slice(0, 800) }
}'''
AT = '''function(x, y) {
  const target = root => x === undefined ? root.activeElement : root.elementFromPoint(x, y)
  let el = target(this) || (x === undefined && this.body)
  while (el && el.shadowRoot) {
    const child = target(el.shadowRoot)
    if (!child || child === el) break
    el = child
  }
  return el || null
}'''
SAME_NUMBER = 'is the number of two different controls here'
TWICE = ('This call was not carried out: [{number}] ' + SAME_NUMBER + ', for example one in the page and one in a frame of another site, and nobody can say '
         'which of them it would reach. ' + dialogs.ON_SCREEN + ' Take a screenshot with computer and click the one you mean there with computer_action. Whether it may be clicked is checked then.')


class Browser:
    """Read-only questions to the one Chromium, each over its own short connection."""
    def __init__(self):
        self.target = ''   # Tabs can share a URL but have different controls.
        self.recent = ''   # address of the page NOCA's browser tool saw last

    def tabs(self):
        with urllib.request.urlopen(CDP + '/json/list', timeout=2) as answer:
            return [t for t in json.load(answer) if t['type'] in ('page', 'iframe')]

    def ask(self, tab, *calls, timeout=3):
        from websockets.sync.client import connect
        with connect(tab['webSocketDebuggerUrl'], open_timeout=2, close_timeout=1, max_size=4 << 20) as link:
            last = None
            for number, call in enumerate([('DOM.getDocument', dict(depth=0)), *calls]):
                command = call(last) if callable(call) else call
                if command is None:
                    return last
                method, params = command
                link.send(json.dumps(dict(id=number, method=method, params=params)))
                while (row := json.loads(link.recv(timeout=timeout))).get('id') != number:
                    pass
                if 'error' in row:
                    if method == 'DOM.resolveNode' and row['error']['message'] in (
                            'No node with given id found', 'Node with given id does not belong to the document'):
                        return None
                    raise ValueError('browser could not inspect the page')
                last = row['result']
                if 'exceptionDetails' in last:
                    raise ValueError('browser could not read the element')
            return last

    @staticmethod
    def _look(last):
        thing = last.get('object') or last.get('result') or {}
        if not thing.get('objectId'):
            return 'Runtime.evaluate', dict(expression='null', returnByValue=True)
        return 'Runtime.callFunctionOn', dict(objectId=thing['objectId'], functionDeclaration=LOOK, returnByValue=True)

    def boxes(self):
        """tab -> the box a page has open there, see dialogs.py. Not known: an exception, and that is reason to ask."""
        watch = dialogs.watching(CDP)
        if not watch.ready.is_set():
            try:
                self.tabs()
            except (ConnectionRefusedError, urllib.error.URLError):
                return {}   # no browser, no box
            if not watch.ready.wait(3):
                raise ValueError('browser could not be watched')
            time.sleep(dialogs.SILENT + .1)   # so long a tab with a box from before may stay silent
        return watch.open()

    def box(self):
        """The box in front, or None. One that waits in a tab behind another does not get what is clicked or typed. Several in front count as one."""
        if not (boxes := self.boxes()):
            return None
        place = lambda tab: dialogs.watching(CDP).ask('Browser.getWindowForTarget', targetId=tab).get('windowId')
        others = [t for t in self.tabs() if t['type'] == 'page' and t['id'] not in boxes]
        shown = []
        with suppress(TimeoutError):   # the page that opened this one shares its process, and is silent as long as the box here is open
            for t, state in self.answers(others, ('Runtime.evaluate', dict(returnByValue=True, expression='document.visibilityState')), waits=(.4,)):
                shown += [t] * (state == 'visible')
        covered = {place(t['id']) for t in shown} - {None}
        front = [box for tab, box in boxes.items() if place(tab) not in covered]
        if not front:
            return None
        first = front[-1]
        if all((b['type'], b['message'], self.address(b)) == (first['type'], first['message'], self.address(first)) for b in front):
            return first
        return dict(first, message=' / '.join(b['message'] for b in front), all=front) if len({b['type'] for b in front}) == 1 else dict(first, message='', type='unknown', all=front)

    @staticmethod
    def address(box):
        return (box['url'] or box['tab'].get('url') or '').split('#')[0].split('?')[0]

    def current(self, tab):
        return tab['type'] == 'page' and (tab['id'] == self.target if self.target else tab['url'] == self.recent)

    def tab_url(self):
        # Content identifies the tab even when recent still holds the previous URL.
        if not self.target:
            return self.recent
        for tab in self.tabs():
            if self.current(tab):
                return tab['url']
        raise ValueError('missing current tab')

    def box_here(self):
        """The box on the page the browser tool works on."""
        boxes = self.boxes()
        if self.target:
            return boxes.get(self.target)
        return next((boxes[t['id']] for t in self.tabs() if t['id'] in boxes and t['url'] == self.recent), None) if boxes else None

    @staticmethod
    def crashed(tab):
        # A crashed tab can signal before replying. Otherwise wait for the normal timeout.
        from websockets.sync.client import connect
        try:
            with connect(tab['webSocketDebuggerUrl'], open_timeout=.25, close_timeout=.1) as link:
                link.send(json.dumps(dict(id=1, method='Inspector.enable')))
                while (event := json.loads(link.recv(timeout=.25))).get('id') != 1:
                    if event.get('method') == 'Inspector.targetCrashed':
                        return True
        except Exception:
            pass
        return False

    def answers(self, tabs, *calls, waits=None):
        # A page with a box open answers nothing until it is closed.
        waiting = dialogs.WATCHES[CDP].open() if CDP in dialogs.WATCHES else {}
        blocked, tabs = [t for t in tabs if t['id'] in waiting], [t for t in tabs if t['id'] not in waiting]
        # Try responsive tabs first. A busy page gets its full wait only if we still need it.
        for timeout in waits or ((.25, 3) if len(tabs) > 1 else (3,)):
            missed, matched = [], False
            for tab in tabs:
                try:
                    found = self.ask(tab, *calls, timeout=timeout)
                except TimeoutError:
                    missed.append(tab)
                    continue
                except Exception:
                    # A detached ad cannot receive the click. A live frame we cannot inspect must still stop it.
                    if tab['type'] == 'iframe' and all(t['id'] != tab['id'] for t in self.tabs()):
                        continue
                    raise
                if found and (value := found['result'].get('value')):
                    matched = True
                    yield tab, value
            # Check every live tab and frame for duplicate control numbers.
            tabs = [t for t in missed if not (matched and t['type'] == 'page' and self.crashed(t))]
        if tabs or blocked:
            raise TimeoutError('a browser tab did not respond')

    def node(self, index):
        """Node numbers are local to a renderer. The same number can name several different controls."""
        tabs = self.tabs()
        known = {t['id'] for t in tabs}
        here = {t['id'] for t in tabs if self.current(t)}
        # Another tab can use the same number for something else. Keep the page and all its renderers together.
        while children := {t['id'] for t in tabs if t.get('parentId') in here} - here:
            here.update(children)

        # Check the target list once. Newly created ads were not in the list of numbered controls.
        checked = False

        def resolve(last):
            nonlocal checked
            if not checked and any(t['type'] == 'iframe' and t['targetId'] not in known for t in last['targetInfos']):
                raise ValueError('missing frame')
            checked = True
            return 'DOM.resolveNode', dict(backendNodeId=index)

        try:
            for group in ([t for t in tabs if t['id'] in here], [t for t in tabs if t['id'] not in here]):
                got = False
                for tab, item in self.answers(group, ('Target.getTargets', {}), resolve, self._look):
                    # If only the frame itself is numbered, the browser clicks its centre.
                    if item['offset']:
                        owner = self.ask(tab, ('DOM.describeNode', dict(backendNodeId=index, depth=0)))['node']
                        child, document = self._child(tab, owner)
                        item = self._target(child, tuple(item['center']), document)
                        if not item:
                            raise ValueError('missing frame target')
                    got = True
                    yield item
                if got:
                    return
                if self.target:   # A matching number in a different tab is ambiguous.
                    raise ValueError('missing control in current tab')
        except (ConnectionRefusedError, urllib.error.URLError) as error:
            raise ValueError('browser target unavailable') from error

    def values(self, numbers):
        """What the fields with these element numbers hold right now. Never a password."""
        from websockets.sync.client import connect
        code = '''function() { const t = (this.type || '').toLowerCase()
          if (t === 'password') return this.value ? '(filled in)' : ''
          if (t === 'checkbox' || t === 'radio') return this.checked ? 'checked' : ''
          if (this.tagName === 'SELECT') return [...this.selectedOptions].map((o) => o.text.trim()).join(', ')
          return String(this.value ?? '') }'''
        tab = next((t for t in self.tabs() if self.current(t)), None)
        found = {}
        if not tab or not numbers:
            return found
        with connect(tab['webSocketDebuggerUrl'], open_timeout=2, close_timeout=1, max_size=4 << 20) as link:
            def ask(ident, method, **params):
                link.send(json.dumps(dict(id=ident, method=method, params=params)))
                while (row := json.loads(link.recv(timeout=3))).get('id') != ident:
                    pass
                return row.get('result') or {}
            ask(0, 'DOM.getDocument', depth=0)
            for n in numbers:
                thing = ask(2 * n, 'DOM.resolveNode', backendNodeId=n).get('object') or {}
                if thing.get('objectId'):
                    value = (ask(2 * n + 1, 'Runtime.callFunctionOn', objectId=thing['objectId'], functionDeclaration=code, returnByValue=True).get('result') or {}).get('value')
                    if value:
                        found[n] = str(value)
        return found

    def visible(self):
        """The tab shown in the window, with the screen position of its content in real pixels, and how many of them one unit
        of the page takes. On a desktop at 150 % that is not 1, and the page's own zoom counts as well."""
        view = '({shown: document.visibilityState === "visible", x: screenX, y: screenY, wide: outerWidth, high: outerHeight, w: innerWidth, h: innerHeight, scale: devicePixelRatio})'
        pages = [t for t in self.tabs() if t['type'] == 'page']
        for tab, value in self.answers(pages, ('Runtime.evaluate', dict(returnByValue=True, expression=view))):
            if value['shown']:
                zoom = ((self.ask(tab, ('Page.getLayoutMetrics', {})) or {}).get('cssVisualViewport') or {}).get('zoom') or 1
                desk = value['scale'] / zoom   # window sizes and positions are in units of the desktop, not of the page
                value['x'] = (value['x'] + (value['wide'] - value['w'] * zoom) / 2) * desk
                value['y'] = (value['y'] + value['high'] - value['h'] * zoom) * desk
                return tab, value
        return None, None

    def shown(self):
        """The addresses of all pages in front in their windows. Behind a window for choosing a file it is not said which one opened it."""
        pages = [t for t in self.tabs() if t['type'] == 'page']
        return [t['url'] for t, state in self.answers(pages, ('Runtime.evaluate', dict(returnByValue=True, expression='document.visibilityState'))) if state == 'visible']

    def point(self, x, y):
        tab, view = self.visible()
        if not tab:
            return None
        x, y = (x - view['x']) / view['scale'], (y - view['y']) / view['scale']
        if not (0 <= x < view['w'] and 0 <= y < view['h']):
            return dict(chrome=True)   # tab strip, address bar, window frame
        return self._target(tab, (x, y))

    def focused(self):
        tab, _ = self.visible()
        return self._target(tab) if tab else None

    def _child(self, tab, owner):
        document = owner.get('contentDocument', {}).get('backendNodeId')
        if not document:
            tab = next((t for t in self.tabs() if t['type'] == 'iframe' and t['id'] == owner['frameId']), None)
            if not tab:
                raise ValueError('missing frame')
        return tab, document

    def _target(self, tab, point=(), document=None):
        """Follow the actual frame owner, including same-process frames with a different origin."""
        parents = []

        def inspect(last):
            nonlocal ref
            ref = last['result'].get('objectId')
            return self._look(last)

        def describe(last):
            nonlocal item
            item = last['result'].get('value')
            if item and (item['offset'] or not point):
                return 'DOM.describeNode', dict(objectId=ref, depth=0)

        try:
            for _ in range(16):
                ref = item = None
                if document:
                    calls = [('DOM.resolveNode', dict(backendNodeId=document)),
                             lambda r: ('Runtime.callFunctionOn', dict(objectId=r['object']['objectId'],
                                functionDeclaration=AT, arguments=[dict(value=n) for n in point]))]
                else:
                    calls = [('Runtime.evaluate', dict(expression=f'({AT}).apply(document, {json.dumps(point)})'))]
                result = self.ask(tab, *calls, inspect, describe)
                if not item:
                    if parents:
                        raise ValueError('missing frame target')
                    return None
                if not item['offset']:
                    item['parents'] = parents
                    item['node'] = tab['id'], result.get('node', {}).get('backendNodeId')   # only of what has the focus
                    return item
                parents.append(item)
                point = tuple((n - start) / scale - inner for n, (start, scale, inner) in zip(point, item['offset']))
                if any(not 0 <= n < extent for n, extent in zip(point, item['size'])):
                    return dict(chrome=True)   # frame border or padding, outside the embedded document
                tab, document = self._child(tab, result['node'])
        except (ConnectionRefusedError, urllib.error.URLError) as error:
            raise ValueError('browser target unavailable') from error
        raise ValueError('too many nested frames')


def window(x=None, y=None):
    """Class and title of the window under a screen position, or of the active window."""
    from Xlib import X, display
    screen = display.Display()
    try:
        root = screen.screen().root
        ident = None
        if x is None:
            row = root.get_full_property(screen.intern_atom('_NET_ACTIVE_WINDOW'), X.AnyPropertyType)
            ident = row and row.value and row.value[0]
        else:
            stack = root.get_full_property(screen.intern_atom('_NET_CLIENT_LIST_STACKING'), X.AnyPropertyType)
            menus = [w for w in root.query_tree().children if w.get_attributes().override_redirect and w.get_attributes().map_state == X.IsViewable]
            for w in reversed(menus):   # an open menu lies above every window; its owner is the class it reports
                g = w.get_geometry()
                if g.x <= x < g.x + g.width and g.y <= y < g.y + g.height and g.width > 1 and w.get_wm_class():
                    ident = w.id
                    break
            for each in [] if ident else reversed(stack.value if stack else []):
                w = screen.create_resource_object('window', each)
                if w.get_attributes().map_state != X.IsViewable:
                    continue
                g, at = w.get_geometry(), root.translate_coords(w, 0, 0)
                if at.x <= x < at.x + g.width and at.y <= y < at.y + g.height:
                    ident = each
                    break
        if not ident:
            return dict(app='', title='')
        w = screen.create_resource_object('window', ident)
        title = w.get_full_property(screen.intern_atom('_NET_WM_NAME'), X.AnyPropertyType)
        kind, role = w.get_wm_class() or ('', ''), w.get_full_property(screen.intern_atom('WM_WINDOW_ROLE'), X.AnyPropertyType)
        title = bytes(title.value).decode(errors='replace') if title else ''
        # Chromium's window for choosing a file. The one for "save as" only differs in its title. A page cannot open a window of this role.
        # Exclude Save dialogs in both desktop languages.
        picker = bool(role) and bytes(role.value) == b'GtkFileChooserDialog' and not re.search(labels.SAVE, title, re.I)
        return dict(app=kind[1].lower(), title=title, id=ident, **dict(picker=True) if picker else {})
    finally:
        screen.close()


def reachable(x, y):
    """Name of the widget at a screen position in a normal program, from the accessibility bus. A separate process, because
    a hanging program must not hang us."""
    code = '''
import sys, gi
gi.require_version("Atspi", "2.0")
from gi.repository import Atspi
x, y = int(sys.argv[1]), int(sys.argv[2]); best = []
def names(o, out, depth):
    while o and depth:
        n = o.get_name()
        if n: out.append(n)
        o = o.get_parent(); depth -= 1
    return out
d = Atspi.get_desktop(0)
Atspi.set_timeout(300, 0)
for i in range(d.get_child_count()):
    a = d.get_child_at_index(i)
    try: a.get_role_name()      # one that hangs must not keep the others from answering
    except Exception: continue
    for j in range(a.get_child_count() if a else 0):
        w = a.get_child_at_index(j)
        try:
            if not w or not w.get_state_set().contains(Atspi.StateType.SHOWING): continue
            o, deep = w.get_accessible_at_point(x, y, Atspi.CoordType.SCREEN), 0
            while o and deep < 12:
                n = o.get_accessible_at_point(x, y, Atspi.CoordType.SCREEN)
                if not n or n == o: break
                o, deep = n, deep + 1
            if o: best.append(names(o, [], 3))
        except Exception: pass
print(" | ".join(" ".join(b) for b in best))
'''
    try:
        return subprocess.run([sys.executable, '-c', code, str(int(x)), str(int(y))], capture_output=True, timeout=3).stdout.decode(errors='replace').strip()
    except subprocess.TimeoutExpired:
        return ''


def replace_rm(command, visit):
    # Check the ending separately. Leave unclear calls intact without scanning the same
    # arguments again from every "rm" in a long line of text.
    return RM.sub(lambda m: visit(m) if RM_END.match(command, m.end()) else m[0], command)


def cancels(x, y):
    """Is it the browser's own Cancel button that lies there? A page can draw one of its own below the box, so nothing inside a page counts.
    A small window lies over a large one, and there is something of both at that place. What is clicked is in the window in front."""
    over, front = window(x, y).get('id'), window().get('id')
    code = '''
import sys, gi
gi.require_version("Atspi", "2.0")
from gi.repository import Atspi
x, y, front = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3] == "front"; found, there = [], []
d = Atspi.get_desktop(0)
Atspi.set_timeout(300, 0)
for i in range(d.get_child_count()):
    a = d.get_child_at_index(i)
    try:
        if "chrom" not in (a.get_name() or "").lower(): continue
    except Exception: continue
    for j in range(a.get_child_count()):
        w = a.get_child_at_index(j)
        try:
            if not w or not w.get_state_set().contains(Atspi.StateType.SHOWING): continue
            o, chain = w.get_accessible_at_point(x, y, Atspi.CoordType.SCREEN), []
            while o and len(chain) < 40:
                n = o.get_accessible_at_point(x, y, Atspi.CoordType.SCREEN)
                if not n or n == o: break
                o = n
            leaf = o
            while o and len(chain) < 60:
                chain.append(o.get_role_name()); o = o.get_parent()
            # A native Cancel button must be outside the document.
            good = bool(leaf) and leaf.get_role_name().endswith("button") and (leaf.get_name() or "").casefold() in ("''' + labels.CANCEL + '''", "cancel") and not any("document" in r for r in chain)
            if leaf: found.append(good)
            if front and w.get_state_set().contains(Atspi.StateType.ACTIVE): there.append(good)
        except Exception: found.append(False)
found = there if len(there) == 1 else found
print(bool(found) and all(found))
'''
    try:
        return subprocess.run([sys.executable, '-c', code, str(int(x)), str(int(y)), 'front' if over and over == front else ''], capture_output=True, timeout=3).stdout.strip() == b'True'
    except subprocess.TimeoutExpired:
        return False


def without_scratch(command, given):
    """The command without every `rm` that names only the agent's own things: under /tmp, in a folder it made with mktemp, or
    a plainly written name in the work folder that is neither a file the user gave nor a folder holding one."""
    if re.search(r'\b(ln|mount|xargs)\b', command):
        return command
    made = {}
    for name, value in re.findall(r'(?<![\w$])([A-Za-z_]\w*)=("[^"]*"|\'[^\']*\'|\$\([^()]*\)|[^\s;&|]*)', command):
        made[name] = made.get(name, True) and bool(re.fullmatch(r'"?(\$\(\s*mktemp\b[^()$`]*\)|/tmp/[\w.\-]+)"?', value)) and '..' not in value
    own = {n for n, good in made.items() if good and not re.search(rf'\bfor\s+{n}\b|\bread\b[^;\n]*\b{n}\b', command)}
    kept = {'', '.', '..', '~', 'home', 'user', dm_machine.USER, 'work'} | {part for name in given for part in name.split('/')}

    def mine(word):
        path = word.replace('"', '').replace("'", '').rstrip('/')
        if start := re.match(r'\$(?:(\w+)|\{(\w+)\})(?=/|$)', path):
            if (start[1] or start[2]) not in own:
                return False
            path = '/tmp/own' + path[start.end():]
        if re.search(r'[$`*?\[{\\]', path) or '..' in path.split('/'):
            return False
        if path.startswith('/tmp/'):
            return True
        parts = path.removeprefix(str(dm_machine.WORK) + '/').removeprefix('./').split('/')
        return not kept & set(parts)

    def rm(found):
        words = re.findall(WORD, found[1])
        return 'true' if any(not w.startswith('-') for w in words) and all(w.startswith('-') or mine(w) for w in words) else found[0]
    return replace_rm(command, rm)


PATTERN = re.compile(r"""(?x)(?P<space>[ \t]+)|(?P<end>[;&|()\n]+|\d?[<>]+&?\d?)|(?P<word>(?:\\.|"(?:\\.|[^"\\])*"|'[^']*'|[^\s\\"';&|()<>])+)""", re.S)
RUNS = re.compile(r'\b((ba|z|da|k|c)?sh|eval|source|exec|xargs|python\d?|perl|ruby|node|awk|gawk|parallel|ssh|alias|function|while|until|read|readarray|mapfile|at|batch|crontab|tclsh|sponge)\b|\bPATH=')


def without_patterns(command):
    """The command with the quoted text blanked that a grep looks for: `grep -E 'scp|ssh'` sends nothing. As long as before, so that places in it stay right.
    Left as it is whenever quotes could mean something else: text the shell expands, a here-document, a comment, or a program that runs text."""
    if 'grep' not in command or re.search(r'<<|\$[\'"]|(?:^|\s)#|\bgrep\s*\(', command) or re.search(r'\$\(|`', re.sub(r"'[^']*'", '', command)):
        return command
    parts, at = [], 0
    while at < len(command):
        if not (m := PATTERN.match(command, at)):
            return command      # a quote that does not end
        parts.append(m)
        at = m.end()
    words, blank, runs = [], [], False

    def grep(words):
        """Which of the words is the pattern. None if an option is not known here: it could make a word a file."""
        i, given = 1, False
        while i < len(words):
            word = words[i][0]
            if word in ('-e', '--regexp'):
                blank.extend(words[i + 1:i + 2])
                i, given = i + 2, True
            elif re.fullmatch(r'-[A-Za-z]*[ABCm]', word):
                i += 2
            elif re.fullmatch(r'-[EFGPivwxchlLnHoqsrRabzZTU]+|-[A-Za-z]*[ABCm]?\d+|--colou?r(=\w+)?', word):
                i += 1
            else:
                if not given and not word.startswith('-'):
                    blank.append(words[i])
                return
    for m in (*parts, None):
        if m and m['word']:
            words.append(m)
        elif not m or m['end'] and not re.match(r'\d?[<>]', m['end']):
            while words and re.fullmatch(r'\w+=.*', words[0][0], re.S):
                words.pop(0)
            if words and re.fullmatch(r'(/usr)?(/bin/)?[efz]?grep', words[0][0]):
                grep(words)
            words = []
    out = command
    for m in blank:
        if re.fullmatch(r"""'[^']*'|"[^"$`\\]*\"""", m[0]):
            out = out[:m.start() + 1] + '_' * (len(m[0]) - 2) + out[m.end() - 1:]
    # What grep finds, or the same words, could be run after all: by a program here, or from a file later.
    return command if RUNS.search(out) or re.search(r'>(?!&|\s*/dev/null\b)|\btee\b|(?:^|[;&|(\n])\s*(?:\.\s|\.{0,2}/(?!(usr/)?bin/))', out) else out


READS = {'cat', 'ls', 'head', 'tail', 'echo', 'printf', 'find', 'grep', 'egrep', 'fgrep', 'wc', 'stat', 'du', 'df', 'pwd', 'cd', 'true', 'nl', 'basename', 'dirname', 'realpath', 'readlink', 'md5sum', 'sha256sum'}


def only_reads(command):
    """Whether this certainly changes nothing: every command in it is one of READS, and nothing is written but to /dev/null. A path like .local/share/Trash
    is no deletion then, and neither is a word that is printed or looked for. Whatever the shell would work out first is not certain."""
    if re.search(r'[`{}]|\$[(\'"]|[<>]\(|<<|(?:^|\s)#', command):
        return False
    first, into, at = True, False, 0
    while at < len(command):
        if not (m := PATTERN.match(command, at)):
            return False
        at = m.end()
        if m['end']:
            if into:
                return False
            into = '>' in m['end'] and not re.fullmatch(r'\d?>&\d', m['end'])
            first = first or not re.fullmatch(r'\d?[<>]+&?\d?', m['end'])
        elif m['word']:
            word = m['word']
            if into:
                if word != '/dev/null':
                    return False
                into = False
            elif first:
                name, first = re.sub(r'^(/usr)?/bin/', '', word), False
                if name not in READS:
                    return False
            elif name == 'find' and re.match(r'["\'\\]*-["\'\\]*(delete|exec|ok|fprint|fls)|.*\$', word):
                return False
    return not into


# Looking at the screen with a command, where a command stands. noca_desk.py sends these back.
AT_SCREEN = re.compile(r'(?:^|[;&|(\n`]|\b(?:then|do|else|sudo|env|exec|nohup|setsid(?:\s+-f)?|timeout\s+\S+)\s)\s*(?:\w+=\S*\s+)*'
                       r'(?:/usr/bin/)?(xdotool|xwininfo|wmctrl|xprop|scrot|xwd|maim|gnome-screenshot|xfce4-screenshooter|import\s+-window)\b')


def excerpt(command, hit):
    """At most 300 characters to show to the user, always with the part that made us ask, and marked where something is left out."""
    if len(command.strip()) <= 300:
        return command.strip()
    begin = max(0, min(hit.start() - 100, len(command) - 300))
    return '…' * (begin > 0) + command[begin:begin + 300].strip() + '…' * (begin + 300 < len(command)) + zh.COMMAND_LENGTH.format(len(command))


GLIDES = {'up', 'down', 'left', 'right', 'pageup', 'pagedown', 'home', 'end'}
TOGETHER, APART = 10, 120     # keys in one go, 1.2 seconds; milliseconds from one to the next, a page that is busy drawing loses none then


class Run(list):
    """Keys that only move something, sent in one go: one picture at the end instead of one after each."""


def glide(action):
    return action['action'] == 'key_press' and key_name(action['key']) in GLIDES and (action.get('interval_ms') or 0) <= 500


def clean_label(label):
    # Keep the literal label for the question and the approval key.
    plain = ''.join(c for c in unicodedata.normalize('NFKC', label) if unicodedata.category(c) != 'Cf')
    if plain.strip() in ('+', '-', '−'):
        return plain.strip()
    return re.sub(r'[\s._-]+', ' ', re.sub(r'^[\W_]+|[\W_]+$', '', plain)).lower()


def risky_label(words, label):
    # Check the words as well as a fully spaced-out caption, retaining word boundaries.
    return not QUIET.fullmatch(label) and (words.search(label) or words.search(label.replace(' ', '')))


def needs_context(kind, label, text, url=''):
    labels, clues = AMBIGUOUS[kind]
    return label in labels and (WORDS[kind].search(text) or URLS[kind].search(url)
                                or re.search(clues, text, re.I) or (kind == 'pay' and MONEY.search(text)))


def key_name(key):
    # Every name the controller takes for a key has to be here, see _COMMON_VISUAL_KEY_ALIASES in its core/lifespan.py.
    # The XTest backend treats a literal space specially, then strips the names of all other keys.
    name = 'space' if key == ' ' else str(key).strip().lower()
    return {'return': 'enter', 'kp_enter': 'enter', 'linefeed': 'enter', 'kp_delete': 'delete', 'del': 'delete',
            'control': 'ctrl', 'control_l': 'ctrl', 'control_r': 'ctrl', 'shift_l': 'shift', 'shift_r': 'shift', 'escape': 'esc'}.get(name, name)


def written(action):
    """What a keyboard action puts into a box, and whether the next one may go on in the same box."""
    keys = {key_name(k) for k in action.get('keys') or [action.get('key', '')]}
    if action['action'] == 'type_text':
        text = re.split('[\t\x1b]', action['text'])[0]
        return text, text == action['text']
    if action['action'] == 'clipboard_write_and_paste':
        return str((action.get('content') or {}).get('data') or ''), True
    if {'ctrl', 'v'} <= keys or keys == {'shift', 'insert'}:
        return UNSEEN, True
    return '\n' * ('enter' in keys), keys == {'shift', 'enter'}


def coming(actions):
    """The text these actions put one after the other into the box that has the focus. Enter alone ends it: a new message starts."""
    text = ''
    for action in actions:
        if action['action'] not in KEYBOARD:
            break
        more, goes_on = written(action)
        text += more
        if not goes_on:
            break
    return text


KEYBOARD = 'key_press', 'hotkey', 'hold_key', 'type_text', 'clipboard_write_and_paste'


def moves_focus(action):
    """After this, the next key may go to something else than what has the focus now."""
    name = action['action']
    if name == 'type_text':
        return bool(re.search('[\t\n\x1b]', action['text']))
    keys = [key_name(k) for k in action.get('keys') or [action.get('key', '')]]
    return (name in ('click', 'mouse_down', 'mouse_up', 'drag', 'press', 'invoke', 'focus', 'select') or keys[0] in ('tab', 'enter', 'esc')
            or name == 'hotkey' and keys != ['ctrl', 'a'])


def typing_time(text, interval=0):
    """Milliseconds, about. The keyboard has no key for most characters: the controller lends each of them one of 19 spare
    keys for a quarter of a second."""
    return sum((2 if c.isascii() else 13) + interval for c in text)


def about_a_second(text, interval=0):
    """The start of a text, as much as one transaction should type: nobody can take over before it is through."""
    spent = 0
    for n, char in enumerate(text):
        spent += typing_time(char, interval)
        if spent > 1000 and n:
            cut = max(text.rfind(c, 0, n) for c in ' \n') + 1
            return text[:cut if cut > n / 2 else n]
    return text


def line_breaks(text):
    return re.sub('\r\n?', '\n', text or '')   # the browser tool presses Enter for a \r too


LONG = 60   # characters. From here on, or from the second line on, a text is more than a search or a name in a form
UNSEEN = zh.CLIPBOARD_PLACEHOLDER * LONG   # stands for what is in the clipboard


def host(url):
    """The web site behind an address, if it is one on the internet. This computer, the local network and files are not."""
    try:
        parts = urlsplit(url.removeprefix('blob:'))
        name = (parts.hostname or '').rstrip('.')
    except ValueError:
        return ''
    if parts.scheme not in ('http', 'https') or not name:
        return ''
    try:
        return name if ipaddress.ip_address(name).is_global else ''
    except ValueError:
        return name if '.' in name and not name.endswith(('.localhost', '.local', '.lan', '.internal', '.home.arpa')) else ''


def carried(url):
    """Written text inside an address, behind its ? or #: the first part that is more than a search. Not a number or a link to go on to."""
    rest = re.split('[?#]', url, maxsplit=1)[1:]
    for part in re.split('[?#&;]', rest[0]) if rest else ():
        text = unquote_plus(part.partition('=')[2] or part)
        for _ in range(2):   # some sites encode it more than once
            text = unquote(text)
        text = line_breaks(text).strip()
        if re.match(r'\w+://\S+$', text):
            if text := carried(text):
                return text
        elif '\n' in text or len(text) >= LONG and (re.search(r'[\u3400-\u9fff]', text) or len(text) <= 15 * len(text.split())):
            return text
    return ''


def named(site, text):
    """Does the task itself name this site, or the domain it belongs to? An e-mail address names none."""
    names = {n.lower().removeprefix('www.') for n in re.findall(r'(?<![\w.@-])[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+', text, re.A)}
    return any(site.removeprefix('www.') == n or site.endswith('.' + n) for n in names)


def plain(actions):
    """NOCA first asks with its own objects, later noca_desk.py asks with dicts."""
    return [apart(a if isinstance(a, dict) else a.model_dump(by_alias=True)) for a in actions or []]


def apart(action):
    """“ctrl+s” written as one key. The controller turns it down as unknown, and the model tried six ways to save a sheet. What is judged is what is
    pressed: noca_desk.py sends the actions through here as well. A combination pressed several times or held stays as it is, and is turned down."""
    def split(key):
        found = re.fullmatch(r'\s*(\S(?:[^+]*[^+\s])?(?:\s*\+\s*[^+\s]+)*?)\s*\+\s*([^+\s]+|\+)\s*', str(key))
        return [*re.split(r'\s*\+\s*', found[1]), found[2]] if found else [key]
    if action['action'] == 'hotkey':
        keys = [k for key in action['keys'] for k in split(key)]
        if len(keys) > len(action['keys']):
            return dict(action, keys=[k for i, k in enumerate(keys) if key_name(k) not in map(key_name, keys[:i])])   # ["ctrl", "ctrl+s"]
    if action['action'] == 'key_press' and action.get('presses', 1) == 1 and len(keys := split(action.get('key', ''))) > 1:
        return {k: v for k, v in dict(action, action='hotkey', keys=keys).items() if k not in ('key', 'presses', 'interval_ms')}
    return action


def by_number(actions):
    """Pressing something by its number in a snapshot. The program does it in the middle of answering. If a dialog opens then, NOCA gets no answer
    from it any more, and the next key freezes it for good, the dialog with it (Mousepad with unsaved text, 2026-12-27)."""
    return any('ref' in (a.get('target') or {}) and a['action'] not in ('focus', 'set_text', 'set_value') for a in actions)


def on_picture(action):
    """Whether its place is given as a point of a screenshot, which only that screenshot explains."""
    spots = [action.get(n) or {} for n in ('target', 'from', 'to')]
    return any((s.get(k) or {}).get('space') == 'capture_px' for s in spots for k in ('point', 'region'))


def multiline(item):
    return bool(item) and (item.get('tag') == 'textarea' or bool(item.get('editable')))


def box_kind(box):
    """Closing an alert continues the action because there is no Cancel button."""
    words = box['message']
    if box['type'] == 'alert' and dialogs.notice(words):
        return None
    for kind, pattern in WORDS.items():
        if pattern.search(words):
            return kind
    # A single Chinese character can stand for Delete.
    if labels.DELETE in words:
        return 'delete'
    if box['type'] != 'alert':
        return 'unknown'
    if any(match['submit'] for match in SUBMIT.finditer(words)):
        return 'send'
    return 'unknown'


class Guard:
    def __init__(self, user_files=(), older=()):
        """user_files: what the user gave for this task, names in the work folder. older: name -> path of what else lay on this computer before."""
        self.browser = Browser()
        self.user_files = set(user_files)
        self.there = There(older)
        self.kept = Kept(dm_machine.WORK, self.user_files)
        self.place = self.here = str(HOME / 'work')   # where the terminal stands, noca_desk.py asks it; and for the call being judged
        self.leaving = ()    # files a person allowed the call that is about to run to delete
        self.shots = {}      # state id -> (left, top, scale x, scale y, grid width, grid height)
        self.refs = {}       # (state id, @e1) -> name
        self.over = ''       # the program under the mouse, as far as the call being judged got
        self.typed = ''      # last text typed into a terminal window
        self.typing = None   # the same with the call that is being judged; it counts once that call went through
        self.approved = None
        self.refused = None  # what the call judged last may never do
        self.permits = set()  # what a person allowed, until it was carried out
        self.item = None     # the page element the call being judged would act on, and whether it is Enter
        self.english = False
        self.key = ''        # the Enter key it would press on a web page, in words
        self.first_break = None   # the box as it was before the first Shift+Enter in it, see new_line()
        self.trusted = ()    # the box where Shift+Enter was seen to start a new line, during one call
        self.task = ''       # the user's own words, set by noca_desk.py
        self.sites = set()   # sites a person allowed to receive text during this task
        self.uploads = set()   # and those allowed to receive files
        self.look_only = False   # a task that may only show what is there: everything that hands something in is asked about, see again()
        self.boxes = {}      # what went into each box of such a site from the keyboard: a text can come in pieces
        self.adding = None   # the same for the call that is about to run
        self.asked = None    # what the last question was about
        self.handing = ''    # what the call that is about to run hands in to the outside, if anything
        self.boxed = []      # the boxes that were open when the last check began
        self.together = {}   # a question about several boxes at once -> the key of each
        self.waits = ''      # words for the model if the call being judged cannot run: a box is on the page, or its number names two controls
        self.listed = ''     # the page as the model was told of it last, with state or with content
        self.page = ''       # NOCA's last list of page elements, for readable progress lines

    # ---- memory of what NOCA last saw -----------------------------------------------------------
    def saw(self, state):
        """Remembers where a screenshot lies on the screen and what each accessibility reference is called."""
        header = state.get('header') or {}
        ident = header.get('state_id')
        geometry = state.get('geometry')
        # A picture of the whole screen has no root_bounds; where the picture was taken is always in the geometry.
        bounds = isinstance(geometry, dict) and (geometry.get('capture_bounds_desktop_px') or state.get('root_bounds'))
        if ident and isinstance(bounds, dict):
            wide, high = geometry.get('image_width_px') or 1, geometry.get('image_height_px') or 1
            self.shots[ident] = bounds['x'], bounds['y'], bounds['width'] / wide, bounds['height'] / high, wide, high
        for node in state.get('nodes') or []:
            if ident and node.get('ref'):
                self.refs[ident, node['ref']] = ' '.join(str(node.get(k) or '') for k in ('name', 'description'))[:200]
        for memory in (self.shots, self.refs):
            while len(memory) > 5000:
                del memory[next(iter(memory))]

    # ---- the user's text on other people's sites ------------------------------------------------
    def fills(self, item, text):
        """A question if this text is more than a search or an entry in a form, and the site is not one the task is about."""
        # A frame without an address of its own belongs to the page around it.
        if len(text.strip()) < LONG and sum(bool(line.strip()) for line in line_breaks(text).split('\n')) < 2:
            return None
        around = [item, *reversed(item.get('parents') or ())]
        url = next((i['url'] for i in around if i.get('url') and not i['url'].startswith('about:')), '')
        site = host(url or self.browser.tab_url())
        if not site or site in self.sites or named(site, self.task):
            return None
        key = 'fill|' + site
        if key in self.permits:
            self.sites.add(site)
            return None
        words = ' '.join(text.split()).replace(zh.APPROVAL_END, zh.ESCAPED_END)   # the host looks for this to find a command
        label = '' if UNSEEN in text else words[:30] + '……' * (len(words) > 30)
        return dict(kind='fill', label=label, url='https://' + site, site=site, key=key)

    def hands_over(self, name=''):
        """The browser's window for choosing a file is open: the question if the page behind it is a site the task does not name."""
        shown = self.browser.shown()
        try:
            item = self.browser.focused() or {}
        except Exception:
            item = {}   # the address of the page is enough
        for site in filter(None, map(host, [i.get('url') or '' for i in (item, *(item.get('parents') or ()))] + shown)):
            if site in self.uploads or named(site, self.task):
                continue
            key = 'upload|' + site
            if key in self.permits:
                self.uploads.add(site)
                continue
            return dict(kind='upload', label=name, url='https://' + site, site=site, key=key)
        return None

    def typed_text(self, actions, rest=None):
        """The same for the keyboard. rest: all that is still to come for this box, of which these actions are the next piece."""
        text, over = '', False
        for action in actions:
            if action['action'] not in KEYBOARD:
                break
            if [key_name(k) for k in action.get('keys') or ()] == ['ctrl', 'a']:
                over, text = True, ''   # what comes next replaces it
                continue
            over = over or action.get('replace', False)
            more, goes_on = written(action)
            text += more
            if not goes_on:
                break
        whole = text if rest is None else re.split('[\t\x1b]', rest)[0]
        if not (text.strip() or whole.strip() or self.boxes and (text or over)):
            return None
        win = window()
        if 'chrom' not in win['app'] or win.get('picker'):
            return None
        if box := self.browser.box():   # what is typed goes into it, not into the page
            return self.fills(dict(url=box['url']), whole) if box['type'] in ('prompt', 'unknown') else None
        try:
            item = self.browser.focused()
        except Exception:
            if len(whole.strip()) < LONG and '\n' not in whole.strip():
                return None   # not worth a question by itself
            raise
        if not item or item.get('chrome') or not (item['tag'] == 'textarea' or item.get('editable') or item['tag'] == 'input' and item['type'] not in (
                'submit', 'button', 'image', 'reset', 'checkbox', 'radio', 'file', 'color', 'range', 'hidden')):
            return None
        box = item.get('node')
        before = '' if over or not (item.get('filled') or [1])[0] else self.boxes.get(box, '')
        self.adding = box, before + text
        return self.fills(item, before + whole)

    # ---- decisions ------------------------------------------------------------------------------
    def judge_page(self, item, pressing=False, ctrl=False, space=False):
        if item is None:
            return self.unknown_page()
        if item.get('chrome'):
            return None
        if item['tag'] in ('body', 'html'):
            return self.unknown_page() if pressing else None
        if pressing:
            tag = item['tag']
            if tag == 'textarea' or item.get('editable') or tag == 'input' and item['type'] not in ('submit', 'button', 'image', 'reset'):
                if space:
                    return None   # typing a space in a field doesn't submit the form
                if (tag == 'textarea' or item.get('editable') or not item['action']) and WORDS['send'].search(item.get('nearby', '')):
                    found = self.found('send', '', item)
                    return dict(found, enter=True, ctrl=ctrl, key=found['key'] + ('|Ctrl+Enter' if ctrl else '|Enter'))
                if item.get('editable'):
                    return None
        self.item = item, pressing
        found = self.judge_item(item, pressing)
        return dict(found, enters=True) if found and pressing and item['tag'] == 'input' and item['type'] not in ('submit', 'button', 'image', 'reset') else found

    def judge_item(self, item, pressing):
        label, tag, kind_of = item['label'], item['tag'], item['type']
        if tag in ('select', 'option') or (tag in ('input', 'textarea') and kind_of not in ('submit', 'button', 'image', 'reset') and not pressing):
            return None   # putting the cursor into a field or choosing a value carries nothing out
        action = item['action'] if isinstance(item['action'], str) else ''
        form = item.get('hasForm', bool(action))
        enter = pressing and tag == 'input' and kind_of not in ('submit', 'button', 'image', 'reset')
        if enter or (pressing and tag == 'textarea'):
            if tag == 'textarea' or not form:
                return None
            label = item['submit']
        context = item['box'] or (item['heads'] if PLAIN.match(label) else '')
        leads = lambda href: href and not href.lower().lstrip().startswith(('#', 'javascript:'))
        link, said = tag == 'a' and leads(item['href']), label
        deed = any(DEED.match(one) for one in (label, *(item.get('said') or ())))
        for one in sorted(item.get('plain') or (), key=lambda one: -len(one['text'])):     # a click beside them, see LOOK
            if leads(one['href']) and not DEED.match(one['text']) and not any(URLS[kind].search(one['href']) for kind in ('delete', 'send')):
                said = said.replace(one['text'], ' | ', 1)
        clean = clean_label(said)
        for kind, words in WORDS.items():
            if risky_label(words, clean) and not (link and not (kind == 'pay' and (item.get('acts') or deed) or kind == 'delete' and item.get('erases'))):
                return self.found(kind, label, item)
        # Use the original text because clean_label removes leading currency symbols.
        if priced(said):
            if tag == 'a':
                ordinary = link and not item.get('button') and not item.get('acts')
                paid = payment_link(said) if ordinary else risky_label(WORDS['pay'], clean) or PAID_ACTION.search(clean)
                if paid or deed or URLS['pay'].search(item['href']):
                    return self.found('pay', label, item)
            info = (tag == 'a' and (link or item['href'].startswith('#')) and not item.get('buttonRole')
                    and not form and PRICE_INFO.fullmatch(said.strip()))
            if enter or tag in ('button', 'input') or (item.get('button') and not info):
                return self.found('pay', label, item)
        if link and deed:      # a picture that says so
            return self.found('pay', label or next(one for one in item['said'] if DEED.match(one)), item)
        if link:
            for kind, words in URLS.items():   # a link only opens a page, unless the address itself does the deed
                if kind in ('delete', 'send') and words.search(item['href']):
                    return self.found(kind, label, item)
            return None
        # A button defaults to type=submit even without a form. Only an actual submission
        # with a sensitive field outweighs a harmless caption such as "Search".
        submits = form and (enter or (tag == 'button' and kind_of in ('', 'submit'))
                            or (tag == 'input' and kind_of in ('submit', 'image')))
        if submits and (item['password'] or item.get('payment')):
            return self.found('login' if item['password'] else 'pay', label, item)
        if PLAIN.match(label):
            # Ignore nearby links such as feedback below the search suggestions.
            if (item.get('finds') == 'said' or item.get('finds') and not re.search(r'\w', label)) and not any(words.search(action) for words in URLS.values()):
                if item.get('looks') or not any(WORDS[kind].search(context) for kind in ('delete', 'pay')):
                    return None
        if NAVIGATION.fullmatch(clean) or QUIET.fullmatch(clean):
            return None
        # A password form can submit through a button or an in-page link.
        if form and item['password'] and clean not in ('cancel', labels.CANCEL):
            return self.found('login', label, item)
        address = item['url'] + (' ' + action if submits else '')
        # A product price alone matters on submission, not when choosing a size or a colour.
        if submits or tag in ('button', 'input') or item.get('button'):
            if URLS['login'].search(address) or (submits and item.get('hidden') == 'login'):
                return self.found('login', label, item)
            price = submits and (item.get('hidden') or item.get('total') or MONEY.search(item['box']))
            if price or URLS['pay'].search(address) or item.get('card') or any(
                    MONEY.search(text, max(0, match.start() - 60), match.end() + 60)
                    for text in (item['box'], item['near']) for match in SUMMARY.finditer(text)):
                return self.found('pay', label, item)
        context = ' '.join((item['box'], item['near'], item['heads'], item['title']))
        for kind, words in WORDS.items():
            plain = PLAIN.match(clean) and (words.search(item['box'] or item['heads']) or words.search(item['title']) or URLS[kind].search(address))
            if plain or needs_context(kind, clean, context, address):
                return self.found(kind, label or zh.UNLABELED, item)
        return None

    def unknown_page(self):
        """Nothing could be identified. On a page about money, sending, logging in or deleting that is reason enough to stop."""
        try:
            page = self.browser.focused()
        except (OSError, ValueError, TimeoutError):
            page = None
        if page is None:
            return dict(kind='unknown', label='', url='', key='unknown||')
        for context in [page, *page.get('parents', ())]:
            text = ' '.join((context['title'], context['heads'], context['buttons']))
            if any(w.search(text) for w in WORDS.values()) or any(w.search(context['url']) for w in URLS.values()):
                return self.found('unknown', '', context)
        return None

    @staticmethod
    def found(kind, label, item):
        url = item['url'].split('#')[0].split('?')[0]
        amounts = MONEY.findall(item['box'] or item['near'])
        return dict(kind=kind, label=label[:80], url=url, title=item['title'][:80], amounts=amounts[:6],
                    key='|'.join((kind, label, url, *(re.sub(r'\s', '', a) for a in amounts))))

    def judge_box(self, box):
        """OK in a box that a page opened. Nothing can be read behind it, so what it says itself is all there is to go by."""
        self.web_action = True   # one yes, one click
        if 'all' in box:
            self.together[self.box_key(box)] = [self.box_key(b) for b in box['all']]
        if kind := box_kind(box):
            return dict(kind=kind, label=' '.join(box['message'].split())[:200], url=self.browser.address(box), title='', amounts=[], box=box['type'], key=self.box_key(box))

    def box_key(self, box):
        return '|'.join(('box', box['type'], box['message'], self.browser.address(box)))

    def refuse_box(self, keys):
        """The user said no to OK in this box. Cancel if there is a Cancel button. Only what the question was about:
        the same words from the same address, in however many tabs, and each of several that were asked about as one."""
        if any(key.startswith('box|') for key in keys) and CDP in dialogs.WATCHES:
            keys = {*keys}.union(*(self.together.get(key, ()) for key in keys))
            dialogs.WATCHES[CDP].cancel(lambda box: self.box_key(box) in keys)

    def boxes_since(self):
        """New boxes since the last check began. A second box may have exactly the same words."""
        watch = dialogs.WATCHES.get(CDP)
        if not watch:
            return []
        return [box for box in list(watch.boxes.values()) if all(box is not old for old in self.boxed)]

    def submission_watch(self, service):
        if service == 'browser' or service == 'computer' and (self.item or self.web_action or 'chrom' in self.over):
            return dialogs.WATCHES.get(CDP)

    def judge_shell(self, command):
        whole, command = command, re.sub(r'\b(command\s+-v|which)\b[^;&|\n$`()<>]*', '', command)   # asking whether a program exists is harmless
        self.told = command
        found = self.judge_command(without_patterns(command))
        return found and dict(found, key=f"{found['kind']}|{whole.strip()}")

    def judge_command(self, command):
        calm = only_reads(command)
        for kind in ('forbidden', 'delete', 'send'):
            if (kind != 'delete' or not calm) and (hit := shell_hit(kind, command)):
                if kind == 'delete':
                    if older := self.older(command):
                        names = [*self.deletes(command), *older]
                        return dict(kind=kind, label=excerpt(self.told, hit), url='', key=f'{kind}|{command.strip()}', target=listed(names[:-len(older)]), older=listed(older), names=names)
                    if not self.user_files:
                        continue
                    if self.kept.ready():
                        if not self.deletes(command):
                            continue   # nothing of the user's as far as one can see; if one is gone afterwards it comes back
                    elif not shell_hit('delete', left := without_scratch(command, self.user_files)) or not self.touches_user_files(left):
                        continue
                return dict(kind=kind, label=excerpt(self.told, hit), url='', key=f'{kind}|{command.strip()}', target=self.target(kind, command))
        if calm:
            return None
        for hit in re.finditer(r'(?<!\S)--convert-to\s[^;&|\n]*', command):   # writes a file named after the old one with the new ending
            words = re.findall(r'"[^"]*"|\'[^\']*\'|\S+', hit[0])[1:]
            place = words[words.index('--outdir') + 1:][:1] if '--outdir' in words else []
            if place and place[0].strip('"\'').startswith('/tmp'):
                continue
            ends = {w.strip('"\'').split(':')[0].lower() for w in words if '/' not in w}
            stems = {os.path.splitext(os.path.basename(w.strip('"\'')))[0] for w in words}
            over = [n for n in self.user_files if os.path.splitext(os.path.basename(n))[0] in stems and os.path.splitext(n)[1][1:].lower() in ends]
            if over:
                return dict(kind='delete', label=excerpt(self.told, hit), url='', key=f'delete|{command.strip()}', target='、'.join(f'“{n}”' for n in over))
        if hit := re.search(r'\b(mv|cp)\b', command):
            if older := self.older(command):
                return dict(kind='delete', label=excerpt(self.told, hit), url='', key=f'delete|{command.strip()}', target='', older=listed(older), names=older)
        for name in self.user_files:
            if name not in command:
                continue
            path = re.escape(name)
            hit = (paired(command, re.compile(r'\b(?:mv|tee)\b'), re.compile(path), END_COMMAND)
                   or re.search(r'>\s*[^\s>]*' + path, command)  # only the last > can matter in a run of markup
                   or paired(command, re.compile(r'\bcp\b'), re.compile(r'\s\S*' + path + r'["\x27]?\s*$', re.M), END_COMMAND))
            if hit:
                return dict(kind='delete', label=excerpt(self.told, hit), url='', key=f'delete|{command.strip()}', target=self.target('delete', command))
        return None

    def older(self, command):
        """What lay here before the task and would be deleted by this command, or replaced by mv or cp, as far as its text shows.
        What it does not show is put back afterwards, see There."""
        if not self.there.files:
            return []
        found, full = [], {n: str(p).split('/') for n, p in self.there.files.items() if not self.there.moved(n)}

        def at(word, before):
            """The path a word means there; None if only the shell knows."""
            place = self.here
            for step in [*re.findall(rf'(?:^|[;&|(\n{{]|\bthen|\bdo)\s*cd\s+({ARG})', before), word]:
                step = re.sub(r'^(~|\$HOME|\$\{HOME\})(?=/|$)', str(HOME), re.sub(r'["\'\\]', '', step))
                place = None if re.search(r'[$`]', step) or place is None and not step.startswith('/') else os.path.normpath(os.path.join(place or '/', step))
            return place

        def hits(word, before):
            path = at(word, before)
            if path is None:
                return
            parts = path.rstrip('/').split('/')
            found.extend(n for n, own in full.items() if len(own) >= len(parts) and all(map(fnmatch.fnmatchcase, own, parts)))

        for call in RM.finditer(command):
            for word in re.findall(ARG, call[1]):
                if not word.startswith('-'):
                    hits(word, command[:call.start()])
        for call in re.finditer(r'\bfind\b((?:\\;|[^;|&\n])*)(\|[^;&\n]*)?', command):
            words = re.findall(ARG, call[1])
            if not shell_hit('delete', call[0]) or re.search(r'-type\s+d\b', call[1]):
                continue
            roots = list(itertools.takewhile(lambda w: not re.match(r'[-!\\]', w), words)) or ['.']
            names = [re.sub(r'["\'\\]', '', w).lower() for w in re.findall(rf'-i?name\s+({ARG})', call[1])]
            for root in roots:
                if (top := at(root, command[:call.start()])) is not None:
                    found += [n for n, own in full.items() if own[:len(top.rstrip('/').split('/'))] == top.rstrip('/').split('/') and (not names or any(fnmatch.fnmatchcase(own[-1].lower(), p) for p in names))]
        rest = re.sub(RM, lambda m: ' ' * len(m[0]), command)
        if shell_hit('delete', rest):
            found += [n for n, own in full.items() if own[-1] in rest and re.search(rf'(?<![\w.-]){re.escape(own[-1])}(?![\w.-])', rest)]
            for call in re.finditer(r'\b(?:trash(?:-put)?|unlink|shred|truncate)\b(?!\()([^;&|\n]*)', rest):
                for word in re.findall(ARG, call[1]):
                    hits(word, rest[:call.start()])
            for word in re.findall(r'(?:os\.(?:remove|unlink)|rmtree)\(\s*[rf]?["\']([^"\']+)["\']', rest):
                hits(word, '')
        for call in re.finditer(r'(?<![\w./-])(?:mv|cp)\s([^;&|\n]*)', command):
            words = re.findall(ARG, call[1])
            if any(re.match(r'-[a-zA-Z]*[nb]|--(no-clobber|backup)', w) for w in words):
                continue
            words = [at(w, command[:call.start()]) for w in words if not w.startswith('-')]
            if len(words) > 1 and words[-1]:
                onto = {words[-1], *(os.path.join(words[-1], os.path.basename(w)) for w in words[:-1] if w)} - set(words[:-1])
                found += [n for n, own in full.items() if '/'.join(own) in onto]
        return sorted(set(found))

    def deletes(self, command):
        """The user's files this command names for deletion, by name, by a wildcard or with their folder."""
        above = {'', '.', '..', '~', 'home', 'user', dm_machine.USER, 'work'}
        found, folders = [], {part for n in self.user_files for part in n.split('/')[:-1]}

        seen = set()

        def hits(word):
            if word in seen:
                return []
            seen.add(word)
            path = re.sub(r'["\'\\]', '', word)
            parts = path.rstrip('/').split('/') if path != '/' else ['']
            if path.startswith('/tmp') or not set(parts[:-1]) <= above | folders:
                return []
            last = parts[-1]
            if last in above:
                return sorted(self.user_files)
            return [n for n in sorted(self.user_files) if any(fnmatch.fnmatchcase(part, last) for part in n.split('/'))]

        def rm(call):
            words = [w for w in re.findall(WORD, call[1]) if not w.startswith('-')]
            if not words or '{}' in words:
                return call[0]   # xargs and find -exec: what it deletes is written elsewhere in the command
            for word in words:
                found.extend(hits(word))
            return 'true'
        rest = replace_rm(command, rm)
        if shell_hit('delete', rest):
            found += [n for n in sorted(self.user_files) if n.rsplit('/', 1)[-1] in rest]
            for word in re.findall(r'[^\s"\'();|&<>]+', rest):
                if '*' in word or '?' in word:
                    found += hits(word)
        return list(dict.fromkeys(found))

    def target(self, kind, command):
        """What a command deletes or where it sends, in words a person can judge, as far as the text shows it."""
        if kind == 'send':
            places = re.findall(r'https?://[^\s"\'<>)]+|(?<![\w.+-])[\w.+-]+@[\w.-]+', command)
            return '、'.join(dict.fromkeys(p.split('?')[0] for p in places))[:200]
        if kind != 'delete':
            return ''
        hit = self.deletes(command) or [n for n in sorted(self.user_files) if n.rsplit('/', 1)[-1] in command]
        return '、'.join(f'“{n}”' for n in hit)[:300]

    def touches_user_files(self, command):
        """Deleting its own scratch files is the agent's business. A wildcard, a folder or a computed name may hit the user's."""
        if not self.user_files:
            return False
        if any(name.rsplit('/', 1)[-1] in command for name in self.user_files):
            return True
        return bool(re.search(r'[*?$`]|\bwork/?(["\'\s;]|$)|\s\.{1,2}/?(\s|$)|\s~/?(\s|$)|-delete|rmtree|-[a-z]*r', command))

    def batches(self, actions):
        """Yield the next group only after the preceding one ran. Keep office data entry and mouse drags intact."""
        def front():
            try:
                return window()['app']
            except Exception:
                return ''  # keep actions separate and let look() handle the error

        def active(app):
            return app in front()

        def split_key(key):
            if key == 'delete':
                return active('thunar') or active('xfdesktop')
            return key == 'space' or key == 'enter' and not active('libreoffice')

        def pieces(a):
            """What to type one after the other: a Tab, an Escape or a line break can move the focus."""
            rest, interval, replace, first = a['text'], a.get('interval_ms', 0), a.get('replace', False), front()
            while rest:
                app, field = front(), {}
                if app and first and app != first:
                    yield []   # another window came to the front: the rest is not meant for it
                    return
                if 'chrom' in app and ('\n' in rest or rest.count(' ') > 1):
                    try:
                        field = self.browser.focused() or {}
                    except Exception:
                        pass  # check() will stop and ask
                group = None
                if app and not any(name in app for name in ('chrom', 'terminal', 'thunar', 'xfdesktop')):
                    text = about_a_second(rest, interval)   # nothing typed there is ever asked about
                elif lines := draft(rest, field, interval):
                    if replace or field.get('node') != self.trusted:
                        # First what stands before the line break, then the break alone. DeskClients looks what became of it.
                        lines = lines[:1] if lines[0] != '\n' else [] if replace else ['\n']
                    text = ''.join(lines)
                    keys = [['ctrl', 'a']] * replace + [['shift', 'enter'] if t == '\n' else t for t in lines or [['backspace']]]
                    group = [dict(a, text=k, replace=False) if isinstance(k, str) else dict(action='hotkey', keys=k, target=a['target']) for k in keys]
                else:
                    text = re.match('[^\t\n\x1b]+|[\t\n\x1b]', rest)[0]
                    if 'terminal' not in app:   # a command stays in one piece, so that all of it is looked at
                        text = about_a_second(text, interval)
                    # Space activates a focused button. Never use one approval for several activations.
                    writing = field.get('tag') in ('input', 'textarea') and field.get('type') not in ('button', 'submit', 'image', 'reset')
                    if 'chrom' in app and text.count(' ') > 1 and not writing and not field.get('editable'):
                        text = text[:text.index(' ') + 1]
                yield group or [dict(a, text=text, replace=replace)]
                rest, replace = rest[len(text):], False

        def draft(rest, field, interval):
            """Where Enter sends, a line break inside the text is Shift+Enter, which only starts a new line. Up to a Tab."""
            lines = re.match('[^\t\x1b]*', rest)[0]
            if lines == rest:
                lines = rest.rstrip('\n')   # at the end it means Enter
            try:
                if '\n' in lines and multiline(field) and self.judge_page(field, pressing=True):
                    return re.findall(r'\n|[^\n]+', about_a_second(lines, interval))[:20]   # what a transaction can hold
            except Exception:
                pass
            return []

        def entry(a):
            if a['action'] == 'hotkey':
                return [key_name(k) for k in a['keys']] == ['ctrl', 'a']
            return a['action'] == 'type_text' or a['action'] == 'key_press' and key_name(a['key']) in ('tab', 'enter')

        def duration(a):
            return typing_time(a.get('text') or ' ' * a.get('presses', 1), a.get('interval_ms', 0))

        entries = len(actions) > 1 and all(map(entry, actions))
        i = 0
        while i < len(actions):
            a = actions[i]
            name = a['action']
            end, spent = i, 0
            while entries and end < len(actions) and (spent := spent + duration(actions[end])) <= 1000:
                end += 1
            end_, keys = i, 0
            while end_ < len(actions) and glide(actions[end_]) and keys + actions[end_].get('presses', 1) <= TOGETHER:
                keys += actions[end_].get('presses', 1)
                end_ += 1
            if glide(a) and a.get('presses', 1) > TOGETHER and self.gliding():
                for j, done in enumerate(range(0, a['presses'], TOGETHER)):
                    left = a['presses'] - done
                    if j and not self.gliding():     # the page has put the focus somewhere else meanwhile
                        yield i, j, [dict(a, presses=left)]
                        break
                    yield i, j, Run([dict(a, presses=min(TOGETHER, left))])
            elif keys > 1 and self.gliding():
                yield i, 0, Run(actions[i:end_])
                i = end_ - 1
            elif end > i + 1 and active('libreoffice'):
                yield i, 0, actions[i:end]
                i = end - 1
            elif name == 'mouse_down':
                # The service requires down/up in one transaction. Do not hold a button across another action.
                end = i + 1
                while end < len(actions) and actions[end]['action'] == 'move_pointer':
                    end += 1
                if end >= len(actions) or actions[end]['action'] != 'mouse_up':
                    yield i, 0, []
                    return
                yield i, 0, actions[i:end + 1]
                i = end
            elif name == 'type_text' and 'ref' not in a.get('target', {}):
                following = actions[i+1] if i+1 < len(actions) else {}
                key = key_name(following.get('key', '')) if following.get('action') == 'key_press' else ''
                if (a['text'].isprintable() and following.get('presses', 1) == 1
                        and (key == 'tab' and a['text'].count(' ') <= 1 and duration(a) <= 1000
                             or key == 'enter' and active('terminal'))):
                    yield i, 0, [a, following]
                    i += 1
                else:
                    for j, group in enumerate(pieces(a)):
                        yield i, j, group
            elif a.get('presses', 1) > 1 and split_key(key_name(a['key'])):
                for j in range(a['presses']):
                    yield i, j, [dict(a, presses=1)]
            else:
                yield i, 0, [a]
            i += 1

    def new_line(self, before):
        """Did Shift+Enter start a new line in this box? On some pages it sends as well. In doubt it did not."""
        for left in (2, 1, 0):
            try:
                now = self.browser.focused() or {}
                break
            except Exception:
                if not left:
                    return False
                time.sleep(.15)
        if now.get('node') != before.get('node') or not now.get('filled'):
            return False
        (text, *lines), (old, *earlier) = now['filled'], before['filled']
        return text >= old and any(n > o for n, o in zip(lines, earlier))

    @staticmethod
    def presses(action):
        """Does it press a button that has the focus? A text does if it begins with a space or a line break. Shift+Enter is for a new line in a text."""
        keys = {key_name(k) for k in action.get('keys') or [action.get('key') or '']}
        return bool(keys & {'enter', 'space'}) and keys != {'shift', 'enter'} or action['action'] == 'type_text' and action['text'][:1] in (' ', '\n')

    @staticmethod
    def front():
        try:
            return window()['app']
        except Exception:
            return 'chrom'   # not known, so as careful as in the browser

    def terminal(self):
        try:
            return 'terminal' in window()['app']
        except Exception:
            return False   # look() handles the error

    def gliding(self):
        """Is the focus in a page, where arrows only move something? In doubt they go one by one, as before."""
        try:
            win = window()
            return 'chrom' in win['app'] and not win.get('picker') and bool((self.browser.focused() or {}).get('glides'))
        except Exception:
            return False

    def web_control(self):
        """A double click here can activate two controls. Elsewhere preserve the controller's double-click timing."""
        if self.web_action:
            return True
        if not self.item:
            return False
        item, _ = self.item
        return (item['tag'] in ('a', 'button') or item.get('clickable')
                or item['tag'] == 'input' and item['type'] in ('button', 'submit', 'image', 'reset'))

    def judge_action(self, state, action, pixels=False):
        name, target = action.get('action'), action.get('target') or action.get('from') or {}
        if name in ('click', 'mouse_down', 'drag', 'press', 'invoke', 'select', 'focus', 'set_text', 'set_value'):
            if name in ('focus', 'set_text', 'set_value', 'select'):
                return None
            if 'ref' in target:
                win = window()
                self.web_action = 'chrom' in win['app']  # no DOM tag for a numbered accessibility control
                if self.web_action and (box := self.browser.box()):
                    return self.judge_box(box)
                return self.judge_name(self.refs.get((state, target['ref'])), win)
            spot = target.get('point') or target.get('region')
            if not spot:
                return None
            x, y = spot['x'], spot['y']
            if 'width' in spot and spot.get('anchor', 'center') == 'center':
                x, y = x + spot['width'] / 2, y + spot['height'] / 2
            if spot['space'] == 'capture_px':
                if state not in self.shots:
                    raise ValueError('unknown picture')   # stale() sends such a call back before it is judged
                left, top, sx, sy, wide, high = self.shots[state]
                if self.grid and not pixels:
                    x, y = x * wide / self.grid, y * high / self.grid
                x, y = left + x * sx, top + y * sy
            win = window(x, y)
            self.over = win['app']
            if win.get('picker') and 'chrom' in win['app']:
                there = reachable(x, y)
                name = re.search(r'[^\s/|]+\.\w{2,5}(?=\s|$)', there)
                # Cancel closes the dialog without submitting.
                return None if re.search(labels.CANCEL_BUTTON, there) else self.hands_over(name[0] if name else '')
            if 'chrom' in win['app']:
                if box := self.browser.box():
                    return None if box['type'] not in ('alert', 'unknown') and cancels(x, y) else self.judge_box(box)
                return self.judge_page(self.browser.point(x, y), pressing=False)
            return self.judge_name(reachable(x, y), win) if 'thunar' in win['app'] or 'xfdesktop' in win['app'] else None
        if name in ('key_press', 'hotkey', 'hold_key', 'type_text', 'clipboard_write_and_paste'):
            win = window()
            keys = {key_name(k) for k in action.get('keys') or [action.get('key', '')]}
            text = action.get('text') or (action.get('content') or {}).get('data') or ''
            if win.get('picker') and 'chrom' in win['app']:
                name = re.search(r'[^/\n]+\.\w{2,5}$', text.strip())
                return None if keys == {'esc'} else self.hands_over(name[0] if name else '')
            enter = 'enter' in keys or '\n' in text
            if 'chrom' in win['app'] and not pixels and name == 'type_text':
                whole, text = text, re.split('[\t\x1b]', text)[0]   # what comes after a Tab is judged when it is typed
                enter = '\n' in text
            if 'terminal' in win['app']:
                self.typing = ((self.typed if self.typing is None else self.typing) if enter and not text else '') + text
                return self.judge_shell(self.typing) if enter or text else None
            if 'thunar' in win['app'] or 'xfdesktop' in win['app']:
                if 'delete' in keys and (self.user_files or self.there.files):
                    return dict(kind='delete', label=win['title'], url='', key='delete|' + win['title'], delete_key=True, given=bool(self.user_files))
                return None
            if 'chrom' in win['app'] and (box := self.browser.box()):
                # Escape can close an alert just like OK. A Tab only moves on. In a prompt a space is text.
                if box['type'] in ('alert', 'unknown') and ('esc' in keys or '\x1b' in (action.get('text') or '')):
                    return self.judge_box(box)
                return self.judge_box(box) if enter or box['type'] != 'prompt' and ('space' in keys or ' ' in text) or '\n' in (action.get('text') or '') else None
            if 'chrom' in win['app'] and (enter or 'space' in keys or ' ' in text):
                self.web_action = True   # if inspection fails, an approval still covers only one key press
                self.key = (zh.CTRL_ENTER if 'ctrl' in keys else zh.ENTER) if enter else ''
                item = self.browser.focused()
                if multiline(item) and (keys == {'shift', 'enter'} or name == 'clipboard_write_and_paste'
                                        or name == 'type_text' and not pixels and not (text == whole and text.endswith('\n'))):
                    enter, self.key = False, ''   # only starts a new line, for typed text see batches()
                    if (pixels or self.look_only) and 'shift' in keys and item['node'] != self.trusted and (sends := self.judge_page(item, pressing=True)):
                        if self.look_only:
                            return sends
                        self.first_break = item   # where Enter sends, Shift+Enter may send as well
                found = self.judge_page(item, pressing=True, ctrl='ctrl' in keys, space=not enter)
                self.web_action = bool(found or enter and item and item.get('tag') == 'input' and item.get('action'))
                return found
        return None

    grid = None

    def judge_name(self, label, win):
        if 'chrom' in win['app']:
            if label is None:
                return self.unknown_page()
            kinds = WORDS.items()
        elif 'thunar' in win['app'] or 'xfdesktop' in win['app']:
            kinds = [('delete', WORDS['delete'])] if self.user_files or self.there.files else []
        else:
            return None
        clean = clean_label(label or '')
        for kind, words in kinds:
            if risky_label(words, clean) or (kind == 'pay' and priced(label)) or needs_context(kind, clean, win['title']):
                return dict(kind=kind, label=label[:80], url=win['title'], key=f'{kind}|{label}|{win["title"]}')
        if 'chrom' in win['app'] and not NAVIGATION.fullmatch(clean) and PLAIN.match(label or ''):
            return self.unknown_page()
        return None

    def judge_control(self, command, args, item):
        if command == 'paste':
            return self.fills(item, UNSEEN)
        if command == 'input':
            if item['type'] == 'password':
                enter = line_breaks(args.get('text')).endswith('\n')
                found = self.found('login', item['submit'] if enter else '', item)
                return dict(found, enters=True) if enter else dict(found, types=True, key=f"login|{item['name']}|{found['url']}")     # the name tells two fields apart, nobody is shown it
            if found := self.fills(item, args.get('text') or ''):
                return found
            text, item = line_breaks(args.get('text')), dict(item, valid=True)   # it is empty now, but not when Enter comes
            if not text.endswith('\n') and not (self.look_only and '\n' in text and self.judge_page(item, pressing=True)):   # Shift+Enter may send, see lines
                return None   # browser_service.py presses Enter only for a line break at the end
            self.key = zh.ENTER
        return self.again(self.judge_page(item, pressing=command == 'input'))

    def judge_number(self, number, judge):
        """The page and each frame of another site number their elements for themselves, so one number can name several controls, and the click reaches one of them, not always the
        one that was asked about. If one of them would be asked about and the call could reach another, it is not carried out. An element the model was not shown is no other:
        most numbers of a page name some piece of text in a frame as well."""
        rows, before = [], (self.item, self.typing, self.adding, self.key)
        for item in self.browser.node(number):
            self.item, self.typing, self.adding, self.key = before
            found = judge(item)
            rows.append((found, item, (self.item, self.typing, self.adding, self.key), bool(self.hands_in(None))))
        if asked := [row for row in rows if row[0]]:
            shown = len(re.findall(rf'\[{int(number)}\]', self.listed))
            control = lambda item: item.get('clickable') or item.get('editable') or item['tag'] in ('button', 'a', 'input', 'select', 'textarea', 'label', 'summary', 'option')
            if len({row[0]['key'] for row in asked}) > 1 or shown > 1 or not shown and sum(control(row[1]) for row in rows) > 1:
                self.item, self.typing, self.adding, self.key = before
                self.waits = TWICE.format(number=number)
                return None
        # With nothing to ask, what counts is the one that hands something in.
        if row := next(iter(asked), None) or next((row for row in reversed(rows) if row[3]), None) or (rows or [None])[-1]:
            self.item, self.typing, self.adding, self.key = row[2]
        return row and row[0]

    def judge(self, tool, args):
        """The dangerous thing this call would do, or None."""
        self.key, self.here, self.over = '', str(HOME / 'work'), ''
        if tool == 'terminal':   # it stays where the last command went, unless the call says where
            self.here = os.path.normpath(os.path.join(self.place, re.sub(r'^~(?=/|$)', str(HOME), args.get('working_directory') or '')))
        if tool == 'open_window':   # a web address counts like one given to the browser tool, all others only show something
            what = (args.get('what') or '').strip()
            return self.judge('browser', dict(command='new_tab', url=opening.address(what) or what))
        if tool == 'browser':
            command = args.get('command')
            if command in ('click', 'input', 'paste') and (box := self.browser.box_here()):
                self.waits = dialogs.waits([box])   # it is not carried out, so there is nothing to ask
                return None
            if command in ('click', 'input', 'paste'):
                return self.judge_number(args.get('index') or 0, lambda item: self.judge_control(command, args, item))
            if command in ('navigate', 'new_tab') and (hit := shell_hit('forbidden', args.get('url') or '')):
                return dict(kind='forbidden', label=args['url'][:300], url='', key='forbidden|' + args['url'])
            if command in ('navigate', 'new_tab') and (args.get('url') or '').startswith(('mailto:', 'tel:', 'sms:')):
                return dict(kind='send', label=args['url'][:80], url='', key='send|' + args['url'], open_link=True)
            if command in ('navigate', 'new_tab') and (text := carried(args.get('url') or '')):
                url = args['url'].strip()
                return self.fills(dict(url=url if re.match(r'\w+:', url) else 'https://' + url), text)
            return None
        if tool == 'terminal' and args.get('command') in ('run', 'run_async'):
            return self.again(self.judge_shell(args.get('shell_command') or ''))
        if tool == 'terminal' and args.get('command') == 'write_file' and (args.get('path') or '').rsplit('/', 1)[-1] in self.user_files:
            return dict(kind='delete', label=zh.OVERWRITE + args['path'], url='', key='delete|' + args['path'],
                        overwrite=os.path.basename(args['path']))
        if tool == 'terminal' and args.get('command') == 'write_file':   # a script does later what it says now
            content = args.get('content') or ''
            return self.judge_shell(content) if SCRIPT.search(args.get('path') or '') or content.startswith('#!') else None
        if tool in ('task_command', 'local_command'):
            return self.again(self.judge_shell(args.get('command') or ''))
        if tool == 'computer_action':
            self.typing, moved, pixels = None, False, args.get('pixels', False)
            actions = plain(args.get('actions'))
            if found := self.typed_text(actions, args.get('rest')):
                return found
            for self.step, action in enumerate(actions):
                # What a later key goes to is not known yet. DeskClients looks again right before it, with pixels set.
                if moved and action['action'] in KEYBOARD:
                    continue
                moved = moved or not pixels and moves_focus(action)
                before = self.item
                if found := self.again(self.judge_action(args.get('state_id'), action, pixels), before):
                    return found
        return None

    def take(self):
        self.kept.take()
        self.there.take()

    def put_back(self, allowed=()):
        return self.kept.put_back(allowed) + self.there.put_back(allowed)

    def accept(self):
        self.kept.accept()
        self.there.accept()

    def stale(self, args):
        """The picture this call points into is not known here: too old, from before a restart, or its number was copied wrongly. Then nobody can say
        what is at that place, and the controller would turn it down as well. The model looks again; the user has nothing to decide."""
        return args.get('state_id') not in self.shots and any(map(on_picture, plain(args.get('actions'))))

    def no_page(self):
        """No browser runs, or none of its pages is on the screen. Not sure: False."""
        try:
            return self.browser.visible()[0] is None
        except (ConnectionRefusedError, urllib.error.URLError):
            return True
        except Exception:
            return False

    def look(self, tool, args):
        """What this call would do that a person has to allow. A click that could not be made out is no reason to ask where there is nothing to pay or
        send: not over the browser, and no page of it open. A key can still start a command in a terminal, so that is asked about."""
        found = self.look_at(tool, args)
        if found and found['key'] == 'unknown||' and tool == 'computer_action' and 'chrom' not in self.over and not any(
                a['action'] in KEYBOARD for a in plain(args.get('actions'))) and self.no_page():
            return None
        return found

    def look_at(self, tool, args):
        """judge(), but never an exception. A browser that is gone cannot be clicked either; anything else unclear stops."""
        for left in (2, 1, 0):   # a frame that just came or went is not worth a question
            typing = self.typing
            try:
                return self.judge(tool, args)
            except Exception as error:
                reason = error.reason if isinstance(error, urllib.error.URLError) else error
                if isinstance(reason, ConnectionRefusedError):
                    return None
                if not left or isinstance(error, TimeoutError):
                    return dict(kind='unknown', label='', url='', key='unknown||', error=type(error).__name__)
                self.typing = typing
                time.sleep(.15)

    def check(self, tool, args):
        """NOCA's approval function: True stops the action and asks."""
        self.step, self.approved, self.leaving, self.waits = 0, None, (), ''
        self.boxed = [*dialogs.WATCHES[CDP].boxes.values()] if CDP in dialogs.WATCHES else []
        self.web_action = False
        self.item = self.typing = self.adding = None
        # noca_desk.py does not carry these out, so nobody is asked about them.
        found = None if tool == 'computer_action' and (by_number(plain(args.get('actions'))) or self.stale(args)) else self.look(tool, args)
        self.refused = found if found and found['kind'] == 'forbidden' else None
        if self.refused:
            self.typing, self.handing = None, ''
            return False   # nobody is asked; noca_desk.py does not carry it out
        self.handing = self.hands_in(found)
        allowed = bool(found) and found['key'] in self.permits
        if allowed:
            self.approved = self.step, found['key']
        self.leaving = found.get('names') or [n for n in self.user_files if f'“{n}”' in found.get('target', '')] or [*self.user_files, *self.there.files] if allowed and found['kind'] == 'delete' else ()
        if found and not allowed:
            self.asked = found
        return bool(found) and not allowed

    def hands_in(self, found):
        """What this call submits: a form, or something a person had to allow. In doubt it counts."""
        if found and found['kind'] == 'again':
            return found['what']
        if found and found.get('box') == 'beforeunload':
            return ''   # leaving a page hands nothing in
        if found and (found['kind'] in ('fill', 'upload') or found['kind'] == 'delete' and '://' not in (found.get('url') or '')):
            return ''   # nothing is handed in yet, or nothing leaves this computer
        if self.item and (not self.item[0].get('valid', True) or self.item[0].get('dead')):
            return ''   # the browser does not let it go
        if found and (self.key or found.get('enters') or found.get('types')) and found['label'] in ('', zh.UNLABELED):
            where = found.get('title') or found['url']
            if self.english:
                action = 'Enter password' if found.get('types') else 'Press Ctrl+Enter' if self.key == zh.CTRL_ENTER else 'Press Enter'
                return action + (f' ({where})' if where else '')
            return (zh.FILL_PASSWORD if found.get('types') else zh.PRESS.format(self.key or zh.ENTER)) + (f'（{where}）' if where else '')
        if found:
            if self.english:
                label = found['label'][:60] if found['label'] != zh.UNLABELED else ''
                return f'“{label or "Unlabeled button"}”' + (f" ({found['url']})" if found['url'] else '')
            return f"“{found['label'][:60] or zh.UNLABELED_TEXT}”" + (f"（{found['url']}）" if found['url'] else '')
        if not self.item:
            return ''
        item, pressing = self.item
        if item.get('search'):
            return ''
        field = item['tag'] in ('input', 'textarea', 'select', 'option') and item['type'] not in ('submit', 'button', 'image')
        if field and not (pressing and item['tag'] == 'input' and item['action']):
            return ''
        link = item['tag'] == 'a' and item['href'] and not item['href'].startswith(('#', 'javascript:'))
        form = item['action'] and (field or item['tag'] in ('button', 'input') and item['type'] not in ('button', 'reset'))
        writes = self.look_only and item['tag'] in ('button', 'input') and WRITES.search(item['label'])
        if form or not link and SUBMIT.search(item['label']) or writes:
            if self.english:
                label = (item['submit'] if field else item['label'])[:60] or 'Submit the form'
                return f"“{label}” ({item['url'].split('#')[0].split('?')[0]})"
            return f"“{(item['submit'] if field else item['label'])[:60] or zh.SUBMIT_FORM}”（{item['url'].split('#')[0].split('?')[0]}）"
        return ''

    def again(self, found, before=None):
        """When a task may only look: what would hand something in becomes a question of its own, also what is never asked about otherwise."""
        if not self.look_only or found and found['kind'] in ('forbidden', 'fill', 'upload', 'login', 'unknown') or not found and self.item is before:
            return found
        if what := self.hands_in(found):
            return dict(kind='again', what=what, was=found, label=(found or {}).get('label') or what, url=(found or self.item[0]).get('url') or '', amounts=(found or {}).get('amounts') or [],
                        key='again|' + (found['key'] if found else what))
        return found

    def element(self, index, english=False):
        """A readable name for a progress line, from what NOCA saw last."""
        found = re.search(rf'\[{int(index or 0)}\]<(\w+)([^>]*)>?\s*([^\n\[]*)', self.page)
        fallback = f'element {index}' if english else zh.ELEMENT.format(index)
        if not found:
            return fallback
        named = re.search(r'(?:placeholder|aria-label)=([^\s/>]+)', found[2]) or re.search(r'type=(?:submit|button|reset)\b', found[2]) and re.search(r'\bvalue=([^\s/>]+)', found[2])
        kinds = zh.ELEMENT_NAMES
        if english:
            kinds = dict(input='field', textarea='text box', button='button', a='link', select='dropdown')
        return (found[3].strip() or (named[1] if named else '') or kinds.get(found[1], fallback))[:40]

    def carried_out(self):
        """An action went through: what a person allowed was for this one time."""
        self.permits.clear()
        if self.typing is not None:
            self.typed, self.typing = self.typing, None
        if self.adding:
            box, text = self.adding
            self.boxes[box], self.adding = text, None
        what, self.handing = self.handing, ''
        return what


def listed(names):
    """Names for a question. A long list is cut between two names and says how many there are."""
    shown = [f'“{n}”' for n in names]
    while len(shown) > 1 and len('、'.join(shown)) > 260:
        shown.pop()
    return '、'.join(shown) + (zh.NAME_COUNT.format(len(names)) if len(shown) < len(names) else '')


def question(found, english=False):
    if found['kind'] == 'again':
        if english:
            what = question(found['was'], True) if found['was'] else found['what'].replace(f'“{zh.SUBMIT_FORM}”', 'Submit the form', 1)
            return f'{what} This may already have gone through. Try again?'
        said = question(found['was']) if found['was'] else zh.SUBMISSION.format(found['what'])
        return said.replace(zh.APPROVAL_END, zh.REPEAT)
    kind, label = found['kind'], found.get('label') or ''
    url, title = found.get('url'), found.get('title')
    amounts = found.get('amounts') or []
    named = label and label != zh.UNLABELED
    if 'box' in found and english:
        where = f" at {url}" if url else ""
        if found['box'] == 'beforeunload':
            return f'Leave this page{where}? You may lose unsaved changes.'
        if not label:
            return (f"Continue in the dialog{where}? I can’t read the message. "
                    "This may involve a payment, a message, a sign-in or a deletion.")
        reason = dict(pay='This involves a payment.', send='This will send or publish something.',
                      login='This will sign you in or create an account.', delete='This may delete something.',
                      unknown='This will confirm the request.')[kind]
        if found['box'] == 'alert':
            # Match submission notices in either language.
            if kind == 'send' and re.search(labels.SUBMISSION, label, re.I):
                reason = 'This may submit the form.'
            return f'The page{where} says “{label}”\n{reason} Closing this alert has the same effect as clicking OK. Click OK?'
        return f'The page{where} says “{label}”\n{reason} Click OK?'
    if 'box' in found:
        return zh.dialog_question(found, kind, label, url)
    if english:
        if kind == 'fill':
            what = f'“{label}”' if label else 'the copied text'
            return f"Enter {what} on {found['site']}? The site will receive it."
        if kind == 'upload':
            what = f'“{label}”' if label else 'a file'
            return f"Upload {what} to {found['site']}? The site will receive the file."
        if 'target' in found:  # The UI shows the command separately.
            target = ', '.join(f'“{name}”' for name in found['names']) if found.get('names') else found['target']
            if kind == 'delete':
                files = target.replace('”、“', '”, “')
                return f'Delete, move or overwrite {files}?' if files else 'Delete, move or overwrite your files? The AI can’t tell which ones.'
            return f'Send data to {target}?' if target else 'Send data outside this computer? The AI can’t tell where it’s going.'
        if 'overwrite' in found:
            return f"Overwrite “{found['overwrite']}”?"
        if found.get('delete_key'):
            window = f' window “{label}”' if label else ''
            return f'Press Delete in the file manager{window}? This may delete your files.'
        if found.get('open_link'):
            if label.startswith('tel:'):
                return f'Open “{label}”? This may start a phone call.'
            return f'Open “{label}”? This will send or publish something.'

        where = 'on this computer'
        if url and not title and '://' not in url:
            where = f'in the “{url}” window'
        elif url:
            where = f'on “{title}” ({url})' if title else f'on {url}'
        if found.get('enter'):
            key = 'Ctrl+Enter' if found['ctrl'] else 'Enter'
            return f'Press {key} {where}? This may send the message.'
        money = ' The page shows ' + ', '.join(amounts) + '.' if amounts else ''
        if kind == 'unknown':
            return (f'Continue {where}? The AI can’t tell what it’s about to click. '
                    f'It may involve a payment, a message, a sign-in or a deletion.{money}')
        action = f'Click “{label}”' if named else 'Click a button with no text'
        if found.get('types'):
            action = 'Enter the password'
        elif not named and found.get('enters'):
            action = 'Press Enter to submit'
        reason = dict(pay='involves a payment', send='will send or publish something',
                      login='will sign in or create an account', delete='may delete something')[kind]
        return f'{action} {where}? This {reason}.{money}'

    return zh.action_question(found, kind, label, url, title, amounts, named)
