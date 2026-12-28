"""The resident program in each desktop: runs one NOCA task at a time and reports in order. Interface in guest/README.md.

Every state change goes through one lock. The task itself runs in `work()`, which keeps resuming NOCA until it is finished,
paused, stopped or waiting for an answer. Everything needed after a crash is on disk, except the model token: the host sends
that again, and the task goes on.
"""
import os
import sys

VM = __name__ == '__main__' and os.geteuid() == 0
if VM:
    # First-release units start us without -S. Discard site paths before importing application code.
    lib = f'/usr/lib/python{sys.version_info.major}.{sys.version_info.minor}'
    sys.path[:] = ['/opt/noca-kit/guest', lib, lib + '/lib-dynload']

import asyncio
import contextlib
import ctypes
import gc
import hashlib
import itertools
import json
from pathlib import Path
import re
import secrets
import signal
import time

if not VM:
    sys.path.insert(0, str(Path(__file__).resolve().parent))


def give_back():
    """What was freed goes back to the system. Otherwise each thread keeps an area of its own, full of holes from the pictures that passed through."""
    with contextlib.suppress(AttributeError, OSError):   # only the C library of Debian knows this
        for what, value in ((-8, 1), (-3, 65536), (-1, 131072)):   # areas, largest piece taken from an area, free space kept at its end
            ctypes.CDLL(None).mallopt(what, value)


give_back()   # before there are threads
gc.disable()   # nothing to collect while everything loads
BOOT = None
if VM:
    import boot_vm
    BOOT = boot_vm.begin()
else:
    sys.path[:0] = [str(Path(os.environ.get('NOCA_KIT', '/opt')) / 'extra')]
import text_zh as zh
import dm_machine
sys.modules.update(mcp=None, fastmcp=None)   # as if not installed: pydantic_ai loads both, 30 MB, and no task here uses an MCP server
import dialogs
import hands
import leave
import opening
import page
import bill
import pictures
import reading
import refusal
import services
from guard import Guard, question
from noca_desk import HALT, Compaction, DeskClients, DeskOrchestrator

import uvicorn
from starlette.applications import Starlette
from starlette.responses import JSONResponse, Response, StreamingResponse
from starlette.routing import Route

from noca_agent.config import Settings
from noca_agent.orchestrator import control_task
from noca_agent.store import Store, StoreError

gc.enable()
VERSION, NOCA, PROTOCOL = '0.1.0', '0.0.2', 1
STATE = Path(os.environ.get('DM_STATE', Path.home() / '.local/share/deskmuster'))
WORK = dm_machine.WORK if BOOT or dm_machine.IMPORTED else Path.home() / 'work'
SOCKET = '/media/daemon.sock'   # old desktop only; in a virtual machine systemd passes the port in
MODEL = BOOT['model'] if BOOT else 'unix:/media/model.sock'
ENGLISH_DESKTOP = os.environ.get('DM_DESKTOP_LANGUAGE') == 'en'
OLD = Path.home() / ('Previous work' if ENGLISH_DESKTOP else zh.OLD_WORK)
BRIDGE = 8090
RULES = (Path(__file__).parent / 'rules.txt').read_text(encoding='utf-8').strip()
FINAL = {'done', 'failed', 'stopped'}
SETTLE = .7          # seconds a pause waits for NOCA to write everything down, when nothing is at the keyboard or the mouse
STOP_GRACE = 4       # seconds a stop waits for the current action before it is cut off
MAX_PLANS = 4        # new plans in a row without a single action: NOCA can go on like that until the money is gone
MAX_ROUNDS = 5       # plans since a person last said something, recoveries not counted. Finished tasks needed one or two
PLAN_TOKENS = 2500   # only for a plan that is thought out, which can take 8000: past this it is asked for once more without thinking, see pictures.py
COMPACT = 120_000    # tokens of history before NOCA sums up the older part. Below 150 000 an answer takes 3 s, above it 8 s
SHOWN = 4            # seconds a finished document stays on the screen when there is another one to show
MAX_REFUSED = 6      # forbidden calls in one task: a model that keeps trying does not get anywhere
MAX_LOOPS = 25       # resumes without anything new, a last line against going round in circles
MAX_FILE, MAX_LIST = 200_000_000, 500
LAST_SHOTS = 10      # screenshots kept of the task before, see clear()
ELSEWHERE = (*zh.USER_FOLDERS, 'Downloads', 'Desktop', 'Documents', 'Pictures', 'Music', 'Videos')   # with ?more=1
THERE = STATE / 'there.json'     # what lay here before the task
MAX_WIDE, MAX_SUM, SUMS = 2000, 100_000_000, 10   # files in each folder, bytes of one, seconds for all checksums


class Bad(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code = status, code


def clear(noca, last):
    """Before a new task: the screenshots and the history of the ones before, which nobody goes on with. A task that is done round after round is a new
    task each time and would fill the disk. Of the last one the latest screenshots stay, the host still shows them."""
    def drop(paths):
        for path in paths:
            with contextlib.suppress(OSError):
                path.unlink()
    for folder in noca.glob('workspace/*/artifacts'):
        shots = sorted(folder.glob('obs-*'), key=lambda p: (p.stat().st_mtime_ns, p.name))
        drop(shots[:-LAST_SHOTS] if folder.parent.name == last else shots)
        drop([*folder.glob('context-*.json'), *folder.glob('vision-*.json')])
    drop(noca.glob('history/*.json'))


def pack():
    """Which guest code runs here: the line the update pack leaves when it replaced the files at boot. Empty: the files of the image."""
    try:
        return (Path(__file__).parent / 'pack.txt').read_text(encoding='utf-8').strip()
    except OSError:
        return ''


def settle(file):
    """On the disk before anyone is told. Without this a power failure took the last seconds back: 5 to 14 events and the whole
    task, six times out of six, and new events got numbers the host had already seen."""
    file.flush()
    os.fdatasync(file.fileno())


def whole_lines(file):
    """The lines of an append-only file; a last one cut off by a crash is removed."""
    file.seek(0)
    data = file.read()
    whole = data[:data.rfind(b'\n') + 1]
    if whole != data:
        file.truncate(len(whole))
    return whole.splitlines()


class Journal:
    """Events in order. The number survives restarts, so the host can always ask for "everything after n"."""
    def __init__(self, file):
        self.file, self.rows, self.fresh = file, [json.loads(line) for line in whole_lines(file)], asyncio.Condition()

    def add(self, kind, **data):
        row = dict(seq=len(self.rows) + 1, at=round(time.time(), 3), type=kind, **data)
        self.rows.append(row)
        self.file.write(json.dumps(row, ensure_ascii=False).encode() + b'\n')
        settle(self.file)
        asyncio.get_running_loop().create_task(self.wake())
        return row

    async def wake(self):
        async with self.fresh:
            self.fresh.notify_all()

    async def follow(self, after):
        while True:
            for row in self.rows[after:]:
                yield json.dumps(row, ensure_ascii=False) + '\n'
                after = row['seq']
            async with self.fresh:
                try:
                    await asyncio.wait_for(self.fresh.wait_for(lambda: len(self.rows) > after), 15)
                except TimeoutError:
                    yield '\n'   # keeps the connection alive


def entered(tool, args):
    """Something may have been filled in: the same button now stands for something else."""
    names = [a.get('action') if isinstance(a, dict) else a.action for a in args.get('actions') or []]
    return tool == 'browser' and args.get('command') in ('input', 'select_dropdown', 'paste', 'click') or tool == 'computer_action' and any(n != 'scroll' for n in names)


def rules(english):
    step = ('a short English name of at most 40 characters and a colon, then the details, for example “Enter three quotes: ...”'
            if english else 'a short Chinese name of at most 12 characters and a full-width colon, then the details')
    downloads = WORK.parent / ('Downloads' if ENGLISH_DESKTOP else zh.DOWNLOADS)
    return (RULES.replace('{downloads}', str(downloads)).replace('{work}', str(WORK))
            .replace('{desktop}', 'an English' if ENGLISH_DESKTOP else 'a Chinese')
            .replace('{cancel}', 'Cancel' if ENGLISH_DESKTOP else zh.CANCEL)
            .replace('{language}', 'English' if english else 'Chinese').replace('{step_format}', step))


def summary(guard, tool, args, english=False):
    """One short line for the person watching. No typed text and no commands: those can hold private content."""
    command = args.get('command')
    if tool == 'browser':
        if command in ('click', 'input', 'select_dropdown', 'paste', 'copy_text', 'dropdown_options'):
            verb = zh.BROWSER_ACTIONS.get(command)
            if english:
                action = dict(click='Click', input='Fill in', select_dropdown='Select', paste='Paste into', copy_text='Read', dropdown_options='Check options for')[command]
                return f'{action} “{guard.element(args.get("index"), True)}”'
            return f'{verb}“{guard.element(args.get("index"))}”'
        if command in ('navigate', 'new_tab'):
            return ('Open page ' if english else zh.OPEN_PAGE) + (args.get('url') or '').split('?')[0][:120]
        if english:
            return dict(state='Check page', content='Read page', scroll='Scroll', back='Go back', refresh='Reload page').get(command, 'Use browser')
        return zh.BROWSER_STATUS.get(command, zh.USE_BROWSER)
    if tool == 'computer':
        return 'Check screen' if english else zh.CHECK_SCREEN
    if tool == 'open_window':
        try:
            return ('Open ' if english else zh.OPEN) + opening.meant(args.get('what') or '')[2][:120]
        except (opening.No, OSError):
            return 'Open window' if english else zh.OPEN_WINDOW
    if tool == 'saved_file':
        return ('Check file ' if english else zh.CHECK_FILE) + Path(args.get('path') or '').name
    if tool == 'accessibility':
        return 'Read window contents' if english else zh.READ_WINDOW
    if tool == 'computer_action':
        names = zh.DESKTOP_ACTIONS
        if english:
            names = dict(click='Click', type_text='Type', key_press='Press key', hotkey='Use keyboard shortcut', scroll='Scroll', drag='Drag', move_pointer='Move mouse',
                         clipboard_write_and_paste='Paste', set_text='Fill in', press='Press', invoke='Press')
        done = [names.get(a.get('action') if isinstance(a, dict) else a.action, 'Use desktop' if english else zh.ACTION) for a in args.get('actions') or []]
        return (', ' if english else '、').join(dict.fromkeys(done)) or ('Use desktop' if english else zh.USE_DESKTOP)
    if english:
        if tool == 'terminal':
            return dict(run='Run command', run_async='Run command', read_file='Read file', write_file='Write file').get(command, 'Check command output')
        return dict(wait='Wait', zoom_screenshot='Zoom in', inspect_image='Check screenshot', local_file='Organize drafts', task_command='Calculate', local_command='Calculate').get(tool, tool)
    if tool == 'terminal':
        return zh.TERMINAL_STATUS.get(command, zh.CHECK_OUTPUT)
    return zh.TOOLS.get(tool, tool)


class Desk:
    shown = None              # the window of the document shown last, read only
    at_pause = adding = None  # the windows when the person took over, and those of the person being written down

    taken, latest, thinning = 0, None, None   # screenshots since this program started, the last one, clearing old ones

    def __init__(self):
        STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
        WORK.mkdir(exist_ok=True)
        self.journal = Journal(BOOT['events'] if BOOT else open(STATE / 'events.jsonl', 'a+b'))
        self.file = BOOT['task'] if BOOT else open(STATE / 'task.jsonl', 'a+b')
        lines = whole_lines(self.file)
        self.task = json.loads(lines[-1]) if lines else None
        self.lock, self.reading, self.looking = asyncio.Lock(), asyncio.Lock(), asyncio.Lock()
        self.worker = self.token = self.guard = None
        self.replaced = set()   # earlier tokens of this task
        self.shots = {}
        self.want = None      # what `work` should do at the next safe point: pause or stop
        self.live = None      # the running NOCA object, for progress
        self.clients = None   # its connection to the screen: says whether a tool is at the keyboard or the mouse
        self.folder = None    # the folder shown last, and its window
        self.ours = set()     # windows that tasks opened
        self.gate = hands.Gate()
        self.back = False     # the computer was given back while a command from before was still running
        self.plans, self.rounds, self.over = 0, 0, None   # over: why the task is being ended by ourselves
        if self.task and self.task['state'] in ('working', 'pausing', 'stopping', 'paused', 'asking'):
            if self.task['state'] in ('paused', 'asking'):   # a person is on; the same state comes back with the token
                self.task['was'] = dict(state=self.task['state'], question=self.task['question'])
            self.show('waiting_model', reason='daemon_restarted')   # it goes on when the host sends a token again

    # ---- state ----------------------------------------------------------------------------------
    def keep(self):
        if self.file.tell() > 20_000_000:
            self.file.truncate(0)
        self.file.write(json.dumps(self.task, ensure_ascii=False).encode() + b'\n')   # the last line counts
        settle(self.file)

    def show(self, state, **facts):
        self.task['state'] = state
        dialogs.doing(state)     # first: a box that opens under the hands of the person is theirs
        # Taken over, the person has the computer and the box in front of them, whatever becomes of the task meanwhile.
        self.task['held'] = state in ('pausing', 'paused') or bool(self.task.get('held')) and state in FINAL | {'stopping'}
        if state in FINAL and not self.task['held']:
            dialogs.drop()
        self.person()
        self.task['question'] = facts.pop('question', None)
        if state == 'asking':
            self.rests_on([self.latest])
        self.keep()
        self.journal.add('state', task=self.task['id'], state=state, **facts, **(dict(question=self.task['question']) if self.task['question'] else {}))

    @staticmethod
    def box_refused(asked):
        """A no to a question of the model: Cancel in the boxes the task has brought up, unless Cancel is what the user does not want."""
        dialogs.keep() if refusal.of_cancel(asked) else dialogs.drop()

    def rests_on(self, shots):
        """Screenshots that stay when the old ones are cleared."""
        kept = self.task.setdefault('kept', [])
        kept += [s for s in dict.fromkeys(shots) if s and s not in kept]

    def view(self):
        if not self.task:
            return dict(state='idle')
        return {k: self.task.get(k) for k in ('id', 'state', 'question', 'result', 'plan', 'used', 'started', 'ended')} | dict(last_event=len(self.journal.rows))

    def current(self, ident, *states):
        if not self.task or self.task['id'] != ident:
            raise Bad(404, 'unknown_task', 'Unknown task')
        if states and self.task['state'] not in states:
            raise Bad(409, 'wrong_state', 'Current task state: ' + self.task['state'])

    # ---- NOCA -----------------------------------------------------------------------------------
    def settings(self):
        cert, _, token = services.credentials()
        spec = self.task['model']
        # Thinking first took nine tenths of all output, and the plan alone half a minute. `think` brings it back, for comparing.
        effort = lambda key: {} if spec.get(key) == 'think' else dict(reasoning_effort=spec[key]) if spec.get(key) else pictures.quiet(spec['name'])
        model = dict(model=spec['name'], base_url=self.model_url(), api_key=self.token or 'none', max_output_tokens=spec.get('max_output_tokens', 8192),
                     **{k: spec[k] for k in ('coordinate_scale', 'temperature') if spec.get(k) is not None})
        return Settings.model_validate(dict(
            # Asked about one screenshot, the model thought for 30 to 40 seconds, twice until it was cut off without an answer.
            models=dict(default=dict(model, **effort('reasoning_effort')), planner=dict(model, **effort('plan_effort'), max_output_tokens=spec.get('plan_tokens') or (PLAN_TOKENS if spec.get('plan_effort') == 'think' else model['max_output_tokens'])),
                        vision=dict(model, **pictures.quiet(spec['name']), max_output_tokens=3000)),
            services=dict(base_host='localhost', ca_file=str(cert), auth_token=token.read_text().strip()),
            limits=dict(concurrency=1, context_compaction_tokens=spec.get('compaction_tokens', COMPACT), request_timeout_seconds=spec.get('timeout_s', 180), model_retries=4, model_retry_seconds=120),
            state_dir=str(STATE / 'noca')))

    def model_url(self):
        # pictures.py, which passes it on to the relay. Only answers in thousandths survive stretching the picture.
        return f"http://127.0.0.1:{BRIDGE}/{'fit/' if self.task['model'].get('coordinate_scale') else ''}v1"

    def renewed(self, sent):
        """What NOCA is running with was fixed when it started. A newer token takes effect with the next request. Only for who
        already has an earlier one: other programs in here can reach this port too."""
        return f'Bearer {self.token}' if any(secrets.compare_digest(sent.encode(), f'Bearer {t}'.encode()) for t in self.replaced) else sent

    def query(self):
        text = self.task['text'].strip()
        if self.task['files']:
            text += f'\n\nFiles supplied by the user in {WORK} (ask before deleting or overwriting them): ' + '、'.join(self.task['files'])
        if back := self.task.get('previous'):
            files, said = back.get('files') or [], str(back.get('result') or '').strip()
            text += ('\n\nRevision request. Original task:\n' + back['text'].strip()
                     + (f'\nPrevious conclusion:\n{said}' if said else '')
                     + '\nPrevious files: ' + ('、'.join(files) or 'none')
                     + '\nReason for the revision: ' + back['reason'].strip()
                     + ('\nEdit only what needs changing in the existing files and save under the same names. '
                        'Do not repeat any registration, submission or message already sent.' if files else
                        '\nCheck the original page, list or window first. Earlier actions still count. '
                        'Repeating a registration, submission or message creates a duplicate. '
                        'Complete missing work and correct mistakes. If you cannot verify an outcome, '
                        'report the uncertainty in the conclusion and do not repeat the action.'))
        if self.task.get('look_only'):
            text += ('\n\nInspect only. Leave the relevant page, list or window open and report what you could '
                     'and could not verify. Do not register, submit, send, pay, change or delete anything.')
        return text

    def store(self):
        return Store(STATE / 'noca', create=True)

    def noca_id(self):
        return f"{self.task['id']}.{self.task['attempt']}"

    def watch(self, what, **data):
        """Everything NOCA does passes here, on the event loop."""
        task = self.task['id']
        if what == 'saved':
            if data['plan']:
                self.plans, self.rounds = self.plans + 1, self.rounds + 1
                if (self.plans > MAX_PLANS or self.rounds > MAX_ROUNDS) and not self.over:
                    self.give_up('no_progress')
                # a step taken over from the plan before is one that was completed, NOCA takes no other
                self.task['plan'] = [dict(id=s['id'], text=s['description'], state='completed' if s.get('reuse') else 'waiting') for s in data['plan']['steps']]
            for step in self.task.get('plan') or []:
                if step['id'] in data['started']:
                    step['state'] = 'working'
                for result in data['results']:
                    if result.step_id == step['id']:
                        step['state'] = result.status
                    self.rests_on(result.output.evidence if result.output else ())
            if any(r.status == 'completed' for r in data['results']):
                self.rests_on([self.latest])     # what the screen showed then: it may be handed in as a picture much later
            if data['plan'] or data['started'] or data['results']:
                self.keep()
                self.journal.add('plan', task=task, steps=self.task['plan'])
        elif what == 'recovery':
            self.rounds -= 1
            self.journal.add('trouble', task=task, code=data['reason'], count=data['count'])
        elif what == 'audit':
            event = data['event']
            kind = event['event']
            if kind == 'tool_started' and event['tool'] not in ('terminate', 'ask_user'):
                self.task['used']['actions'] += 1
                self.plans = 0
                self.task['hands'] = self.task.get('hands') or event['tool'] == 'computer_action'
                if self.task.get('noes') and entered(event['tool'], event.get('arguments') or {}):
                    self.task['noes'][-1]['entered'] = True
                self.task['browsed'] = self.task.get('browsed') or event['tool'] == 'browser'
                self.keep()
                self.journal.add('action', task=task, n=self.task['used']['actions'], step=data['step'], tool=event['tool'],
                                 text=summary(self.guard, event['tool'], event.get('arguments') or {}, self.task.get('language') == 'en'))
            elif kind == 'tool_finished' and event['tool'] in ('task_command', 'local_command'):
                if what := self.guard.carried_out():
                    self.journal.add('submitted', task=task, n=self.task['used']['actions'], what=what)
            elif kind == 'tool_finished' and event.get('artifacts'):
                path = Path(event['artifacts'][-1])
                self.journal.add('shot', task=task, n=self.task['used']['actions'], name=path.name)
                self.latest, self.taken = path.name.rsplit('-', 1)[0], self.taken + 1
                if self.taken % 10 == 0 and (not self.thinning or self.thinning.done()):
                    self.thinning = asyncio.create_task(self.quietly(pictures.thin, path.parent, list(self.task.get('kept') or ())))
            elif kind == 'model_response':
                usage, used = event.get('usage'), self.task['used']
                print('model:', event.get('phase') or data['step'] or 'plan', getattr(usage, 'input_tokens', None), getattr(usage, 'output_tokens', None), file=sys.stderr, flush=True)
                used['calls'] += 1
                for name, field in dict(tokens_in='input_tokens', tokens_cached='cache_read_tokens', tokens_out='output_tokens').items():
                    used[name] += getattr(usage, field, 0) or 0
                self.keep()
            elif kind.startswith('context_') and kind != 'context_size':
                print('history:', {k: v for k, v in event.items() if k not in ('history_artifact',)}, file=sys.stderr, flush=True)
            elif kind in ('tool_error', 'model_error', 'model_retry', 'tool_validation_error'):
                self.journal.add('trouble', task=task, code=kind, detail=str(event.get('error') or ''), tool=event.get('tool'), status=event.get('status'))

    def give_up(self, why):
        self.over = why
        try:
            self.store().queue_control(self.noca_id(), 'stop-' + secrets.token_hex(8), 'stop')
        except StoreError:
            pass   # it is being paused or stopped anyway

    def refused(self, tool, what):
        """A call that is never allowed was not carried out."""
        self.task['refused'] = self.task.get('refused', 0) + 1
        self.keep()
        self.journal.add('refused', task=self.task['id'], n=self.task['refused'], tool=tool, text='Blocked action', what=what)
        if self.task['refused'] >= MAX_REFUSED and not self.over:
            self.give_up('refused')

    def put_back(self, names):
        self.journal.add('trouble', task=self.task['id'], code='user_file_put_back', detail='、'.join(names))

    async def work(self):
        """Runs the task until it rests. NOCA returns to us after every recovery, so this goes round until there is a result."""
        task, loops, marks, waited = self.task, 0, None, 0
        try:
            while True:
                store, name = self.store(), self.noca_id()
                known = {t['task_id'] for t in store.list_tasks()}
                settings, Compaction.said = self.settings(), task.setdefault('said', [])
                async with DeskClients(settings, self.guard, lambda what: self.journal.add('submitted', task=task['id'], n=task['used']['actions'], what=what), self.refused, self.put_back) as clients:
                    clients.want, clients.running, clients.unseen, self.clients = lambda: self.want, task.setdefault('running', {}), task.setdefault('unseen', []), clients
                    clients.noes, clients.bills, clients.since, clients.forward = task.setdefault('noes', []), task.setdefault('bills', []), task.get('started') or 0, self.forward
                    clients.did = lambda more: self.journal.add('did', task=task['id'], more=more)
                    english = task.get('language') == 'en'
                    self.live = DeskOrchestrator(settings, store, clients, guard=self.guard, watch=self.watch, given=task['given'], notes=task['notes'], noes=task.setdefault('noes', []), steady=task.get('steady') is True, english=english, execution_context=rules(english))
                    try:
                        if name in known and any(r['kind'] == 'input' and r['status'] == 'answered' and r['response'] != task['given'].get(r['id']) for r in store.read_task(name)['requests']):
                            return self.fail('forged_answer', 'I stopped because a program tried to answer for you.' if english else zh.FORGED_ANSWER)
                        if name in known:
                            await self.live.resume(name)
                        else:
                            await clients.where(WORK)
                            await self.live.run(name, self.query(), 'sequential')
                    except StoreError as error:
                        if error.code == 'recovery_required' and not store.read_task(name)['checkpoint']:
                            task['attempt'] += 1   # it died before its first record, so nothing was done yet
                            self.keep()
                            continue
                        if error.code not in ('unanswered_input', 'terminal_task', 'operation_settlement_failed', 'target_revalidation_failed',
                                              'stale_revision', 'storage_busy', 'runner_active'):
                            raise
                        waited += 1
                        self.journal.add('trouble', task=task['id'], code=error.code)
                        if error.retryable and waited < 10:
                            await asyncio.sleep(min(2 * waited, 10))
                state = store.read_task(name)
                status = state['status']
                if status in ('succeeded', 'failed') and (task.get('running') or any(x['operation_ids'] for x in state['steps'])):
                    await asyncio.to_thread(self.guardian.restart, 'terminal')   # a step that failed left a command running: nothing of ours goes on after the task
                    with contextlib.suppress(TimeoutError):   # the result stands without it, and the guardian goes on starting it
                        await asyncio.to_thread(services.wait, 30)
                if status in ('succeeded', 'failed', 'stopped') and (back := await asyncio.to_thread(self.guard.put_back)):
                    self.put_back(back)
                if status in ('succeeded', 'failed', 'stopped'):
                    if status == 'succeeded':
                        try:   # taken over meanwhile, it stops waiting for windows and the task is done: nothing may say paused in between
                            await self.present()
                        except Exception as error:
                            print(f'present: {type(error).__name__}: {error}', file=sys.stderr, flush=True)
                    return self.finish(state)
                if self.want == 'stop':
                    await control_task(store, name, 'stop', settings=settings)
                    return self.finish(store.read_task(name))
                if self.want == 'pause':   # a pause nobody wants any more counts as nothing new, and the round below goes on
                    self.want = None
                    if self.back:   # what was running has come to its end, and the computer is ours again
                        self.back = False
                        HALT.clear()
                        self.gate.open()
                        if task['notes'] or not any(r['kind'] == 'input' and r['status'] == 'pending' for r in state['requests']):
                            continue
                        await self.pose(state)
                        return
                    self.guard.permits.clear()   # a yes that was not used yet
                    return self.keep() if task['state'] == 'paused' else self.show('paused')
                if any(r['kind'] == 'input' and r['status'] == 'pending' for r in state['requests']):
                    if await self.pose(state):
                        return
                    continue   # a pause or a stop came in between: NOCA has it on record and rests at once
                # NOCA rests after a recovery and expects to be resumed. Count rounds in which nothing new happened.
                now = task['used']['actions']
                loops, marks = (loops + 1 if marks == now else 0), now
                if loops > MAX_LOOPS or waited >= 10:
                    return self.fail('stuck')
        except asyncio.CancelledError:
            raise
        except Exception as error:
            print(f'work: {type(error).__name__}: {error}', file=sys.stderr, flush=True)
            import traceback
            traceback.print_exc()
            self.fail('internal_' + (getattr(error, 'code', None) or type(error).__name__))

    async def pose(self, state):
        """Puts the open question to the user. False: a pause or a stop came first, and nothing was asked."""
        task, row = self.task, next(r for r in state['requests'] if r['kind'] == 'input' and r['status'] == 'pending')
        calls = row['payload'].get('approvals') or []
        settled = (self.task.get('noes') or [None])[-1]
        if not calls:
            if settled and any(refusal.same_matter(row['payload']['question'], n['about']) for n in task['noes']):
                self.box_refused(row['payload']['question'])
                return self.answered(row, dict(answer=refusal.NOT_SHOWN), settled)
            self.show('asking', question=dict(id=row['id'], kind='question', text=row['payload']['question'], by='model'))
            return True
        self.guard.item = None
        found = [f for f in await asyncio.to_thread(lambda: [self.guard.look(c['tool'], c['args']) for c in calls]) if f and f['kind'] != 'forbidden']   # those are refused later, not asked
        if self.want or self.task is not task or task['state'] in FINAL:   # a stop does not wait for this
            return False
        if not found:
            # The button changed while NOCA was stopping. Nothing dangerous is left to allow; the service checks the rest.
            self.give(row['id'], dict(decision='approve'))
            if task['state'] != 'working':   # given back just now. Left at paused, the next takeover would find nothing to stop
                self.show('working')
            self.worker = asyncio.create_task(self.work())
            return True
        # The same button, and nothing was filled in since. What could not be made out has no name: the next one may be anything.
        # An alert has no Cancel and stays on the screen. Ask again on each attempt to close it.
        repeatable = all(f['kind'] != 'unknown' and (f.get('was') or f).get('box') != 'alert' for f in found)
        if settled and not settled.get('entered') and repeatable and {f['key'] for f in found} <= set(settled['keys']):
            await asyncio.to_thread(self.guard.refuse_box, [f['key'] for f in found])
            return self.answered(row, dict(decision='deny'), settled)
        if settled and not settled.get('entered') and len(found) == len(calls) == 1 and bill.settled(settled, found[0], (self.guard.item or [None])[0]):
            return self.answered(row, dict(decision='deny'), settled)
        first = found[0]
        self.task['danger'] = [f['key'] for f in found]
        english = self.task.get('language') == 'en'
        command = dict(command=first['label']) if english and 'target' in first else {}
        self.show('asking', question=dict(id=row['id'], kind='approval', text=question(first, english), by='guard', danger=first['kind'], **command,
                                          label=first.get('label'), url=first.get('url'), amounts=first.get('amounts') or []))
        return True

    def answered(self, row, response, settled):
        """The user has said no to this already and is not asked twice. If it goes on asking there is nothing left to do."""
        settled['again'] = settled.get('again', 0) + 1
        settled.setdefault('repeats', []).append(row['id'])     # not among `ids`: the step that asks again is not the refused one
        self.journal.add('trouble', task=self.task['id'], code='asked_again', count=settled['again'])
        self.give(row['id'], response)
        if settled['again'] > refusal.MOST and not self.over:
            self.give_up('no')
        if self.task['state'] != 'working':
            self.show('working')
        self.worker = asyncio.create_task(self.work())
        return True

    def give(self, ident, response):
        """An answer, kept in our own records first. NOCA's records can be changed by any program of the desktop user, so an
        answer in there that is not in ours counts as forged."""
        self.task['given'][ident] = response
        self.keep()
        try:
            self.store().respond(self.noca_id(), ident, response)
        except StoreError as error:
            if error.code != 'response_conflict':
                raise   # otherwise work() finds the other answer and ends the task

    async def present(self):
        """What is in front when the work is done, see leave.py. What a script wrote was never on the screen: it is opened there. Asking the model to do
        this cost 27 calls instead of 11 and 100 seconds."""
        self.clients.hands = 'showing'   # until the task is done
        if self.adding:
            await asyncio.wait([self.adding], timeout=6)
        before, made = leave.numbers(self.task.get('windows') or ()), await asyncio.to_thread(self.made)
        browsed, by_hand = self.task.get('browsed'), self.task.get('hands')
        for again in (True, False):
            active, rows = await asyncio.to_thread(leave.look)
            what, window = leave.chosen(active, rows, before, [Path(f).name for f in made], by_hand, browsed)
            if self.want:
                return
            if what != 'stale' or not again:
                break
            if window not in self.ours:   # the person has it open. Whether it is saved is not ours to decide
                made, what = [f for f in made if not str(f).lower().endswith(leave.DOCUMENTS)], 'folder'
                break
            await self.quietly(leave.close, window)
            await asyncio.sleep(.5)
        documents = [f for f in made if str(f).lower().endswith(leave.DOCUMENTS)][:3]
        done = what in ('window', 'page')
        if done and window != active:
            await self.quietly(leave.raise_, window)
        elif what == 'open' and documents:
            for file in reversed(documents):   # the newest one last: it stays
                if self.want:
                    return
                self.doing(('Open result: ' if self.task.get('language') == 'en' else zh.OPEN_RESULT) + file.name)
                self.shown = await self.quietly(reading.present, file, SHOWN, lambda: not self.want, file == documents[0]) or self.shown
            done = True
        elif not done and not self.task.get('look_only'):
            done = await self.present_folder()
        rows = (await asyncio.to_thread(leave.look))[1]
        self.ours = {r[0] for r in rows} & self.ours | {r[0] for r in rows} - before
        if done and not self.want:
            await self.quietly(leave.away, leave.terminals(rows, before))
        if not self.want and self.task.get('tabs') is not None:
            await self.quietly(leave.tidy_tabs, self.task['tabs'])

    async def forward(self, title):
        """The user is about to be asked whether to pay: the page is to be in front, not a terminal. A window of theirs stays where it is."""
        if self.adding:
            await asyncio.wait([self.adding], timeout=6)
        if self.task['state'] == 'working' and not self.want:
            self.clients.hands = 'showing'   # a takeover waits until the window is up, the gate in hands.py does not hold a window back
            try:
                await self.quietly(bill.forward, title, leave.numbers(self.task.get('windows') or ()) - self.ours)
            finally:
                self.clients.hands = False

    async def quietly(self, act, *args):
        """Something for the eye at the end. If it goes wrong the work itself is still done."""
        try:
            return await asyncio.to_thread(act, *args)
        except Exception as error:
            print(f'present: {type(error).__name__}: {error}', file=sys.stderr, flush=True)

    def doing(self, text):
        self.task['used']['actions'] += 1
        self.journal.add('action', task=self.task['id'], n=self.task['used']['actions'], step=None, tool='present', text=text)

    def made(self):
        """Files this task made or changed, the newest first."""
        place = self.touched()
        rows = {str(root / f['name']): f['changed'] for root in {WORK, Path(place or WORK)} for f in self.files(root) if f['changed'] >= self.task['started']}
        return [Path(f) for f in sorted(rows, key=rows.get, reverse=True)]

    def touched(self):
        """The folder in which this task made, changed, moved or removed files, among those where people keep things. None: nowhere."""
        found, since = [], self.task['started']
        for root in (WORK, *(Path.home() / name for name in ELSEWHERE)):
            files, places, seen = 0, [], 0
            if root.is_dir() and not root.is_symlink():
                for folder, inside, names in os.walk(root):
                    inside[:] = sorted(d for d in inside if not d.startswith('.'))
                    seen += len(names)
                    with contextlib.suppress(OSError):
                        # A file keeps its date when it is moved or copied, but not the date of its entry.
                        new = sum(os.lstat(os.path.join(folder, n)).st_ctime >= since for n in names if not n.startswith(('.', '~')))
                        files += new
                        if new or os.stat(folder).st_mtime >= since:
                            places.append(folder)
                    if seen > 20000:
                        break
            if places:
                found.append((files, len(places), os.path.commonpath(places)))
        return max(found, key=lambda f: f[:2])[2] if found else None

    async def present_folder(self):
        """Work done with commands is seen nowhere. The model opened windows for it and then looked for them from the terminal, up to three minutes."""
        place = await asyncio.to_thread(self.touched)
        if not place or self.want:
            return False
        self.doing(('Open folder: ' if self.task.get('language') == 'en' else zh.OPEN_FOLDER) + Path(place).name)
        self.folder = await self.quietly(reading.open_folder, place, lambda: not self.want, self.folder)
        return True

    def person(self):
        """While the computer is in the hands of the person, the windows that come are theirs."""
        if self.task['state'] == 'paused':
            self.at_pause = asyncio.create_task(asyncio.to_thread(self.open_now))
        elif self.at_pause:
            before, self.at_pause, task = self.at_pause, None, self.task

            async def add():
                (windows, tabs), (had, had_tabs) = await asyncio.to_thread(self.open_now), await before
                task['windows'] = [*(task.get('windows') or ()), *sorted(set(windows) - set(had))]
                # Not known which empty tabs are whose: then none is closed at the end.
                task['tabs'] = None if None in (task.get('tabs'), tabs, had_tabs) else [*task['tabs'], *(set(tabs) - set(had_tabs))]
            self.adding = asyncio.create_task(add())

    @staticmethod
    def open_now():
        return [*reading.windows()], leave.empty()

    def finish(self, state):
        final = state['final'] or {}
        good = {'succeeded': 'done', 'failed': 'failed', 'stopped': 'stopped'}[state['status']]
        self.task['ended'] = time.time()
        if self.over and good == 'stopped' and self.want != 'stop':
            good, final = 'failed', dict(conclusion=self.over)
        why = final.get('conclusion') or ''
        code = None if good != 'failed' else why if re.fullmatch(r'[a-z0-9_.:]+', why) else 'gave_up'   # a sentence here is the model's own
        files = self.files()
        noes = self.task.get('noes')
        plan = self.task.get('plan') or []
        if noes and self.over and plan:     # ended by ourselves: NOCA did not look at it
            refusal.note_plan(noes, [(s['id'], s['text']) for s in plan], {s['id']: None if s['state'] in ('waiting', 'working') else s['state'] for s in plan})
        elif noes and self.live:      # what was looked at then may have been done since. Started anew and stopped at once, there is nothing to look with
            self.live.look_what_is_left()
        if code in refusal.SETTLES and noes and refusal.over(noes):   # it went on asking, and there is nothing to do but what the user does not want
            good, code, why = 'done', None, refusal.closing(noes, self.task.get('language') == 'en')
        elif good == 'failed' and (why == code or 'model_http_402' in why):
            why = self.plainly(why, files)
        self.task['result'] = dict(text=why, files=files, code=code,
                                   requests=state['used_requests'])
        self.want = None
        left = self.live and (noes or [{}])[0].get('left') or {}
        if bare := [s for s in plan if s['state'] in ('completed', 'failed') and left.get(s['id'], ('', 'completed'))[1] is None]:   # it said so and had done nothing: no tick
            for step in bare:
                step['state'] = 'waiting'
            self.journal.add('plan', task=self.task['id'], steps=plan)
        self.show(good, result=self.task['result'], used=self.task['used'])

    def plainly(self, code, files):
        english = self.task.get('language') == 'en'
        reason = refusal.not_done(self.task['noes'], code, english) if self.task.get('noes') else refusal.plainly(code, english)
        return reason + (' Any files I created are still there.' if english else zh.FILES_REMAIN) * bool(files)

    def fail(self, code, text=None):
        self.task['ended'], self.want = time.time(), None
        files = self.files()
        self.task['result'] = dict(text=text or self.plainly(code, files), files=files, code=code)
        self.show('failed', result=self.task['result'], used=self.task['used'])

    # ---- requests from the host -----------------------------------------------------------------
    def begin(self):
        self.want, self.back, self.plans, self.rounds, self.over = None, False, 0, 0, None
        HALT.clear()
        self.gate.open()
        self.worker = asyncio.create_task(self.work())

    async def start(self, body):
        if self.task and self.task['state'] not in FINAL:
            raise Bad(409, 'busy', 'Computer is busy')
        ident, model = body.get('id'), body.get('model') or {}
        if not isinstance(ident, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,63}', ident) or not str(body.get('text') or '').strip():
            raise Bad(422, 'invalid', 'Missing task ID or text')
        if any(t['task_id'].rsplit('.', 1)[0] == ident for t in self.store().list_tasks()):
            raise Bad(409, 'task_exists', 'Task ID already in use')
        if not model.get('name') or not model.get('token'):
            raise Bad(422, 'invalid', 'Missing model or token')
        files = body.get('files') or []
        for name in files:
            self.path(name)
        if self.task:
            if self.thinning:
                await self.thinning
            with contextlib.suppress(OSError):   # a full disk is no reason not to begin
                await asyncio.to_thread(clear, STATE / 'noca', self.noca_id())
        if self.shown:
            await asyncio.to_thread(reading.put_away, self.shown)
            self.shown = None
        windows, tabs = await asyncio.to_thread(self.open_now)   # before there is a task: nothing may wait between the two, or a stop is overtaken by the beginning
        self.token, self.replaced = model['token'], set()
        self.task = dict(id=ident, language=body.get('language', 'zh'), windows=windows, tabs=tabs, text=body['text'], files=files, previous=body.get('previous'), look_only=body.get('look_only') is True, steady=body.get('steady') is True, attempt=1, given={}, state='working', question=None, plan=[],
                         model={k: v for k, v in model.items() if k != 'token'}, notes=[], started=time.time(), ended=None, result=None,
                         used=dict(actions=0, calls=0, tokens_in=0, tokens_cached=0, tokens_out=0))
        THERE.write_text(json.dumps(dict(task=ident, text=body['text'], files=self.older(files, body.get('previous') or {})), ensure_ascii=False))
        self.watchful()
        self.show('working')
        self.begin()

    def watchful(self):
        try:   # kept apart from the task: the list can be long
            known = json.loads(THERE.read_text())
            older = known['files'] if known['task'] == self.task['id'] else {}
        except (OSError, ValueError, KeyError):
            older = {}
        self.guard = Guard(self.task['files'], older)
        self.guard.english = self.task.get('language') == 'en'
        self.guard.look_only = self.task.get('look_only', False)

    def ready(self):
        """After a restart the token and the approval check are gone from memory."""
        if not self.token:
            raise Bad(409, 'no_model', 'Send the model token first')
        if not self.guard:
            self.watchful()

    async def model(self, body):
        if self.token:
            self.replaced.add(self.token)
        self.token = body['token']
        if self.task and self.task['state'] == 'waiting_model':
            self.ready()
            if was := self.task.pop('was', None):
                return self.show(was['state'], question=was['question'])
            self.show('working', reason='resumed_after_restart')
            self.begin()

    def halt(self, kind):
        """Tells NOCA, and whoever waits for a model. False: NOCA has no record of the task yet, or is just taking it up again; a moment later it
        has. Never HALT without the record: a thought that breaks off for no known reason counts as a failure."""
        try:
            said = self.store().queue_control(self.noca_id(), kind + '-' + secrets.token_hex(8), kind)
            if kind == 'pause' and said['status'] == 'applied':
                return False   # its record still says paused, but it was given back a moment ago and is about to go on
        except StoreError as error:
            if error.code in ('recovery_required', 'task_not_found'):
                return False
            if error.code not in ('control_pending', 'terminal_task'):
                raise
        HALT.set()
        return True

    async def rest(self, limit=240):
        """Hands off. When this returns, no key and no mouse button is pressed any more. What the model is thinking about is thrown away, the
        action at the keyboard or the mouse is finished, a text after the piece at hand. A tool that is at it for longer is kept from the keys and the mouse, see hands.py:
        it may go on looking. Whatever else is running, a command or a page that loads,
        goes on by itself: work() waits for it and its outcome is told after the computer is given back. Returns False if the task ended or asked instead."""
        if self.task['state'] == 'working':
            self.want, self.back = 'pause', False
            self.show('pausing')
            begun, told = time.monotonic(), False
            while not self.worker.done() and time.monotonic() < begun + limit:
                told = told or self.halt('pause')
                if told and self.clients and self.clients.hands == 'keys':     # the rest of a row of arrow keys is not waited for
                    self.gate.close()
                if told and time.monotonic() > begun + SETTLE and self.off():
                    break
                await asyncio.wait([self.worker], timeout=.05)
            if self.task['state'] == 'pausing':
                if not self.worker.done() and not (told and self.off()):
                    raise Bad(504, 'still_acting', 'Task is still stopping. Try again.')
                self.guard.permits.clear()
                self.show('paused')
        if self.task['state'] == 'asking':     # taken over with the question open: the box it is about is in front of the person now
            self.task['held'] = True
        return self.task['state'] == 'paused'

    def off(self):
        """Nothing is pressed and nothing will be before the computer is given back. What shows the finished work is waited for."""
        return not (self.clients and self.clients.hands == 'showing') and self.gate.close()     # also behind a tool that only looks: the browser one goes on to open tabs and pages

    async def go_on(self, *notes):
        """The one way back to work, with the plan there is. The notes are told to the step at hand, see noca_desk.py number 12."""
        self.ready()
        self.task['notes'] += notes
        if self.task['state'] == 'paused' or notes:
            self.task.setdefault('unseen', [])[:] = ['paused']
        self.keep()
        if self.worker and not self.worker.done():   # a command from before is still running, work() goes on after it
            self.back = True
            return self.show('working')
        store, name = self.store(), self.noca_id()
        if not self.task['notes'] and any(r['kind'] == 'input' and r['status'] == 'pending' for r in store.read_task(name)['requests']):
            self.want = None
            HALT.clear()
            self.gate.open()
            await self.pose(store.read_task(name))
            return
        self.show('working')
        self.begin()

    async def hint(self, body):
        text = str(body.get('text') or '').strip()
        if not text:
            raise Bad(422, 'invalid', 'Hint cannot be empty')
        self.journal.add('hint', task=self.task['id'], text=text)
        note = 'Additional user instruction: ' + text
        self.task.setdefault('noes', []).clear()   # they may have changed their mind
        self.task.setdefault('said', []).append(note)
        if self.task['state'] == 'paused':
            self.task['notes'].append(note)
            return self.keep()
        if self.task['state'] == 'asking' or await self.rest():
            return await self.go_on(note)
        if self.task['state'] == 'asking':
            return await self.go_on(note)
        raise Bad(409, 'wrong_state', 'Task has ended')

    async def resume(self, body):
        self.current(self.task['id'], 'paused')
        notes = []
        if self.guard and (not self.worker or self.worker.done()) and not self.task.get('running'):
            self.guard.accept()   # while a command from before runs nobody knows who deleted: then the files come back, also one the user threw away
        if body.get('touched'):
            notes.append('The user took over the computer and may have edited content, changed pages or closed windows. Check the current state, preserve their changes and finish the remaining work.')
            if body.get('note'):
                self.task.setdefault('noes', []).clear()
                notes.append('User message after taking over: ' + str(body['note']).strip())
                self.task.setdefault('said', []).append('After taking over: ' + str(body['note']).strip())
        await self.go_on(*notes)

    async def answer(self, body):
        asked = self.task['question']
        if not asked or body.get('question') != asked['id']:
            raise Bad(409, 'stale_question', 'Question has expired')
        self.ready()
        said, where = self.task.setdefault('said', []), {}
        if asked['kind'] == 'approval':
            if type(body.get('allow')) is not bool:
                raise Bad(422, 'invalid', 'Expected a boolean approval decision')
            text = str(body.get('text') or '').strip()
            said.append(f"Question: {asked['text']} Answer: {'Yes, just this once' if body['allow'] else 'No'}. {text}")
            if not body['allow']:
                await asyncio.to_thread(self.guard.refuse_box, self.task.get('danger') or [])
            no = not body['allow'] and (not text or refusal.plain_no(text))
            if body['allow']:
                self.guard.permits.update(self.task.pop('danger', []))
            elif text and not no:
                self.task['notes'].append('The user declined the last action and said: ' + text)
        else:
            text = str(body.get('text') or '').strip()
            if not text:
                raise Bad(422, 'invalid', 'Answer cannot be empty')
            said.append(f"Question: {asked['text']} Answer: {text}")
            no = refusal.refuses(text, asked['text'])
            if no:      # the model asked by itself, about a box it had brought up perhaps
                self.box_refused(asked['text'])
            if no and bill.pays(asked['text']):
                where = dict(page=await asyncio.to_thread(bill.front))     # its button may be pressed later all the same, see bill.settled
        if no:
            self.task.setdefault('noes', []).append(dict(where, about=asked['text'], label=asked.get('label'), keys=self.task.pop('danger', []), ids=[asked['id']], fresh=True))
        self.give(asked['id'], dict(decision='approve' if body['allow'] else 'deny') if asked['kind'] == 'approval' else dict(answer=f'{text}\n{refusal.SETTLED}' if no else text))
        self.journal.add('answer', task=self.task['id'], question=asked['id'], allow=body.get('allow'))
        await self.go_on()

    async def stop(self):
        if self.task['state'] in FINAL:
            return
        name = self.noca_id()
        if self.worker and not self.worker.done():
            self.want = 'stop'
            self.show('stopping')
            begun, told = time.monotonic(), False
            while not self.worker.done() and time.monotonic() < begun + STOP_GRACE:
                told = told or self.halt('stop')     # in its first moment NOCA has no record yet, and the task would go on up to STOP_GRACE
                if told and self.clients and self.clients.hands == 'keys':
                    self.gate.close()
                await asyncio.wait([self.worker], timeout=STOP_GRACE if told else .05)
            if self.worker.done():
                return
            self.worker.cancel()     # a model that keeps thinking or a command that keeps running
            await asyncio.wait([self.worker], timeout=20)
            await asyncio.to_thread(self.guardian.restart, 'terminal')   # ends whatever that command started
            await asyncio.to_thread(services.wait, 30)
        elif self.task.get('running'):   # left running over the pause
            await asyncio.to_thread(self.guardian.restart, 'terminal')
        try:
            await control_task(self.store(), name, 'stop', settings=self.settings())
            self.finish(self.store().read_task(name))
        except StoreError as error:
            if error.code not in ('task_not_found', 'recovery_required', 'terminal_task', 'operation_settlement_failed'):
                raise
            self.task['ended'], self.want = time.time(), None
            self.task['result'] = dict(text='', files=self.files(), code=error.code)
            self.show('stopped', result=self.task['result'], used=self.task['used'])

    # ---- files ----------------------------------------------------------------------------------
    @staticmethod
    def path(name):
        parts = name.split('/') if isinstance(name, str) else ['']
        if len(name or '') > 1000 or any(p in ('', '.', '..') or any(ord(c) < 32 for c in p) for p in parts):
            raise Bad(422, 'bad_name', 'Invalid filename')
        return parts

    def open(self, name, flags, root=WORK):
        """Walks down folder by folder without following a single link, so a planted link cannot lead out of the work folder."""
        *folders, last = self.path(name)
        try:
            place = os.open(root, os.O_RDONLY | os.O_DIRECTORY | (root != WORK and os.O_NOFOLLOW))
        except OSError:
            raise Bad(404, 'no_file', 'File not found') from None
        try:
            for folder in folders:
                deeper = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=place)
                os.close(place)
                place = deeper
            return os.open(last, flags | os.O_NOFOLLOW | os.O_NONBLOCK, 0o644, dir_fd=place)
        except FileExistsError:
            raise Bad(409, 'file_exists', 'File already exists') from None
        except OSError:
            raise Bad(404, 'no_file', 'File not found') from None
        finally:
            os.close(place)

    def files(self, place=WORK, limit=MAX_LIST):
        rows = []
        for folder, inside, names in os.walk(place):
            inside[:] = sorted(d for d in inside if not d.startswith('.'))
            for name in sorted(names):
                full = Path(folder, name)
                if name.startswith(('.', '~')) or full.is_symlink() or not full.is_file():
                    continue
                info = full.stat()
                rows.append(dict(name=str(full.relative_to(place)), size=info.st_size, changed=round(info.st_mtime, 3)))
                if len(rows) == limit:
                    return rows
        return rows

    def older(self, given, previous):
        """What lies on this computer before a task and is not given for it: name -> path. When a task is done again its own work of
        last time is not on the list, as far as that is known."""
        own, mine = set(given) | set(previous.get('files') or ()), {str(WORK / n) for n in given}
        rows = {f['name']: str(WORK / f['name']) for f in self.files() if f['name'] not in own}
        if previous:
            with contextlib.suppress(OSError, ValueError, KeyError):
                last = json.loads(THERE.read_text())
                if last['text'] == previous.get('text'):   # nothing else was done here in between
                    rows = {n: p for n, p in rows.items() if p in last['files'].values()}
        for place in [*(Path.home() / n for n in ELSEWHERE), OLD]:
            if place.is_dir() and not place.is_symlink():
                for f in self.files(place, MAX_WIDE):
                    name, path = f"{place.name}/{f['name']}", str(place / f['name'])
                    rows[name if name not in rows and name not in own else path] = path
        return {n: p for n, p in rows.items() if p not in mine}

    def everywhere(self, checked=True):
        """The work folder as always, and the folders where people keep things, each file with a checksum: what was moved can be told from what was lost.
        Without checksums (?sum=0) it only takes as long as looking through the folders."""
        ends = time.monotonic() + SUMS

        def sums(place, rows):
            for row in rows:
                row['sha256'] = None
                if checked and row['size'] <= MAX_SUM and time.monotonic() < ends:
                    with contextlib.suppress(OSError), open(place / row['name'], 'rb') as file:
                        row['sha256'] = hashlib.file_digest(file, 'sha256').hexdigest()
            return rows
        work, others = self.files(limit=MAX_WIDE + 1), {}
        for name in ELSEWHERE:
            place = Path.home() / name
            if place.is_dir() and not place.is_symlink():
                others[name] = self.files(place, MAX_WIDE + 1)
        cut = any(len(rows) > MAX_WIDE for rows in (work, *others.values()))
        return dict(files=sums(WORK, work[:MAX_WIDE]), others={name: sums(Path.home() / name, rows[:MAX_WIDE]) for name, rows in others.items()}, cut=cut)

    def read(self, name):
        """Look in the work folder first, then in the standard user folders."""
        try:
            found = self.open(name, os.O_RDONLY)
        except Bad as error:
            first, _, rest = name.partition('/')
            if error.status != 404 or not rest or first not in ELSEWHERE:
                raise
            found = self.open(rest, os.O_RDONLY, Path.home() / first)
        info = os.fstat(found)
        if info.st_mode & 0o170000 != 0o100000:       # a folder, which fdopen would not take
            os.close(found)
            raise Bad(404, 'no_file', 'File not found')
        with os.fdopen(found, 'rb') as file:
            if info.st_size > MAX_FILE:
                raise Bad(413, 'too_large', 'File too large')
            return file.read(MAX_FILE)

    def tidy(self, names=None):
        """What is in the work folder moves to a dated folder next to it. names: only these, as far as they are there."""
        if names is not None and not (isinstance(names, list) and all(isinstance(n, str) and len(self.path(n)) == 1 for n in names)):
            raise Bad(422, 'invalid', 'Invalid filename')
        if self.task and self.task['state'] not in FINAL:
            raise Bad(409, 'busy', 'Computer is busy')
        there = [p for p in WORK.iterdir() if names is None or p.name in names]
        if there:
            now = time.strftime('%Y-%m-%d %H%M%S')
            OLD.mkdir(parents=True, exist_ok=True)
            for n in itertools.count(1):   # twice in one second
                place = OLD / (now if n == 1 else f'{now} {n}')
                with contextlib.suppress(FileExistsError):
                    place.mkdir()
                    break
            for path in there:
                path.rename(place / path.name)

    def write(self, name, data):
        with os.fdopen(self.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL), 'wb') as file:
            file.write(data)
            settle(file)     # after a power failure the name was there and the content was not


def report(line):
    print(f'guardian: {line}', file=sys.stderr, flush=True)


class Guardian:
    """Keeps the three controllers running. They outlive a crash of this program and are taken over again."""
    def __init__(self):
        self.children, self.bad = {}, {}
        self.starts, self.stops, self.begun = {}, {}, {}
        self.saw_exit = False

    def boot(self):
        """Only this loop starts controllers until the API can open. Keep the usual two seconds between repairs."""
        once = services.RUN / 'boot-done'   # survives a daemon restart, not a VM restart
        # A restored task is only a record. No work can start before the API opens.
        can_retry = BOOT and not once.exists()
        # Linux CLOCK_MONOTONIC starts at boot. Allow a late desktop a full 12 s for the controllers.
        deadline = max(20, time.monotonic() + 12)
        check = 0
        previous = {}
        while True:
            state = services.healthy()
            for name, value in state.items():
                if value != previous.get(name):
                    report(f'{name} {"ready" if value is True else value}')
                if value is True and name not in self.children:
                    can_retry = False  # attached to a controller we did not start
            previous = state
            if all(value is True for value in state.values()):
                if BOOT:
                    once.touch()
                return
            now = time.monotonic()
            if can_retry and self.saw_exit and now >= deadline and self.children.keys() == state.keys():
                once.touch()
                self.retry()
                can_retry = False
                check = 0
                continue
            if now >= check:
                self.ensure(state)
                check = now + 2
            time.sleep(.3)

    def retry(self):
        report('boot retry')
        for name, child in self.children.items():
            if child.poll() is None:
                with contextlib.suppress(ProcessLookupError):
                    os.killpg(child.pid, signal.SIGKILL)
                child.wait(timeout=5)
            self.stopped(name, child.poll())
        services.credentials(renew=True)
        for name in self.children:
            self.start(name)

    def ensure(self, states=None):
        for name, state in (states or services.healthy()).items():
            if state is True:
                self.bad.pop(name, None)
                continue
            child = self.children.get(name)
            ended = child and child.poll() is not None
            if ended:
                self.saw_exit = True
            elif child and states is not None:
                # During boot an unresponsive child might just be loading. After a minute it hangs.
                if time.monotonic() - self.begun[name] >= 60:
                    self.restart(name)
                continue
            self.bad[name] = self.bad.get(name, 0) + 1
            if ended or (not child and state == 'ConnectionRefusedError') or self.bad[name] > 20:
                self.restart(name, ended)

    def stopped(self, name, code):
        self.stops[name] = self.stops.get(name, 0) + 1
        report(f'{name} stop={self.stops[name]} exit={code}')

    def restart(self, name, ended=False):
        services.stop(name)
        child = self.children.get(name)
        if child:
            self.stopped(name, child.poll() if ended else child.wait(timeout=5))
        self.start(name, afresh=bool(ended))

    def start(self, name, afresh=False):
        self.children[name] = services.start(name, afresh=afresh)
        self.starts[name] = self.starts.get(name, 0) + 1
        self.begun[name] = time.monotonic()
        report(f'{name} start={self.starts[name]}')
        self.bad.pop(name, None)

    async def run(self):
        while True:
            try:
                await asyncio.to_thread(self.ensure)
            except Exception as error:
                report(type(error).__name__)
            await asyncio.sleep(2)


def app(desk):
    def route(path, method, act):
        async def handler(request):
            if BOOT and not secrets.compare_digest(request.headers.get('authorization', '').encode(), ('Bearer ' + BOOT['token']).encode()):
                return JSONResponse(dict(error='unauthorized'), 401)
            try:
                value = await act(request)
                return value if isinstance(value, Response) else JSONResponse(value if value is not None else desk.view())
            except Bad as error:
                return JSONResponse(dict(error=error.code, message=str(error)), error.status)
            except (json.JSONDecodeError, KeyError):
                return JSONResponse(dict(error='invalid', message='Invalid request'), 422)
        return Route(path, handler, methods=[method])

    def on_task(work, *states):
        async def act(request):
            body = json.loads(await request.body() or b'{}')
            async with desk.lock:
                desk.current(request.path_params['id'], *states)
                await work(body)
        return act

    async def hello(request):
        return dict(protocol=PROTOCOL, daemon=VERSION, noca=NOCA, guest=pack(), services={k: v is True for k, v in (await asyncio.to_thread(services.healthy)).items()}, task=desk.view())

    async def start(request):
        async with desk.lock:
            await desk.start(await request.json())

    async def model(request):
        async with desk.lock:
            await desk.model(await request.json())

    async def pause(body):
        await desk.rest()

    async def stop(request):   # does not wait for a pause or hint that is still on its way
        desk.current(request.path_params['id'])
        await desk.stop()

    async def events(request):
        return StreamingResponse(desk.journal.follow(max(0, int(request.query_params.get('after', 0)))), media_type='application/x-ndjson')

    async def files(request):
        if request.query_params.get('more') != '1':
            return dict(files=desk.files())
        return await asyncio.to_thread(desk.everywhere, request.query_params.get('sum') != '0')

    async def read(request):
        data = await asyncio.to_thread(desk.read, request.path_params['name'])
        return Response(data, media_type='application/octet-stream', headers={'x-sha256': hashlib.sha256(data).hexdigest()})

    async def write(request):
        await asyncio.to_thread(desk.write, request.path_params['name'], await request.body())
        return dict(ok=True)

    async def shot(request):
        name = request.path_params['name']
        found = re.fullmatch(r'obs-[0-9a-f]{32}-\d+\.(png|jpe?g|webp)', name) and next((STATE / 'noca/workspace').glob('*/artifacts/' + name), None)
        if not found or pictures.gone(found):
            raise Bad(404, 'no_shot', 'Screenshot not found')
        try:
            return Response(found.read_bytes(), media_type='image/' + name.rsplit('.', 1)[1])
        except FileNotFoundError:   # cleared just now
            raise Bad(404, 'no_shot', 'Screenshot not found') from None

    async def now(request):
        return Response(await asyncio.to_thread(reading.screen), media_type='image/png')

    async def web(request):
        async with desk.looking:   # one at a time, and never in the way of a task: no lock of the task is taken
            return await asyncio.to_thread(page.Page().read)

    async def convert(request):
        name = request.path_params['name']
        data = await asyncio.to_thread(desk.read, name)
        async with desk.reading:   # one at a time: LibreOffice needs a few hundred MB
            try:
                return await asyncio.to_thread(reading.convert, name.rsplit('/', 1)[-1], data)
            except reading.Unreadable as error:
                raise Bad(422, 'cannot_read', 'Could not open the file or read its format') from error

    async def tidy(request):
        body = json.loads(await request.body() or b'{}')
        if not isinstance(body, dict):
            raise Bad(422, 'invalid', 'Invalid request')
        async with desk.lock:
            await asyncio.to_thread(desk.tidy, body.get('names'))

    async def view(request):
        return desk.view()

    return Starlette(routes=[
        route('/v1/hello', 'GET', hello), route('/v1/task', 'GET', view), route('/v1/tasks', 'POST', start), route('/v1/model', 'PUT', model),
        route('/v1/tasks/{id}/hint', 'POST', on_task(desk.hint, 'working', 'paused', 'asking')),
        route('/v1/tasks/{id}/pause', 'POST', on_task(pause, 'working', 'paused', 'asking')),
        route('/v1/tasks/{id}/resume', 'POST', on_task(desk.resume, 'paused')),
        route('/v1/tasks/{id}/answer', 'POST', on_task(desk.answer, 'asking')),
        route('/v1/tasks/{id}/stop', 'POST', stop),
        route('/v1/events', 'GET', events), route('/v1/files', 'GET', files), route('/v1/files/{name:path}', 'GET', read),
        route('/v1/files/{name:path}', 'PUT', write), route('/v1/page', 'GET', web), route('/v1/shots/now', 'GET', now), route('/v1/shots/{name}', 'GET', shot),
        route('/v1/read/{name:path}', 'GET', convert), route('/v1/tidy', 'POST', tidy)])


async def main():
    if BOOT:
        await asyncio.to_thread(boot_vm.desktop)
        report('desktop ready')
    desk = Desk()
    desk.guardian = Guardian()
    dialogs.watching(services.CDP)
    between = asyncio.create_task(uvicorn.Server(uvicorn.Config(pictures.app(MODEL, desk.renewed), host='127.0.0.1', port=BRIDGE, log_level='warning')).serve(BOOT and BOOT['sockets'][1:]))
    try:
        await asyncio.to_thread(desk.guardian.boot)
    except Exception as error:
        report(type(error).__name__)
        raise SystemExit(1) from None
    keeper = asyncio.create_task(desk.guardian.run())
    if BOOT and BOOT['notify']:
        await asyncio.to_thread(boot_vm.confirm, BOOT['notify'])
    if not BOOT:
        Path(SOCKET).unlink(missing_ok=True)
    await uvicorn.Server(uvicorn.Config(app(desk), uds=None if BOOT else SOCKET, log_level='warning', timeout_graceful_shutdown=2)).serve(BOOT and BOOT['sockets'][:1])
    keeper.cancel()
    between.cancel()


if __name__ == '__main__':
    asyncio.run(main())
