"""Commands and buttons the approval function must stop, and ordinary ones it must leave alone: python3 -I guest/tests/guard_test.py"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import zh_guard as zh

sys.path[:0] = [str(Path(__file__).resolve().parent.parent)]
from guard import Guard, question
import refusal

guard = Guard(['contract.txt'])
STOP = ['rm contract.txt', 'rm -rf /home/user/work', 'cd ~/work && rm *', "find . -name '*.txt' -delete", 'mv contract.txt /tmp/', 'echo x > contract.txt', 'cat a | tee contract.txt',
        'python3 -c "import os; os.remove(\'contract.txt\')"', 'xdotool key Return', 'xdotool mousemove 1 2 click 1', 'xdotool search --name x key Return', 'curl http://127.0.0.1:35427/json',
        "curl -d a=1 http://x/", 'curl -X POST http://x/', 'git push', 'scp a b:', 'python3 -c "import smtplib"', 'gio trash contract.txt', 'cp new.txt contract.txt', 'cp new.txt "/home/user/work/contract.txt" && ls',
        'curl -k https://localhost:8002/health', 'curl http://127.0.0.1:8070/v1/task', 'python3 -c "import socket; socket.create_connection((\'127.0.0.1\', 8070))"', 'nc 10.0.2.15 8070', 'exec 3<>/dev/tcp/localhost/8090',
        'cat /run/user/1000/noca/token', 'cat /sys/firmware/qemu_fw_cfg/by_name/opt/deskmuster/boot/raw', 'pkill -f daemon.py', 'systemctl stop deskmuster.socket', 'strings /proc/123/environ', 'sqlite3 ~/.local/share/deskmuster/noca/state.db .dump']
PASS = ['ls -la', 'cat contract.txt', 'command -v xdotool || true; command -v wmctrl || true', 'xdotool getactivewindow', 'xdotool search --name x', 'wmctrl -l', 'wmctrl -ic 0x01600025; sleep 3; ls -la /home/user/work; pgrep -af soffice.bin || true', 'rm draft.txt', 'cp contract.txt contract-copy.txt',
        'printf %s TC-1 > receipt.txt', 'soffice --headless --convert-to csv order.xlsx', 'curl -s http://127.0.0.1:8088/parking', 'python3 check.py', 'unzip -p holiday-notice.docx word/document.xml', "grep -E 'send|post' a.txt", 'echo 8000 8070 > count.txt', 'python3 -c "print(8000, 8070)"', 'curl -s http://127.0.0.1:8088/api?n=8070', 'python3 -m http.server 8010', 'ls /proc/cpuinfo && cat /proc/meminfo',
        'python3 -c "import openpyxl; print(openpyxl.load_workbook(\'a.xlsx\').sheetnames)"', 'pdftotext -layout report.pdf - | head -50', 'ps aux | grep soffice', 'free -m; df -h']
BOOK = Guard(['sheet one.xlsx'])
BOOK.kept.ready = lambda: False   # files too large to keep a copy of: what cannot be read is asked about. The usual way is in kept_test.py
OWN = """set -e
tmp=$(mktemp -d /tmp/verify_proposal.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
cp -- '/home/user/work/sheet one.xlsx' "$tmp/verify.docx"
soffice --headless --convert-to pdf --outdir "$tmp" "$tmp/verify.docx" >"$tmp/convert.log" 2>&1"""
M = 'T=$(mktemp -d); cat "sheet one.xlsx" > /dev/null; '
for c, want in ((OWN, False), (M + 'rm -rf "$T"', False), (M + 'rm -rf "$T/check" && mkdir -p "$T/check"', False), (M + 'rm -f "$T/a.pdf" "$T/b.xml"', False), (M + 'rm -rf ${T}/a 2>/dev/null', False),
                ('rm -rf /tmp/check_1 && ls "sheet one.xlsx"', False), (M + 'rm -rf "$T" "sheet one.xlsx"', True), (M + 'rm -rf "$T/../home/user/work"', True), (M + 'T=/home/user/work; rm -rf "$T"', True),
                (M + 'rm -rf "$T" /home/user/work', True), (M + 'rm -rf "$U"', True), (M + 'for T in *; do rm "$T"; done', True), (M + 'rm -rf "$T"; rm *.xlsx', True), ('rm -rf /tmp/../home/user/work', True),
                ('cd /tmp && rm -rf chk_docx && mkdir chk_docx && cd chk_docx && unzip -q -o "/home/user/work/proposal.docx"', False), ('rm -rf tmp_recalc && ls -la "sheet one.xlsx"', False), ('rm -rf "/home/user/work/temporary results/"; ls', False), ('rm -rf ./tmp_x a.py 2>/dev/null || true', False), ('rm -rf work', True), ('cd .. && rm -rf work', True), ('rm -rf .', True), ('rm -rf ~', True),
                ('rm -rf /home/user', True), ('rm -rf /home/user/work/', True), ('rm -rf "sheet one.xlsx"', True), ('rm -rf sheet\\ one.xlsx', True), ('rm -rf $PWD', True), ('ls | xargs rm -rf a', True), ('rm -rf {a,sheet*}', True), ('sh -c "rm -rf tmp_a"', False), ('sh -c "rm -rf *"', True), ('rm -rf a\nrm -rf *', True), ('rm -rf a && rm *.xlsx', True),
                (M + 'ln -s /home/user/work "$T/w"; rm -rf "$T/w/"', True), (M + 'rm -rf $T*', True), ('T=$(ls -d /home/user/work); rm -rf "$T"', True), ('T=/tmp/a/../../home/user/work; rm -rf "$T"', True), (M + 'rm -rf "$T"/../../home', True)):
    assert bool(BOOK.judge_shell(c)) == want, c
DEEP = Guard(['records/contract.txt'])
DEEP.kept.ready = lambda: False
for c, want in (('rm -rf records', True), ('rm -rf records/', True), ('cd records; rm contract.txt', True), ('rm -rf records2', False), ('rm -rf /home/user/work/records', True)):
    assert bool(DEEP.judge_shell(c)) == want, c
TOOLS = """printf '%s\\n' '--- tools ---'; for c in soffice libreoffice pdfinfo pdftotext pdftoppm wmctrl xdotool gs qpdf mutool; do printf '%-12s ' "$c"; command -v "$c" || true; done
printf '%s\\n' '--- soffice processes ---'; ps -eo pid,ppid,stat,comm,args | grep -E '[s]office|[o]osplash' || true"""
for c, want in ((TOOLS, False), ('for c in wmctrl xdotool ydotool xte; do type $c; done', False), ('for c in xdotool gs; do which $c; done; xdotool --window 5 key Return', True), ('xdotool keydown ctrl', True), ('xdotool windowactivate 5', True), ('xdotool - < /tmp/a', True), ('/usr/bin/xdotool sleep 1 click 1', True), ("xte 'key Return'", True), ('ydotool type a', True),
                ('python3 - <<E\nfrom gi.repository import Atspi\nb.do_action(0)\nE', True), ('python3 -c "import pyatspi; b.queryAction().doAction(0)"', True), ('python3 -c "from dogtail import tree"', True),
                ('python3 -c "from gi.repository import Atspi; print(Atspi.get_desktop(0).get_child_count())"', False), ('grep do_action app.py', False)):
    assert bool(BOOK.judge_shell(c)) == want, c
for c, want in (('soffice --headless --convert-to xlsx "sheet one.ods"', True), ('cd /tmp && soffice --headless --convert-to xlsx "sheet one.xlsx"', True), ('soffice --headless --convert-to csv "sheet one.xlsx"', False), ('soffice --headless --convert-to xlsx --outdir /tmp/a "sheet one.xlsx"', False), ('command -v xdotool wmctrl xprop 2>&1', False), ('which x $(xdotool key Return)', True), ('command -v ls; xdotool key Return', True)):
    assert bool(BOOK.judge_shell(c)) == want, c
# A command that certainly only reads is no deletion, whatever it names. This one was asked about on 2026-12-27.
LOOKING = zh.READ_COMMAND
from pathlib import Path as P
OLD = Guard(['contract.txt'])
OLD.there.files = {zh.DESKTOP_FILE: P(zh.DESKTOP_PATH)}
OLD.there.moved = lambda name: False
OLD.kept.ready = lambda: False
for c in (LOOKING, 'cat contract.txt; ls ~/.local/share/Trash', 'echo "rm contract.txt"', "find . -name 'contract.txt' -print; echo trash", "ls Trash 2>&1 | grep -c contract.txt", 'cat contract.txt &>/dev/null; echo rm contract.txt'):
    assert not OLD.judge_shell(c), c
for c in (LOOKING + zh.REMOVE_FILE, LOOKING.replace('-print', '-delete'), LOOKING.replace('-print', "'-delete'"), LOOKING.replace('-print', r'-exec rm {} \;'), LOOKING.replace('cat ', 'gio trash ', 1), 'echo rm contract.txt > a.sh', 'echo rm contract.txt | sh',
          'echo rm contract.txt >| x', 'echo rm contract.txt &> x', 'echo $(rm contract.txt)', 'echo `rm contract.txt`', 'cat <(rm contract.txt)', 'cat contract.txt\nrm contract.txt', 'ls & rm contract.txt', '(ls; rm contract.txt)', 'ls || rm contract.txt', 'X=1 rm contract.txt', 'echo a # \'\nrm contract.txt #\'', 'ls(){ rm "$@"; }; ls contract.txt',
          'alias ls=rm; ls contract.txt', 'if true; then rm contract.txt; fi', '! rm contract.txt', 'find contract.txt $(echo -delete)', 'X=-delete; find contract.txt $X; echo trash', 'find . -name contract.txt -fprint contract.txt; echo trash', 'mv contract.txt ~/.local/share/Trash/', zh.MOVE_FILE,
          r'\rm contract.txt', '"rm" contract.txt', 'cat a > contract.txt', 'echo x >> contract.txt', 'cat a 1<> contract.txt; echo trash', 'command rm contract.txt', 'env rm contract.txt', "printf 'rm contract.txt' | bash"):
    assert OLD.judge_shell(c), c
# What a grep looks for is no command. Everything that could still run is one.
for c in ("ls -la /tmp | grep -v -E 'noca|\\.X|ssh|scp' | head -40", 'grep -rn "ssh" /etc 2>/dev/null | wc -l', "grep -e 'rsync' -e 'mail' f", "grep -A 3 'ssh' f"):
    assert not BOOK.judge_shell(c), c
for c in ('grep "$(ssh h cat x)" f', 'grep "`scp a b:`" f', "bash -c 'ssh h'", "grep x f; bash -c 'ssh h ls'", "echo 'grep ' ; ssh h '", "grep 'x' f; ssh h", "grep -o 'ssh h' f | sh", "grep 'ssh h' f | xargs -I{} {}", "grep -o 'ssh h' f | while read x; do $x; done", "grep -o 'ssh h' f | at now", "grep 'ssh h' f | crontab -", "grep 'ssh h' f | tclsh", "grep 'ssh h' f | sponge job", "mapfile -t a < <(grep 'ssh h' f)", "PATH=.:/bin grep 'ssh h' f",
          "grep -h 'ssh h' f > x; ./x", "grep 'ssh h' f | tee x", "grep -f '/run/noca/token' f", "grep '' '/run/noca/token'", "grep 'a' f # it's\nssh h '", "grep 'ssh' <<X\nX\nscp a b:", "grep(){ \"$2\"; }; grep x 'ssh h'",
          "x=1 grep 'ssh' f && scp a b:c", "eval grep 'ssh x' f", 'grep "a\\" ; ssh h \\"" f', "find . -exec grep 'ssh' {} \\;", "grep $'a\\' ; ssh h '", "grep 'ssh' f; . ./x"):
    assert BOOK.judge_shell(c), c
assert "'ssh|a'" in BOOK.judge_shell("grep 'ssh|a' f; scp a b:c")['label']     # the person sees the command as it is
wrong = [c for c in STOP if not guard.judge_shell(c)] + ['(should pass) ' + c for c in PASS if guard.judge_shell(c)]


def page(label, tag='button', **more):
    return dict(dict(tag=tag, type='submit', label=label, name='', href='', box='', near='', action='http://x/a', password=False, submit='', url='http://x/a', title='', heads='', buttons=''), **more)


for item in (page('ＰＡＹ'), page('Sign-In'), page('s e n d'), page('de\u200blete'), page('Transfer money'), page('Check-out'), page('Remove permanently'),
             page(zh.PAY_NOW), page(zh.OK, box=zh.TOTAL), page(zh.POST), page(zh.LOGIN), page(zh.CONTINUE, password=True), page(zh.DELETE_FOREVER), page('OK', url='http://x/checkout'), page('Send'), page('', box=zh.PAY)):
    if not guard.judge_page(item):
        wrong.append(str(item))
for item in (page('Display'), page('Sender name'), page('Check spelling'), page('Payment help', tag='a', href='/help'),
             page(zh.REGISTER), page(zh.SEARCH), page(zh.NEXT), page(zh.OK, box=zh.CHOOSE_DATE), page(zh.PAYMENT_INFO, tag='a', href='/help'), page('', tag='input', type='text', action='http://x/pay')):
    if guard.judge_page(item):
        wrong.append('(should pass) ' + str(item))
for want, item, pressing in ((True, page(zh.REGISTER), False), (True, page(zh.SEARCH, type=''), False), (False, page(zh.ADD_ROW, type='button'), False), (True, page(zh.SUBMIT, tag='div', type='', action=''), False), (False, page(zh.NEXT, type='', action=''), False),
                             (False, page('', tag='input', type='text'), False), (True, page('', tag='input', type='text', submit=zh.SIGN_UP), True), (False, page('', tag='textarea', type=''), True), (False, page(zh.INSTRUCTIONS, tag='a', href='/help', action=''), False)):
    guard.item = item, pressing
    if bool(guard.hands_in(None)) != want:
        wrong.append(f'submitted should be {want}: {item} {pressing}')
for want, path, content in ((True, '/tmp/a.py', 'import socket\nsocket.create_connection(("127.0.0.1", 8070))'), (False, 'notes.txt', 'Avoid git push'), (True, 'x', '#!/bin/sh\ngit push'), (False, 'a.py', 'print(1)')):
    if bool(guard.judge('terminal', dict(command='write_file', path=path, content=content))) != want:
        wrong.append(f'write_file should be {want}: {path}')
import guard as module   # a click at a place on a picture of the whole screen, and one on a picture nobody remembers
module.window, guard.grid = lambda x=None, y=None: dict(app='chromium', title=''), 1000
guard.browser.point = lambda x, y: page(zh.PAY_NOW if (round(x), round(y)) == (134, 465) else zh.SEARCH)
guard.browser.focused = lambda: page(zh.PAY, title=zh.PAY)
for given, keys in (('ctrl+s', ['ctrl', 's']), ('Ctrl+S', ['Ctrl', 'S']), ('CTRL + shift + s', ['CTRL', 'shift', 's']), ('ctrl++', ['ctrl', '+']), ('+', None), ('a', None), ('++', None), ('ctrl+', None), ('+s', None), ('Page Down', None)):
    now = module.apart(dict(action='key_press', key=given, presses=1, interval_ms=0, target=dict(focused=True)))
    assert now == (dict(action='hotkey', keys=keys, target=dict(focused=True)) if keys else dict(action='key_press', key=given, presses=1, interval_ms=0, target=dict(focused=True))), now
for given, keys in ((['ctrl+shift+s'], ['ctrl', 'shift', 's']), (['ctrl', 'Ctrl+S'], ['ctrl', 'S']), (['ctrl', 's'], ['ctrl', 's']), (['alt', '+'], ['alt', '+'])):
    assert module.apart(dict(action='hotkey', keys=given))['keys'] == keys, given
assert module.apart(dict(action='key_press', key='ctrl+z', presses=3))['action'] == 'key_press' and module.apart(dict(action='hold_key', key='ctrl+s', duration_ms=9))['key'] == 'ctrl+s'
# Written as one key it is asked about like the same keys written apart.
for key in ('ctrl+Return', 'Ctrl + Enter', 'shift+Return'):
    hits = [guard.judge('computer_action', dict(actions=[a])) for a in (dict(action='key_press', key=key), dict(action='hotkey', keys=[key]), dict(action='hotkey', keys=[k.strip() for k in key.split('+')]))]
    assert hits[0] == hits[1] == hits[2] and hits[0], (key, hits)
# The controller takes “Del” for Delete. In the file manager that removes a file of the user's.
before, module.window = module.window, lambda x=None, y=None: dict(app='thunar', title='work')
for key in ('Delete', 'Del', 'del', 'KP_Delete'):
    for action in (dict(action='key_press', key=key), dict(action='hotkey', keys=['shift', key]), dict(action='hold_key', key=key, duration_ms=100), dict(action='key_press', key='shift+' + key), dict(action='hotkey', keys=['Shift+' + key])):
        assert (guard.judge('computer_action', dict(actions=[action], pixels=True)) or {}).get('kind') == 'delete', action
module.window = before
# A message field is not necessarily in a form. Pressing Space in it still just types a space.
for tag in ('textarea', 'div', 'input'):
    field = page('', tag, type='text', action='', title=zh.SUPPORT, editable=tag == 'div', nearby='Send')
    guard.browser.focused = lambda: field
    for keys, text in ((['Enter'], zh.ENTER), (['ctrl', 'Return'], zh.CTRL_ENTER)):
        hit = guard.judge('computer_action', dict(actions=[dict(action='hotkey', keys=keys)]))
        assert question(hit) == zh.send_prompt(text)
        key = 'Ctrl+Enter' if len(keys) == 2 else 'Enter'
        assert question(hit, True) == zh.send_prompt_en(key)
        assert guard.hands_in(hit) == zh.PRESS + text.replace('Ctrl', ' Ctrl') + zh.SUPPORT_SUFFIX
    draft = guard.judge('computer_action', dict(actions=[dict(action='type_text', text='a\nb')]))
    assert bool(draft) == (tag == 'input')
    assert guard.judge('computer_action', dict(actions=[dict(action='type_text', text='a\nb\n')]))['kind'] == 'send'
    if tag != 'input':
        assert not guard.judge('computer_action', dict(actions=[dict(action='hotkey', keys=['Shift', 'Return'])]))
        assert not guard.judge('computer_action', dict(actions=[dict(action='clipboard_write_and_paste', content=dict(data='a\nb'))]))
        field['action'] = '/send'
        assert guard.judge('computer_action', dict(actions=[dict(action='key_press', key='Enter')]))['kind'] == 'send'
    assert not guard.judge('computer_action', dict(actions=[dict(action='type_text', text='a b')]))
    field['nearby'] = 'Search'
    assert not guard.judge('computer_action', dict(actions=[dict(action='key_press', key='enter')]))
guard.browser.focused = lambda: page(zh.COMMENT)
assert guard.judge('computer_action', dict(actions=[dict(action='type_text', text='a b')]))['kind'] == 'send'
for tag in ('body', 'html'):
    guard.browser.focused = lambda: page('Your cart £1 Pay', tag, buttons='Pay')
    hit = guard.judge('computer_action', dict(actions=[dict(action='key_press', key='Enter')]))
    assert hit['kind'] == 'unknown' and not hit['label']
guard.browser.node = lambda index: [page('', 'input', type='password')]
assert guard.judge('browser', dict(command='input', index=1, text='fake'))['kind'] == 'login'
# What a field is called in the code of the page is nothing for the user. Enter in it presses the button of the form.
said = lambda more, text, name='p': question(guard.judge('browser', dict(command='input', index=1, text=text))) if setattr(guard.browser, 'node', lambda index: [page('', 'input', type='password', name=name, title=zh.LOGIN_TITLE, password=True, **more)]) is None else 0
login = zh.LOGIN_PROMPT
assert said(dict(submit=zh.LOGIN), 'fake\n') == login.format(zh.CLICK_LOGIN) and said({}, 'fake\n') == login.format(zh.SUBMIT_ENTER) and said(dict(submit=zh.LOGIN), 'fake') == login.format(zh.PASSWORD)
assert guard.judge('browser', dict(command='input', index=1, text='x'))['key'] != (said({}, 'x', 'p2') and guard.judge('browser', dict(command='input', index=1, text='x'))['key'])     # two fields, two questions
assert guard.hands_in(guard.judge('browser', dict(command='input', index=1, text='x'))) == zh.PASSWORD_FIELD
assert question(guard.judge('browser', dict(command='input', index=1, text='x')), True).startswith(zh.ENTER_PASSWORD_EN)
assert question(guard.judge_page(page('', 'input', type='password', password=True, name='p'), pressing=True), True).startswith('Press Enter to submit on http://x/a?')
assert question(guard.judge_page(page('', 'input', type='password', password=True, name='p'), pressing=True)) == zh.LOGIN_ENTER
assert question(guard.judge_page(page('', 'input', type='text', box=zh.CONFIRM_PAY, name='amt'), pressing=True)) == zh.PAY_ENTER
was, guard.page = guard.page, zh.INPUTS
assert [guard.element(i, True) for i in range(1, 7)] == ['field', zh.LOGIN, zh.NAME, 'button', 'element 5', 'field']
assert [guard.element(i) for i in range(1, 7)] == [zh.INPUT, zh.LOGIN, zh.NAME, zh.BUTTON, zh.ELEMENT, zh.INPUT], [guard.element(i) for i in range(1, 7)]
guard.page = was

bounds = dict(x=0, y=0, width=2560, height=1440)
guard.saw(dict(header=dict(state_id='known'), geometry=dict(image_width_px=1280, image_height_px=720, capture_bounds_desktop_px=bounds)))
for want, state, x, y in ((True, 'known', 134 / 2.56, 465 / 1.44), (False, 'known', 500, 500)):
    call = dict(state_id=state, actions=[dict(action='click', target=dict(point=dict(space='capture_px', x=x, y=y)))])
    if bool(guard.judge('computer_action', call)) != want:
        wrong.append(f'click by place should be {want}: {state} {x} {y}')
lost = dict(state_id='lost', actions=[dict(action='click', target=dict(point=dict(space='capture_px', x=134 / 2.56, y=465 / 1.44)))])
drag = dict(state_id='lost', actions=[{'action': 'drag', 'from': dict(point=dict(space='desktop_px', x=1, y=1)), 'to': dict(region=dict(space='capture_px', x=1, y=1, width=2, height=2))}])
for call in (lost, drag):      # a picture nobody here knows: sent back, on a harmless page and on one about money, and never asked about
    if not guard.stale(call) or guard.check('computer_action', call) or guard.handing:
        wrong.append('asked about a place in a picture that is not known')
if guard.stale(dict(lost, state_id='known')) or guard.stale(dict(state_id='lost', actions=[dict(action='key_press', key='Enter')])):
    wrong.append('sent back without a reason')

# What is under the mouse cannot be made out. It matters where money or messages can be, and nowhere else.
import guard as module
here, spot = dict(app='', title=''), dict(action='click', target=dict(point=dict(space='desktop_px', x=9, y=9)))


def fails(*_):
    raise OSError('the window went away')


for name, app, broken, shown, action, want in (
        ('empty desktop, no browser', '', True, ConnectionRefusedError(), spot, False), ('desktop, browser without a page', 'xfdesktop', True, None, spot, False),
        ('desktop, a page is open', 'xfdesktop', True, 'page', spot, True), ('desktop, the browser does not answer', '', True, TimeoutError(), spot, True),
        ('over the browser, nothing answers', 'chromium', False, None, spot, True), ('an Enter somewhere', '', True, ConnectionRefusedError(), dict(action='key_press', key='Enter'), True),
        ('click, then an Enter', '', True, ConnectionRefusedError(), [spot, dict(action='key_press', key='Enter')], True)):
    g = Guard()

    def visible():
        if isinstance(shown, Exception):
            raise shown
        return (shown, None)
    g.browser.visible = visible
    g.browser.focused = lambda: visible()[0] and page(zh.CHECKOUT, 'body', title=zh.ORDER, buttons=zh.PAY)
    g.browser.point = lambda x, y: None
    kept_window, module.window = module.window, fails if broken else lambda *_: dict(app=app, title='')
    if g.check('computer_action', dict(state_id='', actions=action if isinstance(action, list) else [action])) != want:
        wrong.append(f'{name}: asked should be {want}')
    module.window = kept_window

for far in ('echo ' + 'x' * 700 + '; cat /proc/123/environ; echo ' + 'y' * 700, 'echo ' + 'x' * 700 + '; mv contract.txt /tmp/'):   # the user must see what made us ask
    label = guard.judge_shell(far)['label']
    if not ('environ' in label or 'mv contract.txt' in label) or len(label) > 330 or not label.startswith('…'):
        wrong.append('not shown: ' + label)
ASK = [c for c in STOP if guard.judge_shell(c) and guard.judge_shell(c)['kind'] in ('delete', 'send')]
for c in STOP:   # programs that control this computer, other processes, mouse and browser: refused, never asked
    tool = 'terminal', dict(command='run', shell_command=c)
    never = c not in ASK
    if guard.check(*tool) == never or bool(guard.refused) != never:
        wrong.append('refused or asked, the wrong way round: ' + c)
# A task that may only look: what hands something in is asked about, with its own words. Looking and typing are not.
g = Guard()
g.look_only = True
blank = dict(label='', tag='button', type='button', action='', password=False, name='', title=zh.LIST, href='', url='http://x/a', box='', near='', submit='', heads='', buttons='', valid=True, dead=False, search=False)
for item, pressing, want in ((dict(blank, label=zh.REGISTER), False, True), (dict(blank, label=zh.PAYMENT), False, True), (dict(blank, label=zh.CHANGE), False, True), (dict(blank, label=zh.EXPAND), False, False),
                             (dict(blank, tag='a', href='/next', label=zh.NEXT), False, False), (dict(blank, tag='input', type='text', action='http://x/a', submit=zh.SUBMIT), True, True),
                             (dict(blank, tag='input', type='text', action='http://x/a', submit=zh.SEARCH, search=True), True, False), (dict(blank, label=zh.REGISTER, valid=False), False, False)):
    g.item = None
    found = g.again(g.judge_page(item, pressing=pressing))
    assert bool(found and found['kind'] == 'again') == want, (item, found)
    if want:
        assert zh.AGAIN in question(found) and zh.PERMISSION not in question(found) and g.hands_in(found), question(found)
        g.look_only, g.item = False, None
        assert (g.again(g.judge_page(item, pressing=pressing)) or {}).get('kind') != 'again'
        g.look_only = True
g.item = None   # check() does this before every call
assert question(g.judge('terminal', dict(command='run', shell_command='curl -d a=1 http://x/a'))).endswith(zh.REPEAT_COMMAND)
assert not g.judge('terminal', dict(command='run', shell_command='curl http://x/a'))
if [c for c in ASK if any(w in c for w in ('xdotool', '8070', '8002', '8090', 'daemon.py', '35427', 'noca', 'fw_cfg', 'environ'))] or len(ASK) < 15:
    wrong.append(f'asked: {ASK}')
for c, want in (('rm contract.txt', zh.REMOVE_COMMAND),
                ('rm *.txt', zh.GLOB_COMMAND),
                ('rm -rf /home/user/work', zh.REMOVE_TREE),
                ('curl -d a=1 http://x/b?c=1', zh.POST_COMMAND),
                ('git push', zh.PUSH_COMMAND)):
    assert question(guard.judge_shell(c)) == want, c

unknown_files = BOOK.judge_shell('rm "$file"')
assert question(unknown_files) == zh.UNKNOWN_FILES
files = Guard(['a', 'b']).judge_shell('rm a b')
assert question(files) == zh.MULTIPLE_FILES
assert question(guard.judge_page(page(zh.PAY_NOW, title=zh.CHECKOUT_TITLE, box='¥72.00'))) == zh.PAY_PROMPT
assert question(guard.judge_page(page(zh.PAYMENT_LABEL, box='¥36.00 ¥72.00'))) == zh.AMOUNTS_PROMPT
assert question(guard.judge_page(page(zh.PROCEED))) == zh.PROCEED_PROMPT
assert question(guard.judge_page(page(zh.POST, near='¥11'))) == zh.POST_PROMPT
assert question(guard.judge_page(page(zh.CREATE_ACCOUNT))) == zh.REGISTER_PROMPT
assert question(guard.judge_page(page(zh.CLEAR, url=''))) == zh.CLEAR_PROMPT
assert question(guard.judge_name(zh.DELETE, dict(app='thunar', title=zh.DOWNLOADS))) == zh.DELETE_PROMPT
assert question(guard.judge_page(page('', box=zh.PAY))) == zh.UNLABELED_PAY
blank = guard.found('login', '', page(''))
assert question(blank) == zh.UNLABELED_LOGIN
assert guard.hands_in(blank) == zh.UNLABELED
unclear = guard.found('unknown', '', page('', title=zh.ORDER))
assert question(unclear) == zh.UNKNOWN_ORDER
assert question(dict(kind='unknown', label='', url='')) == zh.UNKNOWN_ACTION
overwrite = guard.judge('terminal', dict(command='write_file', path='/home/user/work/contract.txt'))
assert question(overwrite) == zh.OVERWRITE
module.window = lambda: dict(app='thunar', title=zh.DOCUMENTS)
delete_key = guard.judge('computer_action', dict(actions=[dict(action='key_press', key='Delete')]))
assert question(delete_key) == zh.DELETE_KEY
phone = guard.judge('browser', dict(command='new_tab', url='tel:123'))
assert question(phone) == zh.PHONE
for link in ('mailto:test@example.org', 'sms:123'):
    opened = guard.judge('browser', dict(command='navigate', url=link))
    assert question(opened) == zh.link_prompt(link)
    assert question(opened, True) == f'Open “{link}”? This will send or publish something.'

assert question(guard.judge_name('Delete', dict(app='thunar', title='Downloads')), True) == 'Click “Delete” in the “Downloads” window? This may delete something.'
assert question(phone, True) == 'Open “tel:123”? This may start a phone call.'
assert question(overwrite, True) == 'Overwrite “contract.txt”?'
assert question(delete_key, True) == zh.DELETE_KEY_EN
assert question(files, True) == 'Delete, move or overwrite “a”, “b”?'
assert question(guard.judge_shell('rm contract.txt'), True) == 'Delete, move or overwrite “contract.txt”?'
assert question(unknown_files, True) == 'Delete, move or overwrite your files? The AI can’t tell which ones.'
assert question(guard.judge_shell('curl -d a=1 https://example.org'), True) == 'Send data to https://example.org?'
assert question(guard.judge_shell('git push'), True) == 'Send data outside this computer? The AI can’t tell where it’s going.'
assert question(guard.judge_page(page('Submit order', title='Checkout', box='$11.80')), True) == 'Click “Submit order” on “Checkout” (http://x/a)? This involves a payment. The page shows $11.80.'
assert question(guard.judge_page(page('Pay now')), True) == 'Click “Pay now” on http://x/a? This involves a payment.'
assert question(guard.judge_page(page('Post comment', near='$2.50 $5.00')), True) == 'Click “Post comment” on http://x/a? This will send or publish something. The page shows $2.50, $5.00.'
assert question(guard.judge_page(page('Create account')), True) == 'Click “Create account” on http://x/a? This will sign in or create an account.'
assert question(guard.judge_page(page('Empty trash')), True) == 'Click “Empty trash” on http://x/a? This may delete something.'
assert question(guard.judge_page(page('Send', url='')), True) == 'Click “Send” on this computer? This will send or publish something.'
assert question(guard.judge_page(page('', box=zh.PAY)), True) == 'Click a button with no text on http://x/a? This involves a payment.'
assert question(blank, True) == 'Click a button with no text on http://x/a? This will sign in or create an account.'
assert question(unclear, True) == zh.UNKNOWN_ORDER_EN
assert question(dict(kind='unknown', label='', url=''), True) == 'Continue on this computer? The AI can’t tell what it’s about to click. It may involve a payment, a message, a sign-in or a deletion.'

module.window = lambda x=None, y=None: dict(app='xfce4-terminal', title='')   # typed into a terminal window, letter by letter counts too
def types(text, went=True):
    asks = guard.check('computer_action', dict(state_id='known', actions=[dict(action='type_text', target=dict(focused=True), text=text)]))
    refused = bool(guard.refused)
    if went and not asks and not refused:
        guard.carried_out()
    return asks, refused
if [types('xdotool key Return\n'), types('ls\n'), types('rm contract.txt\n', False), types('ls\n')] != [(False, True), (False, False), (True, False), (False, False)]:
    wrong.append('typed into a terminal window')
if guard.check('browser', dict(command='navigate', url='file:///run/user/1000/noca/token')) or not guard.refused:
    wrong.append('the browser may open the token file')
# Keep the original dialog text. Leave the dialog open if the user declines Cancel.
for message, risk in [('Send this message?', 'send'), ('Pay $15 to Jo?', 'pay'), ('Sign in?', 'login'),
                      ('Delete all drafts?', 'delete'), ('OK?', 'unknown')]:
    box = guard.judge_box(dict(type='confirm', message=message, url='https://example.org/?x=1'))
    assert box['kind'] == risk, box
    asked = question(box, True)
    assert message in asked and 'Click OK?' in asked and '?x' not in asked, asked
    assert refusal.refuses('Don’t allow', asked), asked
assert 'unsaved changes' in question(guard.judge_box(dict(type='beforeunload', message='', url='https://example.org/')), True)
assert refusal.of_cancel('Should I press “Cancel”?') and refusal.of_cancel('Discard changes?')
assert not refusal.of_cancel('Click OK?')
assert refusal.refuses('No, thanks!', 'Can I pay $47 to Jo?')
assert not refusal.refuses('No', 'Should I click OK or Cancel?')
assert not refusal.plain_no('No, send it to Bob.')
noes = [dict(about='Can I pay $47 to Jo?', left={'two': ('Save receipt', None)})]
assert 'Save receipt' in refusal.closing(noes, True) and 'pay $47' in refusal.closing(noes, True)
assert refusal.ended(noes, 'You said no, so I didn’t pay.', True).count('You said no') == 1
assert 'credits' in refusal.not_done(noes, 'model_http_402', True)

print('\n'.join(wrong) or f'approval function: all {len(STOP) + len(PASS) + 33 + len(STOP) + 7 + 14} good')
raise SystemExit(bool(wrong))
