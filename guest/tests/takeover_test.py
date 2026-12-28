"""Taking over and giving back, without a machine: the real daemon, NOCA and relay adapter, with a scripted model and made-up controllers.
NOCA_KIT=<opt> python3 -B guest/tests/takeover_test.py
How long the hands take to come off, what the model is told afterwards, and that a yes from before does not outlive a takeover."""
import asyncio
from functools import partial
import json
import os
from pathlib import Path
import re
import shutil
import socket
import sys
import tempfile
import time
from unittest.mock import patch

TOP = Path(tempfile.mkdtemp())
os.environ.update(HOME=str(TOP), XDG_RUNTIME_DIR=str(TOP), DM_STATE=str(TOP / 'state'))
import batch   # noqa: F401  the paths
import bill
import daemon
import dialogs
import guard
import hands
import kept
import pictures
import zh_takeover
from noca_agent.clients import ServiceClients, ServiceError
from noca_agent import interaction   # noqa: E402
import uvicorn
from starlette.applications import Starlette
from starlette.responses import JSONResponse
from starlette.routing import Route

loop = asyncio.new_event_loop()
asyncio.set_event_loop(loop)
log, cut, bad = [], [], []      # what the controllers did, requests to the model that were broken off
RUNNING = {}                    # commands in the background
slowly, danger = 0, True      # how long a look at the screen takes; whether the button is there
terminal = None               # a real shell instead of what is made up here
script = think = None           # think: seconds an answer takes


# ---- the model ---------------------------------------------------------------------------------
class Talk:
    def __init__(self, body):
        self.most, self.effort = body.get('max_completion_tokens') or body.get('max_tokens'), body.get('reasoning_effort')
        self.tools = {t['function']['name'] for t in body.get('tools') or []}
        self.role = 'planner' if 'propose_plan' in self.tools else 'assessor' if 'assess' in self.tools else 'executor'
        words = [(m['role'], m['content'] if isinstance(m.get('content'), str) else '\n'.join(p.get('text', '') for p in m.get('content') or [])) for m in body['messages']]
        self.users = [re.sub(r'\\+u([0-9a-f]{4})', lambda m: chr(int(m[1], 16)), t) for r, t in words if r == 'user']
        self.results = [t for r, t in words if r == 'tool']
        self.asked = [c['function'] for m in body['messages'] for c in m.get('tool_calls') or []]
        self.seen = re.findall(r'obs-[0-9a-f]{32}', '\n'.join(self.results))
        self.context = json.JSONDecoder().raw_decode(self.users[0])[0].get('context') if self.role != 'executor' else None


talks = []


async def model(request):
    talk = Talk(json.loads(await request.body()))
    talks.append(talk)
    gone = asyncio.create_task(request.receive())
    await asyncio.wait([gone], timeout=think(talk))
    if gone.done():
        cut.append(talk.role)
        return JSONResponse({}, 499)
    gone.cancel()
    calls = script(talk)
    calls = calls if isinstance(calls, list) else [calls]
    assert all(name in talk.tools for name, _ in calls), (calls, talk.tools)
    return JSONResponse(dict(id='x', object='chat.completion', created=1, model='m', choices=[dict(index=0, finish_reason='tool_calls', message=dict(role='assistant', content=None, tool_calls=[
        dict(id=f'call_{len(talks)}_{i}', type='function', function=dict(name=name, arguments=json.dumps(args))) for i, (name, args) in enumerate(calls)]))], usage=dict(prompt_tokens=9, completion_tokens=9, total_tokens=18)))


def plan(talk, *steps):
    taken = len(talk.context.get('results') or ())
    return 'propose_plan', dict(requirements=[], steps=[dict(id=f's{taken}-{i}', profile='browser_use' if 'WEB' in s else 'computer_use' if 'DESKTOP' in s else 'terminal_use', description=s, dependencies=[f's{taken}-{i-1}'] if i else []) for i, s in enumerate(steps)])


def assess(talk, conclusion='Done.'):
    evidence = [dict(step_id=r.get('step_id') or r.get('id'), observation_id=re.search('obs-[0-9a-f]{32}', json.dumps(r))[0]) for r in talk.context['results'] if 'obs-' in json.dumps(r)
                and (r.get('step_id') or r.get('id')) in [p['id'] for p in talk.context['plan']['steps']]]
    return 'assess', dict(conclusion=conclusion, requirements=[dict(requirement_id=r['requirement_id'], status='satisfied', reason='x', evidence=evidence) for r in talk.context['requirements']])


STEP = lambda talk: re.findall(r'Step [^\n]*:\n([^\n]*)', '\n'.join(talk.users))[-1]
run = lambda words, command='run': ('terminal', dict(command=command, shell_command=words))
end = lambda talk, status='completed': ('terminate', dict(status=status, conclusion='x', evidence=talk.seen[-1:], state=''))


on_screen = bill.shown     # the tests below have the page with the bill on the screen, except bill_first

# The controllers press through this, see hands.py.
typist = hands.Hands()


def press(what):
    try:
        typist.down(what)
    except hands.Off:
        return False
    log.append(what)
    typist.up(what)
    return True


# ---- the controllers ---------------------------------------------------------------------------
async def controller(self, service, method, route, *, data=None, params=None, **_):
    if route == '/command/working-directory':
        await asyncio.sleep(.02)
        return dict(working_directory=str(TOP / 'work'))
    if terminal and service == 'terminal':
        return await terminal(method, route, data)
    if route.startswith('/command/execute'):
        words = data['command']
        if route.endswith('async'):
            RUNNING['op1'] = 'running'
            return dict(operation_id='op1')
        log.append(('begun', words))
        await asyncio.sleep(float(words.split()[1]) if words.startswith('sleep') else .01)
        if 'WRITE' in words:
            (TOP / ('work/report.txt' if '.txt' in words else 'work/report.docx')).write_text('x')
        if 'CLEAN' in words:        # a script that deletes, and does not say so
            clean()
            await asyncio.sleep(1.2)
        log.append(('ended', words))
        return dict(success=True, return_code=0, output='ok' + ('x' * 30000 + ' the end') * ('LONG' in words), working_directory=str(TOP / 'work'))
    if route == '/operation/':
        return dict(operations={})
    if route.startswith('/operation/'):
        if method == 'DELETE':
            RUNNING['op1'] = 'cancelled'
        return dict(status=RUNNING['op1'], operation_id='op1', **dict(result=dict(success=True, return_code=0, output='ok')) if RUNNING['op1'] == 'completed' else {})
    if route == '/interaction/input_text':
        for letter in data['text']:
            if not press(('key', letter, time.monotonic())):
                raise ServiceError('service_http_500')
            await asyncio.sleep(.1)
        return dict(success=True, result='typed')
    if route == '/actions':
        went, gone, keys = True, [], [a for a in data['actions'] if a['action'] == 'key_press']
        for i, key in enumerate(a['key'] for a in keys):
            log.append(('coming', key))
            await asyncio.sleep(2 * (key == 'F7'))     # looks around first
            went = went and press(('act', key))
            gone.append(went)
            await asyncio.sleep(keys[i].get('interval_ms', 0) / 1000 * went if i + 1 < len(keys) else 3 if key == 'F6' else .3)      # pictures and lists of windows afterwards
            log.append(('over', key))
        for letter in ''.join(a.get('text', '') for a in data['actions']):
            went = went and press(('key', letter, time.monotonic()))
            await asyncio.sleep(.1 * went)
        return dict(ok=True, data=dict(transaction_id='x', final_successor_state_id='s', results=[dict(dispatched=d) for d in gone] if len(gone) == len(data['actions']) else [dict(dispatched=went) for _ in data['actions']]))
    if service == 'browser':
        return dict(success=True, session_id='b', sessions=[dict(session_id='b')], result=dict(url='http://x/', title='x', interactive_elements='[1]<input>'))
    raise AssertionError(route)


def judged(self, tool, args):
    """The question about danger is not what is tested here: a command with PAY is dangerous."""
    words = str(args.get('shell_command') or '')
    if any((a['key'] if isinstance(a, dict) else getattr(a, 'key', '')) == 'F9' for a in args.get('actions') or () if (a['action'] if isinstance(a, dict) else a.action) == 'key_press'):
        self.step = [a['key'] if isinstance(a, dict) else getattr(a, 'key', '') for a in args['actions']].index('F9')
        return dict(kind='pay', label='Confirm payment', url='', key='pay|F9')
    time.sleep(slowly)      # in a thread of its own, as in real life
    return dict(kind='pay', label=words, url='', key='pay|' + words) if 'PAY' in words and danger else None


# ---- one task ----------------------------------------------------------------------------------
class Case:
    count = 0

    def __init__(self, act, thinks=lambda talk: .02, files=(), text='Do a task', steady=None, language='en', **model):
        self.more = dict(language=language)
        if steady is not None:
            self.more['steady'] = steady
        self.text, self.files, self.model = text, list(files), dict(name='deepseek-x', token='t', **model)
        global script, think
        script = lambda talk: assess(talk, zh_takeover.DONE if language == 'zh' else 'Done.') if talk.role == 'assessor' else act(talk)
        think = thinks
        for rows in (log, cut, talks):
            rows.clear()
        RUNNING.clear()

    async def __aenter__(self):
        Case.count += 1
        self.name = f't{Case.count}'
        async with desk.lock:
            await desk.start(dict(id=self.name, text=self.text, files=self.files, model=self.model, **self.more))
            assert dialogs.working()   # only now may the browser service cancel what a page asks
        return self

    async def __aexit__(self, *error):
        if error[0]:
            print(self.name, desk.view(), log, [t.users[-1][-400:] for t in talks[-2:]], sep='\n', file=sys.stderr)
        if desk.task['state'] not in daemon.FINAL:
            await desk.stop()

    async def until(self, what, limit=25):
        begun = time.monotonic()
        while not what():
            assert time.monotonic() < begun + limit, 'waited in vain'
            await asyncio.sleep(.005)

    def state(self, *states):
        return self.until(lambda: desk.task['state'] in states)

    async def pause(self):
        begun = time.monotonic()
        async with desk.lock:
            stopped = await desk.rest()
            assert not stopped or not dialogs.working()   # what a page asks now is for the user
        return stopped, time.monotonic() - begun

    async def back(self, **how):
        async with desk.lock:
            await desk.resume(how)

    async def answer(self, allow):
        async with desk.lock:
            await desk.answer(dict(question=desk.task['question']['id'], allow=allow))


plans = lambda: sum(t.role == 'planner' for t in talks)
commands = lambda what='ended': [r[1] for r in log if r[0] == what]


async def thinking():
    """In the middle of a thought. The answer to it must never be carried out, and the plan stays."""
    took = []

    def act(talk):
        if talk.role == 'planner':
            return plan(talk, 'one', 'two')
        return run('BAD') if not talk.results and 'took over' not in talk.users[-1] else run('good') if len(talk.results) < 2 else end(talk)
    for i in range(10):
        slow = [True]
        async with Case(act, lambda talk: 20 if talk.role == 'executor' and slow[0] else .02) as case:
            await case.until(lambda: any(t.role == 'executor' for t in talks))
            await asyncio.sleep(i * .02)
            stopped, seconds = await case.pause()
            took.append(seconds)
            assert stopped and desk.worker.done()
            await case.until(lambda: cut == ['executor'])      # and nobody pays for the rest of the thought
            slow[0] = False
            begun = len(desk.journal.rows)
            await case.back(touched=True, note='Change the name to Sam')
            await case.state('done')
            assert plans() == 1 and 'BAD' not in commands('begun'), (plans(), log)
            first = next(t for t in talks[2:] if t.role == 'executor')
            assert 'Meanwhile the user' in first.users[-1] and 'Change the name to Sam' in first.users[-1] and 'took over' in first.users[-1] and 'do not start it over' in first.users[-1].lower() and 'one' in first.users[-1]
            later = [t for t in talks if t.role == 'executor' and '\ntwo' in t.users[-1]]
            assert later and all('Meanwhile' not in t.users[-1] for t in later)     # told once
            assert 'Change the name to Sam' in json.dumps(talks[-1].context['requirements'], ensure_ascii=False) and not desk.task['notes']
            assert any(r['type'] == 'action' for r in desk.journal.rows[begun:])
    print('taken over while it thinks: median %.2f, longest %.2f s' % (sorted(took)[5], max(took)))
    assert max(took) < 1


async def planning():
    """The plan itself is thought out: nothing to go on with, so it is planned once more and hears of the takeover."""
    slow = [True]

    def act(talk):
        return plan(talk, 'one') if talk.role == 'planner' else run('good') if not talk.results else end(talk)
    async with Case(act, lambda talk: 20 if slow[0] else .02) as case:
        await case.until(lambda: talks)
        stopped, seconds = await case.pause()
        assert stopped and seconds < 1
        await case.until(lambda: cut == ['planner'])
        slow[0] = False
        await case.back(touched=True)
        await case.state('done')
        assert 'took over' in talks[1].context['meanwhile'] and plans() == 2


async def limits():
    """A plan is not thought out and then has the whole length: cut off, nothing would ask for it again. Only a thought-out one is kept short."""
    def act(talk):
        return plan(talk, 'one') if talk.role == 'planner' else run('good') if not talk.results else end(talk)
    for model, want in (({}, (8192, 'none')), (dict(plan_effort='think'), (2500, None)), (dict(plan_effort='think', plan_tokens=4000), (4000, None)), (dict(plan_tokens=3000), (3000, 'none'))):
        async with Case(act, **model) as case:
            await case.state('done')
            got = {t.role: (t.most, t.effort) for t in talks}
            assert got == dict(planner=want, assessor=want, executor=(8192, 'none')), (model, got)


async def command():
    """A command runs on over the takeover. Its outcome is there afterwards; it is not run twice, and nothing else begins meanwhile."""
    for early in (True, False):
        def act(talk):
            return plan(talk, 'one') if talk.role == 'planner' else run('sleep 1.6') if not talk.results else run('next') if len(talk.results) < 2 else end(talk)
        async with Case(act) as case:
            await case.until(lambda: commands('begun'))
            stopped, seconds = await case.pause()
            assert stopped and seconds < 1 and not commands(), (stopped, seconds, log)
            again, seconds = await case.pause()
            assert again and seconds < .1
            if early:                       # given back before the command is over
                await case.back(touched=True)
                assert desk.task['state'] == 'working' and not commands()
                await case.pause()          # and taken once more
                assert desk.task['state'] == 'paused'
                await case.back(touched=True)
            else:
                await case.until(lambda: commands())
                await asyncio.sleep(.5)
                assert desk.task['state'] == 'paused' and len(talks) == 2 and desk.worker.done()
                await case.back(touched=True)
            await case.state('done')
            assert commands('begun') == ['sleep 1.6', 'next'] and plans() == 1, (log, plans())
            assert any('ok' in r for r in talks[2].results) and 'took over' in talks[2].users[-1]


async def slow_command():
    """Given back while a slow command is still running: the next action comes at once, with the terminal as well. The command ran once, and its result is not lost."""
    global terminal
    here = list(sys.path)
    sys.path[:0] = [str(Path(os.environ['NOCA_KIT']) / d) for d in ('controllers/terminal_controller', 'controllers', 'agent-site')]
    ours = sys.modules.pop('services')
    from services.terminal_service import AsyncOperation, TerminalService
    sys.path[:], sys.modules['services'] = here, ours
    import shells
    real, seconds = shells.several(TerminalService, AsyncOperation)(), os.environ.get('SLOW', '14')
    words = f'echo begun >> once.txt; sleep {seconds}; echo the-result-42'

    async def terminal(method, route, data):
        if route == '/command/working-directory':
            return dict(working_directory=real.get_working_directory())
        if route == '/command/execute':
            log.append(('begun', data['command'], time.monotonic()))
            return (await asyncio.shield(asyncio.ensure_future(real.run_command(data['command'], data['timeout'], data['working_directory'])))).model_dump()   # the service goes on when nobody waits
        if route == '/operation/':
            return dict(operations={i: dict(status=o.status, command=o.command) for i, o in real.get_active_operations().items()})
        found = real.get_operation_status(route.rsplit('/', 1)[1])
        return dict(operation_id=found.operation_id, status=found.status, result=found.result and found.result.model_dump())

    def act(talk):
        if talk.role == 'planner':
            return plan(talk, 'one')
        if not talk.results:
            return run(words)
        if len(talk.results) == 1:
            return run('echo meanwhile')
        op = re.search('operation_id[^0-9a-f]*([0-9a-f-]{36})', talk.results[0])[1]
        return end(talk) if 'the-result-42' in talk.results[-1] else ('terminal', dict(command='operation', operation_id=op))
    (TOP / 'work/once.txt').unlink(missing_ok=True)
    real.set_working_directory(str(TOP / 'work'))
    async with Case(act) as case:
        await case.until(lambda: commands('begun'))
        await asyncio.sleep(.5)
        stopped, took = await case.pause()
        assert stopped and took < 1
        begun = time.monotonic()
        await case.back(touched=True)
        await case.until(lambda: len(commands('begun')) > 1)
        took = [r[2] for r in log if r[0] == 'begun'][1] - begun
        print(f'given back while a command of {seconds} s runs: the next action after {took:.2f} s')
        await case.until(lambda: desk.task['state'] in ('done', 'failed'), 100)
        assert took < 5 and desk.task['state'] == 'done' and commands('begun') == [words, 'echo meanwhile'], (took, log)
        assert (TOP / 'work/once.txt').read_text() == 'begun\n' and plans() == 1 and not desk.task['running']
        first = next(t for t in talks if len(t.results) == 1 and t.role == 'executor').results[0]
        assert 'Never start it again' in first and len([t for t in talks if t.role == 'executor']) < 9, len(talks)
    terminal = None
    real._close_session()


async def background():
    """What was started in the background goes on, and the step still has to look after it."""
    slow, back = [False], []

    def act(talk):
        if talk.role == 'planner':
            return plan(talk, 'one')
        if back and not back.pop():     # it says it is done while the command is still running: that is not accepted
            return end(talk)
        return run('long', command='run_async') if not talk.results else ('terminal', dict(command='operation', operation_id='op1')) if RUNNING['op1'] == 'running' or '"completed"' not in talk.results[-1] else end(talk)
    async with Case(act, lambda talk: 20 if slow[0] else .05) as case:
        await case.until(lambda: RUNNING)
        slow[0] = True
        await asyncio.sleep(.2)
        assert (await case.pause())[0] and RUNNING['op1'] == 'running' and [*desk.task['running'].values()] == [['op1']], (RUNNING, desk.task['running'])
        slow[0] = False
        back.append(False)
        await case.back(touched=True)
        await asyncio.sleep(.3)
        RUNNING['op1'] = 'completed'
        await case.state('done')
        assert plans() == 1 and not desk.task['running'] and any('pending terminal operations' in r for r in talks[-2].results), 'ended before its command'


async def asks_beside():
    """A question while a command runs in the background, one for a yes and one of the model's own: the command goes on, and so does the task after the answer.
    And a step that fails takes its command with it when the task ends."""
    restarted = []
    for question in (run('PAY'), ('ask_user', dict(question='Which weekday goes in the title?'))):
        def act(talk):
            if talk.role == 'planner':
                return plan(talk, 'one')
            if not talk.results:
                return run('long', command='run_async')
            if RUNNING['op1'] == 'running' and commands() != ['PAY'] and 'Friday' not in talk.users[-1] + talk.results[-1]:
                return question
            RUNNING['op1'] = 'completed'
            return end(talk) if '"completed"' in talk.results[-1] else ('terminal', dict(command='operation', operation_id='op1'))
        async with Case(act) as case:
            await case.state('asking')
            assert RUNNING['op1'] == 'running', RUNNING
            await asyncio.sleep(.2)
            if desk.task['question']['kind'] == 'approval':
                await case.answer(True)
            else:
                async with desk.lock:
                    await desk.answer(dict(question=desk.task['question']['id'], text='Friday'))
            await case.state('done', 'failed')
            assert desk.task['state'] == 'done' and plans() == 1 and 'trouble' not in [r['type'] for r in desk.journal.rows if r['task'] == case.name], desk.view()

    def fails(talk):
        if talk.role == 'planner':
            return plan(talk, f'way {plans()}')
        return end(talk) if plans() > 1 and talk.results else run('good') if plans() > 1 else run('long', command='run_async') if not talk.results else end(talk, 'failed')
    with patch.object(desk, 'guardian', type('G', (), dict(restart=lambda self, name: restarted.append(name)))()):
        async with Case(fails) as case:
            await case.state('done')
            assert restarted == ['terminal'], restarted
        # The same with a question between: the command is on our list then, no longer among NOCA's records.
        async with Case(lambda talk: ('clarify', dict(question='Which weekday goes in the title?')) if talk.role == 'planner' and plans() == 2 else fails(talk)) as case:
            await case.state('asking')
            async with desk.lock:
                await desk.answer(dict(question=desk.task['question']['id'], text='Friday'))
            await case.state('done')
            assert restarted == ['terminal'] * 2, (restarted, desk.task['running'])

        def late(*_):
            raise TimeoutError('not up')
        with patch.object(daemon.services, 'wait', late):   # the service is slow to come back: the result of the task stands
            async with Case(fails) as case:
                await case.state('done', 'failed')
                assert desk.task['state'] == 'done' and restarted == ['terminal'] * 3, (desk.task['result'], restarted)


async def counted():
    """Five arrow keys in one call are five, and the same in one with presses. What did not go out because the person took the computer is none."""
    key = lambda name, **more: dict(action='key_press', key=name, target=dict(focused=True), **more)
    pressed = lambda: len([r for r in log if r[0] == 'act'])
    total = lambda: sum(1 if r['type'] == 'action' and r['tool'] == 'computer_action' else r['more'] if r['type'] == 'did' else 0 for r in desk.journal.rows if r['task'] == case.name)
    five = [key(k) for k in ('Left', 'Up', 'Right', 'Down', 'Left')]
    for actions, taken, right in ((five, 0, 5), ([key('Left', presses=5)], 0, 5), ([key('Left')], 0, 1), (five * 2, 2, None)):
        async with Case(lambda talk: plan(talk, 'DESKTOP') if talk.role == 'planner' else end(talk) if talk.results else ('computer_action', dict(state_id='s', actions=actions))) as case:
            if taken:
                await case.until(lambda: pressed() == taken)
                await case.pause()
                right = pressed()
                assert right < 5, right
                await case.back(touched=False)
            await case.state('done')
            assert total() == right, (actions, right, total(), [r for r in desk.journal.rows if r['type'] == 'did'])


async def keyboard():
    """Somebody is typing, in a web page or on the desktop. A short text is typed to its end, a longer one breaks off between two letters. Nobody waits a second."""
    for where, text in (('WEB', 'abcde'), ('DESKTOP', 'abcde'), ('WEB', 'abcdefghijklmnopqrst'), ('DESKTOP', 'abcdefghijklmnopqrst')):
        typing = ('browser', dict(command='input', index=1, text=text)) if where == 'WEB' else ('computer_action', dict(state_id='s', actions=[dict(action='type_text', text=text, target=dict(focused=True))]))

        def act(talk):      # what broke off is looked at, with a tool of the same step
            look = ('browser', dict(command='state')) if where == 'WEB' else ('computer', {})
            return plan(talk, where) if talk.role == 'planner' else typing if not talk.results else look if len(text) > 5 and len(talk.results) == 1 else end(talk)
        async def computer(self):
            return dict(ok=True, data=dict(state=dict(header=dict(state_id='s1'))))
        with patch.object(interaction.ComputerInteraction, 'computer', computer):
            async with Case(act) as case:
                await case.until(lambda: log)
                stopped, seconds = await case.pause()
                keys = len(log)
                assert stopped and (keys == 5 if len(text) == 5 else 5 < keys < 12) and seconds < 1, (where, stopped, keys, seconds)
                await asyncio.sleep(.3)
                assert len(log) == keys
                await case.back(touched=False)
                await case.state('done')
                assert plans() == 1 and len(log) == keys and 'Meanwhile' not in talks[2].users[-1]
                if len(text) > 5:
                    assert any(('a part of it' if where == 'WEB' else 'dispatched') in r for t in talks for r in t.results), [t.results for t in talks]


async def row():
    """Arrow keys go in one row. Taking over or a stop does not wait for the rest of them, the model hears which ones were pressed, and each of them counts."""
    names = ['Left', 'Up', 'Right', 'Down'] * 2
    did = lambda: [r[1] for r in log if r[0] == 'act']
    counted = lambda: sum(1 if r['type'] == 'action' and r['tool'] == 'computer_action' else r['more'] if r['type'] == 'did' else 0 for r in desk.journal.rows if r['task'] == case.name)
    for how in ('whole', 'pause', 'stop'):
        def act(talk):
            return plan(talk, 'DESKTOP') if talk.role == 'planner' else end(talk) if talk.results else ('computer_action', dict(state_id='s', actions=[dict(action='key_press', key=k, target=dict(focused=True)) for k in names]))
        with patch.object(guard.Guard, 'gliding', lambda self: True):
            async with Case(act) as case:
                if how == 'whole':
                    await case.state('done')
                    assert did() == names and counted() == 8, (did(), counted())
                    continue
                await case.until(lambda: len(did()) == 3)
                if how == 'stop':
                    begun = time.monotonic()
                    await desk.stop()
                    assert time.monotonic() - begun < 1 and did() == names[:len(did())] and len(did()) < 6 and counted() == len(did()), (time.monotonic() - begun, did(), counted())
                    continue
                stopped, seconds = await case.pause()
                gone = len(did())
                assert stopped and seconds < 1 and gone < 6, (stopped, seconds, gone)
                await asyncio.sleep(.5)
                assert len(did()) == gone and counted() == gone, (did(), counted())
                await case.back(touched=False)
                await case.state('done')
                assert did() == names[:gone] and any(f'Of these 8 keys {gone} were pressed, the last one was {names[gone-1]}' in r for t in talks for r in t.results), (did(), [t.results for t in talks][-1])


async def row_and_enter():
    """A row of arrow keys and a Return behind it, taken over at any moment: what is said to be left fits what was pressed, and the Return does not come later."""
    did = lambda: [r[1] for r in log if r[0] == 'act']
    names = ['Left', 'Left', 'Return']
    for wait in (0, .12, .3):
        def act(talk):
            return plan(talk, 'DESKTOP') if talk.role == 'planner' else end(talk) if talk.results else ('computer_action', dict(state_id='s', actions=[dict(action='key_press', key=k, target=dict(focused=True)) for k in names]))
        with patch.object(guard.Guard, 'gliding', lambda self: True):
            async with Case(act) as case:
                await case.until(did)
                await asyncio.sleep(wait)
                stopped, seconds = await case.pause()
                gone = did()
                await case.back(touched=False)
                await case.state('done')
                heard = [r for t in talks for r in t.results][-1]
                assert stopped and seconds < 1 and 'Return' not in gone and did() == gone and 'Not done:' in heard and 'key_press \\"Return\\"' in json.dumps(heard.split('Not done:')[1]).replace('\\\\', ''), (wait, seconds, did(), heard)


async def gate_shut():
    """Taken over while the browser tool is on its way to open a page, which counts as looking: the page does not come later under the hands of the person."""
    async def slow(self, service, method, route, **more):
        if service == 'browser' and ('tab' in route or 'url' in route or 'navig' in route):
            log.append(('on its way', route))
            await asyncio.sleep(1.5)
            log.append(('opens', 'shut' if typist.off() else 'OPEN'))
        return await controller(self, service, method, route, **more)
    opens = lambda: [r[1] for r in log if r[0] == 'opens']
    for command in ('new_tab', 'navigate'):
        def act(talk):
            return plan(talk, 'WEB one') if talk.role == 'planner' else ('browser', dict(command=command, url='http://x/')) if not talk.results else end(talk)
        with patch.object(ServiceClients, 'request', slow):
            async with Case(act) as case:
                await case.until(lambda: any(r[0] == 'on its way' for r in log))
                stopped, seconds = await case.pause()
                assert stopped and seconds < 1 and not opens(), (command, seconds, log)
                await case.until(opens)
                assert opens() == ['shut'], (command, log)
                await case.back(touched=False)
                await case.state('done', 'failed')
                assert not typist.off(), 'the gate stayed shut'


async def slow_hands():
    """The tool goes on for seconds after its key, or looks around for seconds before it. The person has the computer within a second. A key that has not come yet does
    not come any more, also not when the computer is given back at once: the tool has to end first."""
    key = lambda name: dict(action='key_press', key=name, target=dict(focused=True))
    did = lambda what: [r[1] for r in log if r[0] == what]
    for name, allowed in (('F6', True), ('F7', False)):
        for back in (0, 3.2):
            def act(talk):
                return plan(talk, 'DESKTOP one', 'two') if talk.role == 'planner' else run('look') if STEP(talk) == 'two' and not talk.results else ('computer_action', dict(state_id='s', actions=[key(name)])) if not talk.results else end(talk)
            async with Case(act) as case:
                await case.until(lambda: did('act' if allowed else 'coming'))
                stopped, seconds = await case.pause()
                assert stopped and .6 < seconds < 1 and not did('over'), (name, stopped, seconds, log)
                await asyncio.sleep(back)
                assert did('act') == [name] * allowed, log
                await case.back(touched=False)
                await case.state('done', 'failed')
                assert desk.task['state'] == 'done' and did('act') == [name] * allowed and did('over') == [name] and plans() == 1 and commands() == ['look'], (name, back, desk.task['result'], log)
                assert not typist.off(), 'the gate stayed shut'
    # Stopped behind the gate, and the next task has its hands free again.
    async with Case(act) as case:
        await case.until(lambda: did('coming'))
        assert (await case.pause())[0] and typist.off()
        await desk.stop()
        assert desk.task['state'] == 'stopped' and not did('act')
    async with Case(lambda talk: plan(talk, 'DESKTOP') if talk.role == 'planner' else ('computer_action', dict(state_id='s', actions=[key('a')])) if not talk.results else end(talk)) as case:
        await case.state('done')
        assert did('act') == ['a']


async def taken_back():
    """Taking over or adding a hint revokes approval for a queued keypress, even after hand back."""
    key = lambda name: dict(action='key_press', key=name, target=dict(focused=True))
    for names, ways in ((['a', 'F9'], ('takeover', 'hint', 'takeover and a word')), (['a', 'b', 'F9'], ('takeover', 'hint'))):
        for how in ways:
            def act(talk):      # it tries again whatever it is told
                return plan(talk, 'DESKTOP one') if talk.role == 'planner' else ('computer_action', dict(state_id='s', actions=[key(n) for n in names])) if len(talk.results) < 2 else end(talk)
            pressed = lambda: [r[1] for r in log if r[0] == 'act']
            async with Case(act) as case:
                await case.state('asking')
                before = len(pressed())
                await case.answer(True)
                await case.until(lambda: len(pressed()) > before)
                assert 'F9' not in pressed()
                if how == 'hint':
                    async with desk.lock:
                        await desk.hint(dict(text='Wait, hold off on paying'))
                else:
                    await case.pause()
                    await asyncio.sleep(.5)
                    assert 'F9' not in pressed(), (names, how, pressed())
                    await case.back(touched=True, **dict(note='hold off on paying') if 'word' in how else {})
                await case.state('asking', 'done', 'failed')
                assert desk.task['state'] == 'asking' and 'F9' not in pressed(), (names, how, pressed(), desk.task['state'])
                if how != 'takeover':
                    assert any('hold off on paying' in u for t in talks for u in t.users), 'the model was not told'
                await case.answer(False)
                await case.state('done', 'failed')
                assert 'F9' not in pressed(), pressed()


async def turned_back():
    """Two commands about the screen in one long step: with work done in between it is not told that the step ends."""
    def act(talk):
        turns = [run('xwininfo -root')] + [run('good')] * between + [run('wmctrl -l'), run('good')]
        return plan(talk, 'rounds until eight o clock') if talk.role == 'planner' else turns[len(talk.results)] if len(talk.results) < len(turns) else end(talk)
    for between in (0, 1):
        async with Case(act) as case:
            await case.state('done')
            told = next(t for t in reversed(talks) if t.role == 'executor').results[-2]
            assert 'No command can see' in told and ('If other work of this step is left, go on with that' in told) == (not between), told


async def shown():
    """The finished document is on the screen for a moment and somebody takes over: the opening comes to its end first, and then the task is done, not paused."""
    closed = []

    def present(path, seconds, wanted, stay):
        assert stay
        while wanted():
            time.sleep(.02)
        time.sleep(1.2)
        closed.append(path.name)

    def act(talk):
        return plan(talk, 'one') if talk.role == 'planner' else run('WRITE') if not talk.results else end(talk)
    with patch.object(daemon.reading, 'present', present):
        async with Case(act) as case:
            desk.task['started'] -= 5   # under WSL the clock is set back by most of a second every half minute: the file was older than the task then
            await case.until(lambda: any(r['type'] == 'action' and r['tool'] == 'present' and r['task'] == case.name for r in desk.journal.rows))
            stopped, seconds = await case.pause()
            assert not stopped and closed == ['report.docx'] and desk.task['state'] == 'done', (stopped, seconds, closed, desk.task['state'])
            assert 'paused' not in [r.get('state') for r in desk.journal.rows if r['task'] == case.name]
    (TOP / 'work/report.docx').unlink()


async def stopped_early():
    """Stopped while it is only just being taken in, with a slow list of windows: either there is no such task yet, or it stays stopped."""
    def act(talk):
        return plan(talk, 'one') if talk.role == 'planner' else run('good') if not talk.results else end(talk)
    for moment in (0, .05, .15, .3, .32):
        case = Case(act)
        with patch.object(daemon.reading, 'windows', lambda: time.sleep(.3) or {}):
            coming = asyncio.create_task(case.__aenter__())
            await asyncio.sleep(moment)
            name = f't{Case.count}'
            try:
                desk.current(name)
                known = True
                await desk.stop()
            except daemon.Bad as error:
                assert error.args[0] == 404 or 'unknown' in str(vars(error)) + str(error.args), error.args
                known = False
            await coming
        if known:
            await asyncio.sleep(.3)
            assert desk.task['state'] == 'stopped' and not commands('begun'), (moment, desk.task['state'], log)
        else:
            await case.state('done')
        assert not known or moment >= .3, (moment, 'a task that has not begun can already be stopped')


async def pair():
    """Two calls in one answer, and the takeover comes in the last moment of the first: the second never begins."""
    def act(talk):
        if talk.role == 'planner':
            return plan(talk, 'WEB')
        return [('browser', dict(command='input', index=1, text=t)) for t in ('ab', 'xy')] if len(talks) == 2 else end(talk) if talk.seen else ('browser', dict(command='state'))
    for i in range(6):
        async with Case(act) as case:
            await case.until(lambda: len(log) == 2)
            await asyncio.sleep(.04 + i * .01)
            assert (await case.pause())[0]
            assert [r[1] for r in log] == ['a', 'b'], (i, log)
            await case.back(touched=False)
            await case.state('done')
            assert [r[1] for r in log] == ['a', 'b'] and 'Not executed' in ''.join(talks[2].results), log


async def hint():
    """A hint while it thinks goes the same way."""
    def act(talk):
        return plan(talk, 'one') if talk.role == 'planner' else run('good') if not talk.results else end(talk)
    slow = [True]
    async with Case(act, lambda talk: 20 if talk.role == 'executor' and slow[0] else .02) as case:
        await case.until(lambda: len(talks) == 2)
        slow[0] = False
        begun = time.monotonic()
        async with desk.lock:
            await desk.hint(dict(text='Use blue'))
        await case.until(lambda: commands())
        took = time.monotonic() - begun
        await case.state('done')
        assert took < 1.5 and plans() == 1 and 'Additional user instruction: Use blue' in talks[2].users[-1] and 'blue' in json.dumps(talks[-1].context['requirements'], ensure_ascii=False), took


async def failed():
    """The step sees that the plan does not work any more: only then there is a new one."""
    def act(talk):
        if talk.role == 'planner':
            return plan(talk, 'one' if plans() == 1 else 'SECOND')
        return run('look') if not talk.results else end(talk, 'failed' if 'SECOND' not in talk.users[-1] else 'completed')
    slow = [True]
    async with Case(act, lambda talk: 20 if talk.role == 'executor' and slow[0] else .02) as case:
        await case.until(lambda: len(talks) == 2)
        slow[0] = False
        await case.pause()
        await case.back(touched=True)
        await case.state('done')
        assert plans() == 2


def act_pay(talk):
    if talk.role == 'planner':
        return plan(talk, 'one')
    paid = [r for r in talk.results if '"output": "ok"' in r or '"output":"ok"' in r or 'denied' in r]
    return end(talk) if paid and talk.seen else run('look') if paid else run('PAY')


async def question():
    """Asked, and then a person says something: asked again, and the old yes is not accepted."""
    async with Case(act_pay) as case:
        await case.state('asking')
        old = desk.task['question']['id']
        async with desk.lock:
            await desk.hint(dict(text='Wait a moment'))
        await case.until(lambda: desk.task['state'] == 'asking' and desk.task['question']['id'] != old)
        try:
            await desk.answer(dict(question=old, allow=True))
            raise SystemExit('an old question was answered')
        except daemon.Bad:
            pass
        assert not commands('begun') and plans() == 1
        await case.answer(True)
        await case.state('done')
        assert commands() == ['PAY'], log


async def yes(touched=True):
    """Yes, and taken over before it is carried out: asked again. At many moments, because the pause can meet any of its steps."""
    for i in range(10):
        async with Case(act_pay) as case:
            await case.state('asking')
            old = desk.task['question']['id']
            await case.answer(True)
            await asyncio.sleep(i * .012)
            await case.pause()
            done = commands('begun')
            assert not desk.guard.permits
            await case.until(lambda: desk.worker.done())
            if desk.task['state'] == 'paused':
                await case.back(touched=touched)
                await case.state('asking', 'done')
            if done:                            # it was quicker: once, and not again
                assert desk.task['state'] == 'done', desk.view()
            else:
                assert desk.task['state'] == 'asking' and desk.task['question']['id'] != old and not commands('begun'), (i, touched, log)
                await case.answer(True)
                await case.state('done')
            assert commands('begun') == ['PAY'], (i, touched, log)


async def yes_paused():
    await yes(touched=False)


async def dropped():
    """The model wants to pay in the very answer that is thrown away: no question comes up, no permit is left."""
    slow = [True]
    async with Case(act_pay, lambda talk: .3 if talk.role == 'executor' and slow[0] else .02) as case:
        await case.until(lambda: len(talks) == 2)
        slow[0] = False
        await asyncio.sleep(.2)
        assert (await case.pause())[0]
        await asyncio.sleep(.3)
        assert desk.task['state'] == 'paused' and not desk.task['question']
        await case.back(touched=False)
        await case.state('asking')
        await case.answer(False)
        await case.state('done')
        assert not commands('begun') or 'PAY' not in commands('begun')


async def no():
    """No, with words: the words reach the model with the no, without a new plan."""
    async with Case(act_pay) as case:
        await case.state('asking')
        async with desk.lock:
            with patch.object(desk.guard, 'refuse_box') as closed:   # if it was a box of the page, the page can be used again
                await desk.answer(dict(question=desk.task['question']['id'], allow=False, text='Ask Sam first'))
            assert closed.call_args.args == (['pay|PAY'],)
        await case.state('done')
        assert plans() == 1 and any('Ask Sam first' in r and 'denied' in r for r in talks[2].results), talks[2].results


async def answered(text='', allow=False):
    async with desk.lock:
        await desk.answer(dict(question=desk.task['question']['id'], allow=allow, text=text) if desk.task['question']['kind'] == 'approval' else dict(question=desk.task['question']['id'], text=text))


async def renamed():
    """A new step under the name of an old one does not end the task."""
    def act(talk):
        if talk.role == 'planner':
            name, made = plan(talk, 'step %d' % plans())
            made['steps'][0]['id'] = 'same'
            return name, made
        return run('good') if not talk.results else end(talk, 'failed' if plans() == 1 else 'completed')
    async with Case(act) as case:
        await case.state('done', 'failed')
        assert desk.task['state'] == 'done' and plans() == 2, desk.task['result']


async def opened():
    """Taken over just when a program was opened. Whatever it wants to ask before it has looked is not put to the user: by the step, and by the planning."""
    def act(talk):
        if talk.role == 'planner':
            return ('clarify', dict(question='What’s open on the desktop?')) if plans() in (2, 3) and asks[0] == 'plan' else plan(talk, 'open it')
        if not any('ok' in r for r in talk.results):
            return run('sleep .8')
        if 'Meanwhile' in talk.users[-1] and not any('was not asked' in r for r in talk.results) and asks[0] == 'step':
            return 'ask_user', dict(question='Which line did you get to?')
        return run('look') if commands()[-1] != 'look' else end(talk)
    for asks in (['step'], ['plan']):
        async with Case(act, lambda talk: 20 if asks[0] == 'plan' and len(talks) == 1 else .02) as case:
            await case.until(lambda: commands('begun') if asks[0] == 'step' else talks)
            await case.pause()
            await case.back(touched=True)
            await case.state('done', 'asking')
            assert desk.task['state'] == 'done', desk.view()
            assert any('was not asked' in r for t in talks for r in t.results) if asks[0] == 'step' else plans() == 4 and 'was not asked' in talks[3].context['reason']
    # A question after it has looked is put to the user as always.
    def later(talk):
        if talk.role == 'planner':
            return plan(talk, 'one')
        return run('look') if not talk.results else ('ask_user', dict(question='Red or blue?')) if 'User response' not in talk.users[-1] else end(talk)
    async with Case(later) as case:
        await case.until(lambda: len(talks) == 2)
        await case.pause()
        await case.back(touched=True)
        await case.state('asking')
        assert 'Red' in desk.task['question']['text']
        async with desk.lock:
            await desk.answer(dict(question=desk.task['question']['id'], text='Red'))
        await case.state('done')


async def early():
    """Taken over at the very beginning, before NOCA has written down that there is a task."""
    def act(talk):
        return plan(talk, 'one') if talk.role == 'planner' else run('good') if not talk.results else end(talk)
    for i in range(12):
        async with Case(act) as case:
            await asyncio.sleep(i * .01)
            stopped, seconds = await case.pause()
            assert stopped and seconds < 1.2, (i, stopped, seconds)
            at = len(log)
            await asyncio.sleep(.1)
            assert len(log) == at
            await case.back(touched=False)
            await case.state('done')
            assert commands() == ['good'], (i, log)


async def again():
    """Given back, and taken over again at once, at many moments: it stops each time, nothing begins, and the task still comes to its end."""
    def act(talk):
        # 'Not executed' is an answer too, when the takeover comes just before the command
        return plan(talk, 'one') if talk.role == 'planner' else run('good') if not any('"ok"' in r for r in talk.results) else end(talk)
    slow = [True]
    for i in range(12):
        slow[0] = True
        async with Case(act, lambda talk: 20 if talk.role == 'executor' and slow[0] else .1) as case:
            await case.until(lambda: len(talks) == 2)
            assert (await case.pause())[0]
            slow[0] = False
            await case.back(touched=i % 2 > 0)
            await asyncio.sleep(i * .02)
            stopped, seconds = await case.pause()
            assert stopped and seconds < 1.5 and desk.worker.done(), (i, stopped, seconds, desk.view())
            begun = len(log)
            await asyncio.sleep(.2)
            assert len(log) == begun, (i, log)
            await case.back(touched=False)
            await case.state('done', 'failed')
            assert desk.task['state'] == 'done' and commands() == ['good'], (i, log, desk.view())


async def updated():
    """Paused, and this program starts anew with other rules or settings: the task goes on. With another model or another way to give positions it does not."""
    global desk
    def act(talk):
        return plan(talk, 'one') if talk.role == 'planner' else run('good') if not any('"ok"' in r for r in talk.results) else end(talk)
    first = desk
    for change, end_ in ((dict(), 'done'), ('rules', 'done'), (dict(reasoning_effort='think', plan_effort='think'), 'done'), (dict(max_output_tokens=4000, plan_tokens=3000), 'done'),
                         (dict(name='deepseek-y'), 'failed'), (dict(coordinate_scale=1000), 'failed')):
        slow = [True]
        async with Case(act, lambda talk: 20 if talk.role == 'executor' and slow[0] else .02) as case:
            await case.until(lambda: len(talks) == 2)
            assert (await case.pause())[0]
            await case.until(lambda: desk.worker.done())
            slow[0] = False
            desk = daemon.Desk()
            desk.guardian, desk.model_url = first.guardian, first.model_url
            assert desk.task['state'] == 'waiting_model'
            desk.task['model'].update(change if isinstance(change, dict) else {})
            with patch.object(daemon, 'RULES', daemon.RULES + (' Something new.' if change == 'rules' else '')):
                await desk.model(dict(token='t'))
                assert desk.task['state'] == 'paused'
                await case.back(touched=True)
                await case.state('done', 'failed')
            assert desk.task['state'] == end_ and (end_ == 'done' or desk.task['result']['code'] == 'internal_configuration_changed'), (change, desk.view())
            assert plans() == 1 and commands() == ['good'] * (end_ == 'done'), (change, log)


async def commands_only():
    """Work done with commands: a plan that is far too long is sent back once and never ends the task, a long output is cut in the middle, looking at the
    screen from the terminal is sent back, and the system opens the folder itself, unless the model left a window open or was in the browser."""
    opened, ids = [], ['1']

    def act(talk):
        if talk.role == 'planner':
            return plan(talk, *['%d' % i for i in range(80 if plans() == 1 else after)])
        if len(talk.results) == 0:
            if left:
                ids.append('2')
            return run('LONG WRITE.txt')
        return run('DISPLAY=:0 xdotool search --class Thunar') if len(talk.results) == 1 else end(talk)
    for after, left, shown in ((1, False, True), (9, False, True), (1, True, False)):
        opened.clear()
        ids[:] = ['1']
        with patch.object(daemon.reading, 'windows', lambda: {i: '' for i in ids}), patch.object(daemon.reading, 'open_folder', lambda place, wanted, last: opened.append(place)), \
                patch.object(daemon.leave, 'look', lambda: (1, [(int(i), 'thunar', '') for i in reversed(ids)])):
            async with Case(act) as case:
                await case.state('done')
                assert plans() == 2 and len(desk.task['plan']) == after, (plans(), len(desk.task['plan']))
                assert 'too_many_steps' in ' '.join(talks[1].results + talks[1].users) and 'holds all of them' in ' '.join(talks[1].results + talks[1].users), talks[1].results
                first = next(t for t in talks if t.role == 'executor' and len(t.results) == 1).results[0]
                assert 8000 < len(first) < 9500 and 'characters left out here' in first and 'the end' in first, len(first)
                assert commands('begun') == ['LONG WRITE.txt'] * after and any('No command can see windows' in r for t in talks for r in t.results), log
                assert opened == [str(TOP / 'work')] * shown, opened
        for n in ('report.docx', 'report.txt'):
            (TOP / 'work' / n).unlink(missing_ok=True)


async def reused():
    """A new plan that takes over what was completed shows it as completed, not as waiting again."""
    def act(talk):
        if talk.role == 'planner':
            name, made = plan(talk, 'first', 'second') if plans() == 1 else plan(talk, 'third')
            if plans() > 1:
                made['steps'].insert(0, dict(id='s0-0', reuse=True))
            return name, made
        return run('good') if not talk.results else end(talk, 'failed' if any(u.rstrip().endswith('second') for u in talk.users) else 'completed')
    async with Case(act) as case:
        await case.state('done')
        shown = [[(s['id'], s['state']) for s in e['steps']] for e in map(json.loads, Path(desk.journal.file.name).read_text(encoding='utf-8').splitlines()) if e['type'] == 'plan' and e['task'] == case.name]
        after = [s for s in shown if len(s) == 2 and s[1][0] != 's0-1']
        assert plans() == 2 and after and all(s[0] == ('s0-0', 'completed') for s in after) and after[0][1][1] == 'waiting' and after[-1][1][1] == 'completed', shown


async def with_the_mouse():
    """A box of the page is open, a browser step looks at the screen and clicks OK there, and the user says yes. After an answer the step goes on with new clients: they did not know
    the size of its picture, so with a model that counts in thousandths the click was never carried out and the same was asked again and again."""
    shots, usual = [0], controller

    async def with_a_box(self, service, method, route, *, data=None, params=None, **more):
        if route == '/screenshot/':
            shots[0] += 1
            name = f'shot{shots[0]}'
            desk.guard.shots[name] = (0, 0, 1, 1, 2560, 1440)
            return dict(ok=True, data=dict(state=dict(header=dict(state_id=name, lane='visual'), geometry=dict(image_width_px=2560, image_height_px=1440))))
        if route == '/actions':
            point = data['actions'][0]['target']['point']
            log.append(('clicked', (point['x'], point['y'])))
            return dict(ok=True, data=dict(transaction_id='x', final_successor_state_id='shotx', results=[dict(dispatched=True)]))
        if service == 'browser':
            return dict(success=True, session_id='b', sessions=[dict(session_id='b')], result=dialogs.waits([dict(type='confirm', message='Pay $47 now?', url='http://x/')]))
        return await usual(self, service, method, route, data=data, params=params, **more)

    def look(self, tool, args):
        return dict(kind='pay', label='Pay $47 now?', url='http://x/', key='pay|box', box='confirm') if tool == 'computer_action' else None
    opened = type('Opened', (), dict(open=lambda self: {'tab': 1}))()
    with patch.object(ServiceClients, 'request', with_a_box), patch.object(guard.Guard, 'look', look), patch.object(dialogs, 'watching', lambda cdp: opened):
        for where, scale, want in (('WEB', None, (500, 500)), ('DESKTOP', 1000, (1280, 720)), ('WEB', 1000, (1280, 720))):
            def act(talk):
                if talk.role == 'planner':
                    return plan(talk, where + ' Pay')
                if commands('clicked'):
                    return end(talk)
                if where == 'WEB' and not talk.results:
                    return 'browser', dict(command='state')
                if not talk.asked or talk.asked[-1]['name'] != 'computer':
                    return 'computer', {}
                return 'computer_action', dict(state_id=re.findall(r'shot\d+', talk.results[-1])[-1], actions=[dict(action='click', target=dict(point=dict(space='capture_px', x=500, y=500)))])
            async with Case(act, text='Pay the maintenance fee', **dict(coordinate_scale=scale) if scale else {}) as case:
                await case.state('asking')
                before = desk.live.clients
                await answered(allow=True)
                await case.until(lambda: desk.task['state'] in ('done', 'failed') or desk.task['state'] == 'asking' and desk.live.clients is not before)
                assert desk.live is None or desk.live.clients is not before, 'the same clients: this shows nothing'
                assert desk.task['state'] == 'done' and commands('clicked') == [want], (where, scale, desk.view(), log)


async def looks():
    """A terminal step can look at the screen itself, and cannot act there. A second command turned back is told that the step ends."""
    from noca_desk import OPENS
    seen = []

    async def picture(*args, **options):
        seen.append(options)
        return dict(ok=True, data=dict(state=dict(header=dict(state_id='s1'))))

    def act(talk):
        if talk.role == 'planner':
            return plan(talk, 'open a window')
        assert 'computer' in talk.tools and 'computer_action' not in talk.tools, talk.tools
        turns = [('computer', {}), run('DISPLAY=:0 xdotool search --class Mousepad'), run('xwininfo -root -tree'), run('setsid -f mousepad >/dev/null 2>&1')]
        return turns[len(talk.results)] if len(talk.results) < 4 else end(talk)
    for words, opens in (('setsid -f mousepad >/dev/null 2>&1', 1), ('nohup libreoffice --calc &', 1), ('cd /tmp; soffice --norestore --writer a.docx', 1), ('DISPLAY=:0 setsid -f /usr/bin/thunar /home/user/work', 1), ('chromium &', 1), ('mousepad', 1),
                         ('libreoffice --headless --calc --convert-to pdf a.xlsx', 0), ('soffice --headless --convert-to pdf a.docx', 0), ('ls /usr/share/mousepad', 0), ('echo thunar', 0), ('cat mousepad.txt', 0), ('pgrep mousepad', 0), ('mousepad --version', 0), ('thunar.sh', 0)):
        assert bool(OPENS.search(words)) == bool(opens), words
    with patch.object(interaction.ComputerInteraction, 'computer', picture):
        async with Case(act) as case:
            await case.state('done')
            told = talks[-2].results
            assert len(seen) == 1 and 's1' in told[0] and commands('begun') == ['setsid -f mousepad >/dev/null 2>&1'] and 'end it now' in told[3], (seen, told)
            assert 'call the tool computer once' in told[1] and 'second time' not in told[1] and 'No command can see' in told[2] and 'the step ends here' in told[2], told


async def opens():
    """A desktop step opens a program itself and gets the picture to go on from. A wrong name is sent back, a saved file is read without a terminal."""
    import opening
    pictures_ = []

    async def picture(*args, **options):
        pictures_.append(1)
        return dict(ok=True, data=dict(state=dict(header=dict(state_id='s1'))))

    async def show(what, wanted):
        if what == 'nothing':
            raise opening.No('Give one of')
        assert wanted()
        return dict(window='Untitled 1 - Writer')

    def act(talk):
        if talk.role == 'planner':
            return plan(talk, 'DESKTOP write')
        assert {'open_window', 'saved_file', 'computer_action'} <= talk.tools and 'terminal' not in talk.tools
        turns = [('open_window', dict(what='nothing')), ('open_window', dict(what='writer')), ('saved_file', dict(path='report.txt'))]
        return turns[len(talk.results)] if len(talk.results) < 3 else end(talk)
    (TOP / 'work/report.txt').write_text('Meeting tomorrow')
    with patch.object(interaction.ComputerInteraction, 'computer', picture), patch.object(opening, 'show', show):
        async with Case(act) as case:
            await case.state('done')
            told = talks[-2].results
            assert 'Give one of' in told[0] and 'Untitled 1 - Writer' in told[1] and 's1' in told[1] and 'Meeting tomorrow' in told[2] and len(pictures_) == 1, told
            assert 'Open writer' in [r.get('text') for r in desk.journal.rows if r['type'] == 'action'], desk.journal.rows
    (TOP / 'work/report.txt').unlink()


async def blank():
    """Which empty tabs are the person's: those there before the task, and those that came while they had the computer. Not known: none is touched."""
    act = lambda talk: plan(talk, 'one') if talk.role == 'planner' else run('sleep 1') if not talk.results else end(talk)
    for there, theirs in ((['a'], ['a', 'c']), (None, None)):
        now, done = [there], []
        with patch.object(daemon.leave, 'empty', lambda: now[0] and [*now[0]]), patch.object(daemon.leave, 'tidy_tabs', done.append):
            async with Case(act) as case:
                await case.until(lambda: commands('begun'))
                now[0] = ['a', 'b']         # its own
                await case.pause()
                await asyncio.sleep(.1)
                now[0] = ['a', 'b', 'c']    # the person opened one
                await case.back(touched=True)
                await case.state('done')
                assert done == [theirs] * (there is not None), (there, done)


async def last():
    """What is in front at the end. The person's windows are not touched, also those that came while they had the computer; terminals of the task are minimized."""
    from pathlib import PurePath
    screen, active, did = [], [None], []

    def windows():
        return {hex(i): t for i, _, t in screen}

    def present(path, seconds, wanted, stay):
        did.append(('open', path.name, stay))
        return hex(9)

    def act(talk):
        if talk.role == 'planner':
            return plan(talk, 'one')
        if not talk.results:
            screen[:0] = opens
            return run(does)
        return end(talk)
    writer, term = (3, 'libreoffice-writer', 'report.docx - LibreOffice Writer'), (4, 'xfce4-terminal', 'Terminal')
    theirs = [(1, 'xfce4-terminal', 'mine'), (2, 'mousepad', 'notes')]
    cases = [('WRITE', [term, writer], [('raise', 3), ('away', [4])]),          # its Writer window behind its terminal
             ('WRITE', [term], [('open', 'report.docx', True), ('away', [4])]),   # the document is on no screen
             ('WRITE.txt', [term], [('folder', 'work'), ('away', [4])]),
             ('good', [term], []),                                                # a terminal is all there is: that was the task
             ('good', [(5, 'xfce4-settings-manager', 'Settings'), term], [('raise', 5), ('away', [4])])]
    with patch.object(daemon.reading, 'windows', windows), patch.object(daemon.reading, 'present', present), \
            patch.object(daemon.reading, 'open_folder', lambda place, *_: did.append(('folder', PurePath(place).name))), \
            patch.object(daemon.leave, 'look', lambda: (active[0], [*screen])), patch.object(daemon.leave, 'raise_', lambda i: did.append(('raise', i))), \
            patch.object(daemon.leave, 'away', lambda ids: ids and did.append(('away', ids))), patch.object(daemon.leave, 'close', lambda i: did.append(('close', i))):
        for does, opens, wanted in cases:
            screen[:], active[0] = theirs, 4
            did.clear()
            async with Case(act) as case:
                await case.state('done')
                assert did == wanted, (does, opens, did)
            for n in ('report.docx', 'report.txt'):
                (TOP / 'work' / n).unlink(missing_ok=True)
        # A terminal the person opened while they had the computer is theirs.
        screen[:], did[:], opens, does = theirs, [], [], 'sleep .5'

        def act2(talk):
            return plan(talk, 'one') if talk.role == 'planner' else run('sleep .5' if not commands() else 'WRITE.txt') if len(talk.results) < 2 else end(talk)
        async with Case(act2) as case:
            await case.until(lambda: commands('begun'))
            await case.pause()
            await asyncio.sleep(.1)
            screen.insert(0, (7, 'xfce4-terminal', 'theirs too'))
            await case.back(touched=True)
            await case.state('done')
            assert hex(7) in desk.task['windows'] and did == [('folder', 'work')], (did, desk.task['windows'])
        (TOP / 'work/report.txt').unlink(missing_ok=True)
    look = daemon.leave.chosen
    old = [(3, 'libreoffice-writer', 'a.docx - LibreOffice Writer')]
    assert look(3, old, {3}, ['a.docx'], False, False) == ('stale', 3) and look(3, old, {3}, ['a.docx'], True, False) == ('window', 3)
    page = (6, 'chromium', 'a.docx - Chromium')
    assert look(None, [page], {6}, [], False, True) == ('page', 6) and look(None, [page], {6}, ['a.txt'], False, True) == ('open', None)


async def slow_look():
    """Taken over, or stopped, while the question is still being put together: it is asked once the computer is given back."""
    global slowly
    for stop in (False, True):
        async with Case(act_pay) as case:
            await case.until(lambda: len(talks) == 2)
            slowly = 1.2
            await case.until(lambda: desk.store().read_task(desk.noca_id())['status'] == 'awaiting_input')
            await asyncio.sleep(.2)
            if stop:
                await desk.stop()
                assert desk.task['state'] == 'stopped', desk.task['state']
                slowly = 0
                continue
            assert (await case.pause())[0]
            slowly = 0
            await asyncio.sleep(1.3)
            assert desk.task['state'] == 'paused' and not desk.task['question']
            await case.back(touched=False)
            await case.state('asking')
            await case.answer(True)
            await case.state('done')
            assert commands() == ['PAY'], log


def clean():
    for name in ('given.txt', 'old.txt'):
        (TOP / 'work' / name).unlink()


async def files():
    """Files that are gone after a takeover. Deleted by a command that still runs when the computer is given back: they are put back, and it is said.
    Deleted while nothing of ours ran: the user did it, and they stay away."""
    def act(talk):
        if talk.role == 'planner':
            return plan(talk, 'one')
        if how == 'background':
            return run('long', command='run_async') if not talk.results else ('terminal', dict(command='operation', operation_id='op1')) if '"completed"' not in talk.results[-1] else end(talk)
        return run('sleep .4 CLEAN' if how == 'running' else 'sleep .1') if not talk.results else run('next') if len(talk.results) < 2 else end(talk)
    for how in ('running', 'background', 'user'):
        for name in ('given.txt', 'old.txt'):
            (TOP / 'work' / name).write_text(name)
        async with Case(act, lambda talk: .3 if len(talks) > 2 else .02, files=['given.txt']) as case:
            assert 'old.txt' in desk.guard.there.files
            await case.until(lambda: commands('begun') if how == 'running' else RUNNING if how == 'background' else commands())
            if how == 'background':
                await asyncio.sleep(.1)
            assert (await case.pause())[0]
            if how == 'running':
                await case.until(lambda: not (TOP / 'work/old.txt').exists())
                assert not commands()
            else:
                clean()
            await case.back(touched=True)
            RUNNING.update(dict(op1='completed') if how == 'background' else {})
            await case.state('done')
            there = [n for n in ('given.txt', 'old.txt') if (TOP / 'work' / n).exists()]
            told = [r['detail'] for r in desk.journal.rows if r['type'] == 'trouble' and r.get('code') == 'user_file_put_back' and r['task'] == case.name]
            assert (there == ['given.txt', 'old.txt'] and told and any('given.txt' in r and 'old.txt' in r for t in talks for r in t.results)) if how != 'user' else not there and not told, (how, there, told)


async def asking_stops():
    """Given back while a question was being put together. The button is gone by then: it goes on. Stopped at once: it stays stopped."""
    global slowly, danger
    for stop in (False, True):
        async with Case(act_pay) as case:
            await case.until(lambda: len(talks) == 2)
            slowly = 1.2
            await case.until(lambda: desk.store().read_task(desk.noca_id())['status'] == 'awaiting_input')
            await asyncio.sleep(.2)
            assert (await case.pause())[0]
            await case.until(lambda: desk.worker.done())
            assert desk.task['state'] == 'paused'
            slowly = .6 if stop else 0
            danger = stop
            back = asyncio.create_task(case.back(touched=False))
            if stop:
                await asyncio.sleep(.2)
                await desk.stop()
                assert desk.task['state'] == 'stopped'
                await back
                await asyncio.sleep(.2)
                assert desk.task['state'] == 'stopped' and not commands('begun'), desk.view()
            else:
                await back
                assert desk.task['state'] == 'working', desk.task['state']
                stopped, _ = await case.pause()      # and the next takeover is a real one
                begun = len(log)
                await asyncio.sleep(.5)
                assert stopped and len(log) == begun and desk.worker.done(), log
                await case.back(touched=False)
                await case.state('done', 'failed')
                assert desk.task['state'] == 'done' and commands('begun')[0] == 'PAY', desk.view()
            slowly, danger = 0, True


async def stops():
    """A stop does not wait for a thought either."""
    async with Case(lambda talk: plan(talk, 'one'), lambda talk: 20) as case:
        await case.until(lambda: talks)
        begun = time.monotonic()
        await desk.stop()
        assert time.monotonic() - begun < 1 and desk.task['state'] == 'stopped'


ChineseCase = partial(Case, language='zh')


async def main():
    global desk
    desk = daemon.Desk()
    desk.guardian = type('G', (), dict(restart=lambda self, name: None))()
    sockets = []
    for app in (Starlette(routes=[Route('/{path:path}', model, methods=['POST'])]), None):
        sock = socket.socket()
        sock.bind(('127.0.0.1', 0))
        sockets.append(sock)
        app = app or pictures.app(f'http://127.0.0.1:{sockets[0].getsockname()[1]}')
        asyncio.create_task(uvicorn.Server(uvicorn.Config(app, log_level='warning')).serve([sock]))
    desk.model_url = lambda: f'http://127.0.0.1:{sockets[1].getsockname()[1]}/v1'
    for name in sys.argv[1:]:
        case = getattr(zh_takeover, name, None)
        begun = time.monotonic()
        try:
            test = case(sys.modules[__name__]) if case else globals()[name]()
            await asyncio.wait_for(test, 110)
            print(f'{name}: good, {time.monotonic() - begun:.1f} s', flush=True)
        except (Exception, SystemExit):
            import traceback
            traceback.print_exc()
            bad.append(name)


CASES = 'thinking', 'yes', 'yes_paused', 'command', 'slow_command', 'keyboard', 'row', 'row_and_enter', 'counted', 'slow_hands', 'gate_shut', 'taken_back', 'turned_back', 'shown', 'pair', 'background', 'asks_beside', 'planning', 'limits', 'hint', 'failed', 'question', 'dropped', 'no', 'settled', 'only_that', 'ends_itself', 'before_plan', 'left', 'shown_again', 'sent_back', 'check_fails', 'tried', 'stopped_anew', 'bill_first', 'asked_twice', 'button_after', 'renamed', 'opened', 'early', 'again', 'updated', 'commands_only', 'reused', 'with_the_mouse', 'looks', 'opens', 'last', 'spelling', 'slow_look', 'files', 'asking_stops', 'stopped_early', 'blank', 'long_play', 'stops'
if not sys.argv[1:]:   # each in a process of its own, four at a time
    from concurrent.futures import ThreadPoolExecutor
    import subprocess

    def alone(name):
        done = subprocess.run([sys.executable, '-B', __file__, name], capture_output=True, text=True, env=dict(os.environ, PYDANTIC_AI_NO_BANNER='1'))
        print('\n'.join(line for line in done.stdout.splitlines()[:-1]) if not done.returncode else f'{name}: NOT RIGHT\n{done.stdout}{done.stderr[-4000:]}', flush=True)
        return done.returncode
    with ThreadPoolExecutor(4) as pool:
        bad += [n for n, code in zip(CASES, pool.map(alone, CASES)) if code]
    shutil.rmtree(TOP, ignore_errors=True)
    print('takeover:', 'not right: ' + ', '.join(bad) if bad else 'all good')
    raise SystemExit(bool(bad))

with patch.object(ServiceClients, 'request', controller), patch.object(guard.Guard, 'look', judged), patch.object(daemon.reading, 'windows', dict), patch.object(bill, 'shown', lambda *a: ''), patch.object(bill, 'front', lambda: None), patch.object(daemon.reading, 'open_folder', lambda place, wanted, last: None), patch.object(guard, 'window', lambda: dict(app='mousepad', title='x')), patch.object(guard, 'Kept', lambda folder, names: kept.Kept(TOP / 'work', names)), patch.object(daemon.services, 'wait', lambda *a: None):
    loop.run_until_complete(main())
shutil.rmtree(TOP, ignore_errors=True)
print('takeover:', 'not right: ' + ', '.join(bad) if bad else 'all good', flush=True)
os._exit(bool(bad))
