"""NOCA v0.0.2 with twenty-seven changes, made in subclasses. NOCA's own files stay as they are.

1. DeskOrchestrator._prepare_recovery: recovery replans under the same approval rules instead of asking about every step.
2. DeskOrchestrator._target_state: an approval stays valid while the button it was given for is the same, whatever else moves.
3. DeskClients.request: errors that certainly changed nothing go back to the model as a correction, not as an unknown outcome.
4. DeskClients.request: the page state also says what each field holds now.
5. DeskHooks: the approval function also decides about calls that NOCA's own records call approved.
6. Compaction: history is summed up because of its length only. pictures.py shrinks the screenshots, so their size is no reason.
   The user's answers are added to every summary word for word: a summary that forgets a "no" would undo it.
7. DeskClients.request: characters the keyboard service refuses are replaced before typing. It turned down the whole text with a
   bare RuntimeError, and the model could not guess why.
8. DeskOrchestrator._validate_replacement: requirements the planner adds are dropped. They were copies of the request, some with a
   mistake in them, or a stray ":". NOCA keeps each one for good, so finished work was checked and planned again without end. The
   request, the answers and the hints are in the list word for word anyway.
9. DeskHooks: what guard.py calls forbidden is answered with REFUSED instead of being carried out. Nobody is asked.
10. DeskOrchestrator: after a "no" to giving a web site a text or a file the model is told what the no was about, not only that there was one.
11. HALT: a pause or a stop throws away the answer the model is still thinking about, whoever asked for it, and no tool begins after it.
    NOCA waits for the answer, up to 180 seconds. DeskHooks also says when a tool is at the keyboard or the mouse (DeskClients.hands).
12. DeskOrchestrator: after a pause, a takeover or a hint the plan goes on where it was. What the user did or said is told to the step at
    hand. NOCA would make a new plan, 23 to 40 seconds. A question that was open then is taken back; the model has to look again and
    call again, and then it is asked anew. Commands started in the background are left running over a pause; NOCA cancels them. What was waited for is left running as well, see 23.
13. After an interruption a question to the user is sent back as long as nothing has been looked at: it asked what was on the screen.
14. DeskOrchestrator._configuration: a task goes on after an update of this program. NOCA compares all settings and the whole text of the rules
    with those the task began with. Only another model or another way to give positions makes a yes or a place from before mean something else.
15. DeskHooks: of a long output of a command the model gets the beginning and the end. One output of 170 000 characters stayed in the history for good.
16. DeskHooks: a command that looks at the screen is sent back. The model looked for its own windows for minutes that way.
17. DeskOrchestrator._review_replacement: a plan of more than MOST_STEPS is sent back once, then taken as it is. NOCA's own limit ends the task.
    So is one in which a file name, a quoted text or an address of the user's is spelled differently or missing: every later step and the check at
    the end go by the plan, so a typo in the plan can reach the saved file.
18. DeskHooks: the history holds each screenshot in the size the model gets. The full one is on the disk, zoom_screenshot and inspect_image read it
    there. Every call writes and reads the whole history several times: with sixty full pictures that took seconds and 200 MB.
19. A terminal step can look at the screen once in a while (tools). It had opened a window, was to make sure of it, could not see it, and tried a hundred
    commands to get at a picture. Two calls turned back for that or for our own services, and it is told to end the step.
20. DeskClients: a file name about to be typed that is nearly, but not quite, one the user wrote is sent back once.
21. DeskOrchestrator: after a plain "no" the matter is settled, see refusal.py. The step is told so, the rest is planned without it. When the task is about to end
    the model is shown once what is not done, and then its word counts: the task ends as done with a sentence.
    NOCA took what was left out for a failure and planned again until it ran into its own limits. The daemon
    keeps questions about it from the user. What was planned after the no is judged as always: it needs its evidence, and it can fail.
22. DeskOrchestrator._validate_replacement: a new step that took the name of an old one gets a name of its own. NOCA ended the whole task for it.
23. DeskClients._command: a command that is still running when the user takes over is one in the background from then on, see shells.py. The step waited for it
    after the computer was given back, once for 122 seconds.
24. A desktop step has two tools more, open_window and saved_file, see opening.py.
25. DeskClients.sees_bill: whether to pay is asked with the page on the screen, see bill.py. Otherwise the question goes back once.
26. DeskOrchestrator, DeskHooks: in a task that goes on round after round no step only looks at the desktop, and each step but the last is told where it ends,
    also with the result of every fifth click or key in it. The game was open already, the model played it in “Check desktop”, and the user saw that step for good.
27. A browser step gets computer and computer_action while a box of the page is open, or when a number on the page names two controls (at_the_screen). It was told to use them and
    did not have them, so it could only fail. What they do is asked about as always.
"""
from recognition_zh import ONLY_LOOKS, BEFORE_NAME
import text_zh as zh
import asyncio
from contextlib import suppress
from copy import deepcopy
from dataclasses import replace
from itertools import chain
import hashlib
import json
import re
import sys
import time
from urllib.parse import unquote
from uuid import NAMESPACE_OID, uuid4, uuid5

from pydantic_ai import BinaryContent, ModelRetry, RunUsage, SkipToolExecution, Tool, ToolDenied, ToolReturn
from pydantic_ai.messages import ModelResponse, ToolCallPart, ToolReturnPart

from noca_agent.clients import ServiceClients, ServiceError
from noca_agent import audit, compaction, executor, orchestrator, planner, visual_tools
from noca_agent.interaction import ComputerInteraction
from noca_agent.executor import ExecutionResult, close_unresolved_calls
from noca_agent.orchestrator import Orchestrator, _settle_operations
from noca_agent.profiles import _grid_tool
from noca_agent.store import StoreError

import bill
import dialogs
import guard as watcher
import opening
import pictures
import refusal
from guard import APART, KEYBOARD, SAME_NUMBER, TOGETHER, Run, AT_SCREEN, by_number, coming, line_breaks, plain

LATE = 1             # seconds a web page has for a box after a key on a button, before the same key is pressed again
MOST_OUTPUT = 8000   # characters of a command's output the model gets
MOST_STEPS = 8
MAX_RECOVERIES = 8   # in a row, without a finished step in between; then a person decides
WORDS = ('Additional user instruction: ', 'User message after taking over: ', 'The user declined the last action and said: ', *zh.LEGACY_NOTES)
UNAVAILABLE = 'A target service is unavailable'


def took(what, begun):
    """For guest/tests/gaps.py: where the time goes. Names only, never what was asked or typed."""
    print(f'took: {begun:.2f} {time.monotonic() - begun:.2f} {what}', file=sys.stderr, flush=True)


HALT = asyncio.Event()   # set by the daemon: a person wants the computer, or the task to end


async def unless_halted(self, ctx, *, request_context, handler):
    """Every question to a model: planning, a step, a look at a picture, summing up. Once halted its answer does not count any more, even
    if it is there. pictures.py notices that nobody waits and breaks off the paid request."""
    doing, halted = asyncio.ensure_future(wrapped(self, ctx, request_context=request_context, handler=handler)), asyncio.ensure_future(HALT.wait())
    begun = time.monotonic()
    try:
        await asyncio.wait([doing, halted], return_when=asyncio.FIRST_COMPLETED)
        if HALT.is_set():
            raise executor._Interrupted()
        return doing.result()
    finally:
        took('model', begun)
        halted.cancel()
        if not doing.done():
            doing.cancel()
            await asyncio.wait([doing], timeout=1)
        elif not doing.cancelled():
            doing.exception()   # seen, or asyncio complains about it


wrapped = audit.AuditHooks.wrap_model_request
audit.AuditHooks.wrap_model_request = unless_halted


async def settle(clients, results):
    """Over a pause a command in the background goes on, and its step gets it back. Everywhere else as NOCA has it."""
    if not getattr(clients, 'pausing', False):   # a stop comes with clients of NOCA's own
        return await _settle_operations(clients, results)
    left = [r for r in results if r.operation_ids]
    clients.running.update({r.step_id: list(r.operation_ids) for r in left})
    return [replace(r, operation_ids=[], model_requests=0) for r in left]


orchestrator._settle_operations = settle


class Compaction(executor.ExecutorCompaction):
    said = []   # what the user said during this task, set by the daemon

    def __init__(self, threshold, artifacts, summarize, emit):
        async def with_answers(prefix):
            summary = await summarize(prefix)
            if self.said and isinstance(summary, str) and summary.strip():
                summary += '\n\nWHAT THE USER SAID DURING THIS TASK (word for word, kept by the program, still valid; do not ask again):\n' + '\n'.join('- ' + s for s in self.said)
            return summary
        super().__init__(threshold, artifacts, with_answers, emit, max_image_bytes=100_000_000)


executor.ExecutorCompaction = Compaction


class TextOnly:
    """What compaction.py writes down of the older history, without the pictures: they made up nearly all of it, are on the disk once
    already, and recall_context only ever shows the text."""
    def __getattr__(self, name):
        return getattr(executor.ModelMessagesTypeAdapter, name)

    def dump_json(self, messages):
        def bare(value):
            if isinstance(value, BinaryContent):
                return replace(value, data=b'')
            return [bare(v) for v in value] if isinstance(value, (list, tuple)) else {k: bare(v) for k, v in value.items()} if isinstance(value, dict) else value
        return executor.ModelMessagesTypeAdapter.dump_json([replace(m, parts=[replace(p, content=bare(p.content)) if hasattr(p, 'content') and not isinstance(p.content, str) else p
                                                                              for p in m.parts]) for m in messages])


compaction.ModelMessagesTypeAdapter = TextOnly()


def typeable(text):
    """The same text without what XTest typing refuses: line separators, invisible characters, and spaces other than
    the plain one and the full-width one (computer_service.py)."""
    text = re.sub('\r\n?|[\x0b\x0c\x85\u2028\u2029]', '\n', text)
    return ''.join(c if c.isprintable() or c in '\b\t\n\x1b\u3000' else ' ' if c.isspace() else '' for c in text)


def still_there(observation, index):
    chosen, path = select_artifact(observation, index)
    if pictures.gone(path):
        raise ModelRetry('This screenshot is old and was cleared to save space. Take a new one.')
    return chosen, path


select_artifact, executor.select_artifact, visual_tools.select_artifact = visual_tools.select_artifact, still_there, still_there


class DeskClients(ServiceClients):
    want = None   # daemon pause or stop request, checked between controller transactions
    did = staticmethod(lambda more: None)     # told how many keys and clicks a call was beyond the one it counts for: -1 if nothing was sent
    went = 0          # and how many the call at hand has sent so far
    hands = False     # a tool is at the keyboard or the mouse right now
    pausing = False   # see settle()
    unseen = ()

    # NOCA shows the model the signatures of browser(), terminal() and so on, so those are not overridden here.
    steps = None   # in a task without an end: the names of the step at hand and of the one after it

    def __init__(self, settings, guard, submitted, refused, put_back):
        super().__init__(settings)
        self.guard, self.submitted, self.refused, self.put_back = guard, submitted, refused, put_back
        self.allowed_step = None
        self.typed = set()  # file names sent back once, see mistyped
        self.unseen = []    # not empty: the computer was in other hands, or something went wrong, and nothing has been looked at since. See LOOK_FIRST
        self.running = {}   # step -> commands left running over a pause
        self.guard.grid = self.interaction.coordinate_scale
        self.step = None      # the one being done
        self.unasked = {}     # step -> the question that was sent back and has not come again
        self.bills = []       # steps whose question about paying was sent back once, see sees_bill
        self.noes, self.since, self.forward = (), 0, None

    async def sees_bill(self, question, step=None, back=True):
        """False: it asks whether to pay, and the page is not on the screen. Said once for each step, then the question is shown as it is: the payment may be
        in a program, or the page cannot be read. What the user has said no to already is answered elsewhere."""
        step = step or self.step or ''
        if not bill.pays(question) or any(refusal.same_matter(question, n['about']) for n in self.noes):
            return True
        title = await asyncio.to_thread(bill.shown, question, self.since)
        if title is None:
            if step in self.bills or not back or HALT.is_set():
                return True
            self.bills.append(step)
            self.unasked[step] = question
            return False
        if self.forward and not HALT.is_set() and not (self.want and self.want()):
            await self.forward(title)
        return True

    async def request(self, service, method, route, **options):
        if service == 'computer' and route == '/actions':
            self.went, whole = 0, False
            try:
                result = await self._actions(method, options)
                whole = True
                return result
            finally:
                if self.went > 1 or whole and not self.went:     # broken off without an answer: something may have been sent
                    self.did(self.went - 1)
        if service == 'browser' and route in ('/interaction/click_element', '/interaction/input_text'):
            command = 'click' if route.endswith('click_element') else 'input'
            if command == 'input':
                options['data'] = dict(options['data'], text=line_breaks(options['data']['text']))
            if self.guard.check('browser', dict(options['data'], command=command)):
                self.guard.handing = ''
                return dict(success=False, retry=SEPARATE.format(done=0, next=1, what=ACTION))
            if self.guard.waits:   # a box is open on this page, or the number names two controls
                return dict(success=False, retry=self.guard.waits)
            with dialogs.agreed(self.guard.approved):   # what the page asks then stays open, and OK in it is the second question and the last
                result = await self._send(service, method, route, **options)
            said = str(result.get('result')) if command == 'input' else ''
            if said.startswith('Typing stopped') and LEFT in said:   # Shift+Enter, or the page itself, may have sent it
                return dict(result, success=False, retry=SENT)
            return dict(result, success=False) if said.startswith('Typing stopped') else result
        return await self._send(service, method, route, **options)

    async def _actions(self, method, options):
        data = options['data']
        actions = [dict(a, text=typeable(a['text']) or ' ') if a['action'] == 'type_text' else a for a in plain(data['actions'])]
        state, result = data['state_id'], None
        if by_number(actions):
            return dict(ok=True, data=dict(success=False, retry=BY_NUMBER, completed_actions=0, stopped_at=1))
        for action in actions:
            if (wrong := mistyped(self.guard.task, action.get('text') or '')) and wrong not in self.typed:   # once: it may be meant after all
                self.typed.add(wrong)
                return dict(ok=True, data=dict(success=False, retry=ALMOST.format(typed=wrong[0], meant=wrong[1]), completed_actions=0, stopped_at=1))
        guard = self.guard
        if guard.stale(data):
            return dict(ok=True, data=dict(success=False, retry=OLD_PICTURE, completed_actions=0, stopped_at=1))
        permits = guard.permits.copy()
        history, sent, typed, rowed = [], 0, '', False     # rowed: behind a row of arrow keys the gate is shut already and nothing more goes, see Desk.rest
        guard.leaving, guard.first_break, guard.trusted = (), None, ()
        initial = guard.shots.get(state)
        clicked = False   # in a web page, and nothing typed since
        def interrupted():
            want = self.want and self.want()
            # A key and the Return after it belong together: what little is left is done first, it takes less than a second. A stop is a stop.
            # Taking over or adding a new instruction can revoke an earlier approval.
            return None if want == 'pause' and self.allowed_step is None and history and not part and not rowed and short(actions[i:]) else want

        batches = guard.batches(actions)
        while batch := next(batches, None):
            i, part, group = batch
            text = actions[i].get('text', '')
            typed = typed if part else ''   # what of this action's text is on the screen already

            def stop(reason):
                # This is a completed tool call with a known boundary, not an uncertain service failure.
                progress = f' Action {i+1} already ran through part {part}. Do not repeat that part.' if part else ''
                if typed:
                    progress = TYPED.format(n=len(typed), end=quoted(typed[-20:]), rest=quoted(text[len(typed):][:20]))
                envelope = result or dict(ok=True, data={})
                envelope['data'].update(success=False, retry=reason + progress, completed_actions=i, stopped_at=i+1)
                return envelope

            if not state:
                return stop('No successor state. Observe the screen again before continuing.')
            if history:
                # Even a long requested interval must not hold up a takeover.
                delay = group[0].get('interval_ms', 0) if part and group else 0
                while delay > 0 and not interrupted():
                    await asyncio.sleep(min(delay, 50) / 1000)
                    delay -= 50
                if want := interrupted():
                    return stop(HALTED.format(want=want, done=i, last=f', the last one was {brief(actions[i-1])}' if i else '', next=i+1, left='; '.join(map(brief, actions[i:i+6])) + ' ...' * (len(actions) > i + 6)))
                for action in group:
                    for name in ('target', 'from', 'to'):
                        target = action.get(name) or {}
                        if 'ref' in target:
                            return stop('Element numbers belong to the previous snapshot. Take a new snapshot before continuing.')
                        spot = target.get('point') or target.get('region') or {}
                        if spot.get('space') == 'capture_px' and (not initial or guard.shots.get(state) != initial):
                            return stop('The screenshot geometry changed. Observe the screen again before continuing.')
            separate = SEPARATE.format(done=i, next=i+1, what='only the remaining text' if typed else ACTION)
            # The parts of one text do not count. The longest text a call can hold would stop here after minutes.
            if not group or sent >= 20 or part >= 2000:
                return stop(separate)
            # A page can open a box a moment after the click, and Enter or Space in it is OK. The model has to look first.
            # A button pressed with Enter or Space is one as well. The same key several times is one action, a “+” that is pressed 20 times: what the button brings up shows after the first.
            if clicked and guard.presses(group[0]) and 'chrom' in (await asyncio.to_thread(guard.front)):
                if not part or group[0]['action'] != 'key_press':
                    return stop(separate)
                until = time.monotonic() + LATE * (part == 1)
                while time.monotonic() < until and not guard.boxes_since() and not interrupted():
                    await asyncio.sleep(.05)     # a box that came is seen by the check below
            # The SDK has already converted its grid to screenshot pixels. A permit belongs to one action only.
            # The text preceding a newline may already have been typed. Only the approved Enter is left.
            newline = part and group[0].get('text') == '\n' and not re.search('[\t\x1b]', typed)
            guard.permits = permits.copy() if i == self.allowed_step and (not part or newline) else set()
            leaving = guard.leaving  # a later Tab must not undo an approved file deletion
            # A command can go over several lines. Look at all of it before the first one is typed.
            whole = not part and len(group) == 1 and group[0]['action'] == 'type_text' and await asyncio.to_thread(guard.terminal)
            ask = await asyncio.to_thread(guard.check, 'computer_action', dict(
                state_id=state, actions=[actions[i]] if whole else group, pixels=True, rest=text[len(typed):] + coming(actions[i+1:]) * ('\t' not in text) if text else coming(actions[i:])))
            if want := interrupted():
                guard.handing, guard.leaving = '', leaving
                return stop(HALTED.format(want=want, done=i, last=f', the last one was {brief(actions[i-1])}' if i else '', next=i+1, left='; '.join(map(brief, actions[i:i+6])) + ' ...' * (len(actions) > i + 6)))
            guard.leaving = leaving or guard.leaving
            if ask:
                guard.handing = ''
                return stop(separate)
            if guard.approved:
                permits.clear()
            if guard.refused:
                self.refused('computer_action', guard.refused['label'])
                return stop(REFUSED)
            count = group[0].get('count', 1)
            if count > 1 and guard.web_control():
                group = [dict(group[0], count=1)]
                batches = chain([(i, j, group) for j in range(1, count)], batches)
            elif group[0]['action'] == 'hold_key' and guard.web_control():
                # A held Enter auto-repeats. Approval covers only one activation.
                group = [dict(group[0], action='key_press', presses=1)]
                del group[0]['duration_ms']
            run = [dict(a, presses=1, interval_ms=max(APART, a.get('interval_ms') or 0)) for a in group for _ in range(a.get('presses', 1))] if isinstance(group, Run) else None
            request = dict(data, state_id=state, actions=run or group)
            if 'idempotency_key' in data and (i or part):
                request['idempotency_key'] = uuid5(NAMESPACE_OID, f"{data['idempotency_key']}:{i}:{part}").hex
            if group[0]['action'] in KEYBOARD and guard.boxes_since() and 'chrom' in (await asyncio.to_thread(guard.front)):   # it opened while this was being checked
                guard.handing = ''
                return stop(separate)
            try:
                hands, self.hands = self.hands, 'keys' if run else self.hands     # these can stop after any of them, see Desk.rest
                begun = time.monotonic()
                result = await self._send('computer', method, '/actions', **dict(options, data=request))
            except ModelRetry as error:
                if not history:
                    raise
                return stop(str(error))
            finally:
                self.hands = hands
            reply, rowed = result['data'], rowed or bool(run)
            # Stopped right behind a key, NOCA says “unknown”: but it was pressed, and must not be pressed again. A text counts as one, however many parts it goes in, and so does a double click.
            out = [bool(r['dispatched'] or (r.get('execution') or {}).get('emitted_event_count')) for r in reply['results']]
            self.went += 0 if part and group[0]['action'] == 'click' else sum(a.get('presses', 1) for a, r in zip(run or group, out) if r) if run or group[0] is actions[i] or not text else int(not typed and any(out))
            if history:
                reply['previous_actions'] = list(history)
            failed = next((n for n, r in enumerate(reply['results']) if not r['dispatched'] or r.get('error')), None)
            if text and group[0] is not actions[i]:
                typed += ''.join(a.get('text', '\n' if 'shift' in a.get('keys', ()) else '') for a in group[:failed])
            if run and (reply.get('stop_reason') or failed is not None) and not any(r['dispatched'] and r.get('error') for r in reply['results']):
                names = [a['key'] for a in (actions[i:i+len(group)] if group[0] is actions[i] else actions[i:i+1]) for _ in range(a.get('presses', 1))]
                gone = part * TOGETHER + sum(out)
                left = '; '.join([*names[gone:gone+12], *map(brief, actions[i + (len(group) if group[0] is actions[i] else 1):][:6])])
                part = 0      # these words say it all
                return stop(CUT.format(n=gone, of=len(names), last=f', the last one was {names[gone-1]}' * bool(gone), left=left))
            if reply.get('stop_reason') or failed is not None:
                if not typed or typed == text:
                    return result
                unclear = failed is not None and reply['results'][failed]['dispatched']
                return stop(UNCLEAR if unclear else 'The text was not typed to its end.')
            if box := guard.first_break:
                guard.first_break = None
                await asyncio.sleep(.4)   # a page that sends can take a moment to empty the box
                if not await asyncio.to_thread(guard.new_line, box):
                    where = box.get('title') or box.get('url')
                    what = ('Press Shift+Enter' if guard.english else zh.SHIFT_ENTER) + (f' ({where})' if where and guard.english else f'（{where}）' if where else '')
                    await self._record(what, guard.submission_watch('computer'), begun)
                    return stop(SENT)
                guard.trusted = box['node']
            if any(a['action'] in ('click', 'mouse_up', 'drag') for a in group):
                clicked = 'chrom' in guard.over or guard.web_action
            elif guard.presses(group[0]) and guard.web_control():
                clicked = True
            elif any((a.get('text') or (a.get('content') or {}).get('data') or '').strip() for a in group):
                clicked = False
            # One line per action is enough: a long text has hundreds of parts.
            if part:
                history.pop()
            last = i + len(group) if group[0] is actions[i] else i + 1   # several short actions can go together
            history.append(dict(action=last, part=part+1, transaction=reply['transaction_id']))
            sent += not (part and text)
            state = reply.get('final_successor_state_id')
        return result

    async def where(self, start=None):
        """Tells the guard which folder the terminal stands in. start: a new task begins there, wherever the last one ended."""
        with suppress(ServiceError):   # the command itself will report what is wrong
            said = await self._request('terminal', 'POST' if start else 'GET', '/command/working-directory', **dict(params=dict(path=str(start))) if start else {})
            self.guard.place = said.get('working_directory') or self.guard.place

    async def _record(self, what, watch, begun):
        """One record, before the next action. A second, uncertain entry would leave the host trusting the first."""
        if not watch or what.endswith((dialogs.UNCERTAIN, dialogs.UNCERTAIN_EN)):
            return self.submitted(what)
        until = time.monotonic() + dialogs.AFTER_SUBMIT
        try:
            while True:
                if watch.last_doubt >= begun:
                    return self.submitted(what + (dialogs.UNCERTAIN_EN if self.guard.english else dialogs.UNCERTAIN))
                if watch.disconnected >= begun or not watch.ready.is_set() or HALT.is_set() or self.want and self.want():
                    return self.submitted(what + (dialogs.INTERRUPTED_EN if self.guard.english else dialogs.INTERRUPTED))
                if (left := until - time.monotonic()) <= 0:
                    return self.submitted(what)
                await asyncio.sleep(min(.05, left))
        except asyncio.CancelledError:
            self.submitted(what + (dialogs.INTERRUPTED_EN if self.guard.english else dialogs.INTERRUPTED))
            raise

    async def _send(self, service, method, route, **options):
        acts = options.get('mutating') and route in ('/interaction/click_element', '/interaction/input_text', '/actions', '/command/execute', '/command/execute-async')
        watch = self.guard.submission_watch(service) if acts else None
        begun = time.monotonic()
        try:
            result = await self._request(service, method, route, **options)
        except ModelRetry:
            raise          # certainly nothing happened
        except BaseException:
            if acts and self.guard.handing:
                what, self.guard.handing = self.guard.handing, ''
                if watch:
                    if watch.last_doubt >= begun or self.guard.boxes_since():
                        what += dialogs.UNCERTAIN_EN if self.guard.english else dialogs.UNCERTAIN
                    else:
                        what += dialogs.INTERRUPTED_EN if self.guard.english else dialogs.INTERRUPTED
                self.submitted(what)   # it may have gone through: better reported than not
            raise
        if acts:
            what = self.guard.carried_out()
            said = str(result.get('result') or '') if service == 'browser' else ''
            if not what and route == '/interaction/input_text' and said.startswith('Typing stopped') and LEFT in said:
                where = self.guard.browser.recent.split('#')[0].split('?')[0]
                what = ('Type several lines in a web form' if self.guard.english else zh.TYPE_LINES) + (f' ({where})' if where and self.guard.english else f'（{where}）' if where else '')
            if what and service == 'computer':
                what = dialogs.on_screen(what, self.guard.boxes_since(), self.guard.english)
            elif what and service == 'browser':
                what = dialogs.handed(what, said, self.guard.english)
            if what:
                await self._record(what, watch, begun)
        return result

    async def _request(self, service, method, route, **options):
        begun = time.monotonic()
        # Navigation can fail after the tab changes. An in-page search keeps the same tab ID.
        if service == 'browser' and route.startswith('/navigation/') and route != '/navigation/scroll_to_text':
            self.guard.browser.target = self.guard.browser.recent = ''
        try:
            try:
                if service == 'terminal' and route == '/command/execute':
                    result = await self._command(super().request(service, method, route, **options), options['data']['command'])
                else:
                    result = await super().request(service, method, route, **options)
                    if service == 'terminal' and method == 'GET' and route.startswith('/operation/') and len(route) > 11:
                        result = await self._patient(route, result, super().request)
            finally:
                took(f'{service} {"/".join(route.split("/")[:4])}', begun)
        except ServiceError as error:
            if service == 'terminal' and route.startswith('/operation/') and error.code == 'service_http_404':
                # The service was restarted and its shell with it: the command is over, its outcome unknown.
                lost = unquote(route.rsplit('/', 1)[1])
                self.operation_ids.discard(lost)
                return dict(status='failed', operation_id=lost, result=dict(
                    success=False, return_code=-1, output='The terminal service was restarted; the outcome of this command is unknown.'))
            if service != 'browser' or route.startswith('/session/'):
                raise
            raise await self._browser_error(route, error) from None
        if service == 'browser' and route in ('/state/get_current_state', '/state/get_page_content'):
            page = result.get('result')
            if isinstance(page, dict):
                self.guard.browser.target = page.pop('_desk_target', '') or page.get('current_target_id') or ''
                if route == '/state/get_page_content' and 'content' in page:
                    result['result'] = page = page['content']
            self.guard.listed = str(page.get('interactive_elements') or '') if isinstance(page, dict) else str(page or '')
        if service == 'browser' and route == '/state/get_current_state':
            if isinstance(page, dict):
                self.guard.browser.recent, self.guard.page = page.get('url') or '', (page.get('interactive_elements') or '').replace('|SHADOW(open)|', '')
                page['interactive_elements'] = await asyncio.to_thread(self._with_values, self.guard.page)
        elif service == 'computer':
            self._remember(result.get('data'))
        return result

    async def _command(self, asked, command):
        """Waits for a command, but no longer than a second into a takeover. Then it goes on by itself as one in the background, and the step can begin
        with something else as soon as the computer is given back."""
        waiting, since = asyncio.ensure_future(asked), None
        try:
            while not (await asyncio.wait([waiting], timeout=.2))[0]:
                since = since or time.monotonic() if self.want and self.want() == 'pause' else None
                if since and time.monotonic() > since + 1:
                    since = time.monotonic()
                    with suppress(ServiceError):   # then it is waited for as before
                        rows = (await super().request('terminal', 'GET', '/operation/')).get('operations') or {}
                        found = [i for i, row in rows.items() if row['status'] == 'running' and row['command'] == command]
                        # Asking for it by name keeps its result. If it ended just now the answer is on its way.
                        if found and (await super().request('terminal', 'GET', '/operation/' + found[-1])).get('status') == 'running':
                            self.operation_ids.add(found[-1])
                            return dict(status='running', operation_id=found[-1], note=STILL.format(found[-1]))
            return waiting.result()
        finally:
            waiting.cancel()

    async def _patient(self, route, result, ask):
        """The first look at a running command answers at once. Whoever looks again right after it has nothing else to do, and waits up to twenty seconds."""
        begun, again = time.monotonic(), getattr(self, 'looked', None) == route
        while again and result.get('status') == 'running' and time.monotonic() < begun + 20 and not HALT.is_set() and not (self.want and self.want()):
            await asyncio.sleep(.5)
            result = await ask('terminal', 'GET', route)
        self.looked = route if result.get('status') == 'running' else None
        return result

    async def adopt(self):
        """After a restart of the daemon: go on in the browser session that is still open. A second one next to it would
        fight with it over the same tabs, which slows every call down and can hang."""
        try:
            rows = (await super().request('browser', 'GET', '/session/list'))['sessions']
        except (ServiceError, KeyError):
            return
        if rows and not self.browser_session_id:
            self.browser_session_id = rows[-1]['session_id']

    def _with_values(self, text):
        """The browser service lists fields without what is typed in them, so a model could not tell from the text what a person
        or it itself has already filled in."""
        fields = re.compile(r'\[(\d+)\]<(?:input|textarea|select)\b[^>]*?(?=\s*/?>)')
        try:
            values = self.guard.browser.values([int(m[1]) for m in fields.finditer(text)][:80])
        except Exception:   # a page that is just loading; the screenshot still shows the fields
            return text
        return fields.sub(lambda m: m[0] + (f' current_value={json.dumps(values[int(m[1])][:500], ensure_ascii=False)}' if int(m[1]) in values else ''), text)

    async def _browser_error(self, route, error):
        """What a failed browser call means. Refused clicks and navigations were not carried out."""
        if error.code not in ('service_http_404', 'service_http_422', 'service_http_500'):
            return error
        try:
            known = [s['session_id'] for s in (await super().request('browser', 'GET', '/session/list'))['sessions']]
        except (ServiceError, KeyError):
            return error
        if self.browser_session_id not in known:
            self.browser_session_id = None
            return ModelRetry('The browser service was restarted and this call was not carried out. Pages may have been closed. '
                              'Read the browser state again before acting.')
        if error.code == 'service_http_404':
            return ModelRetry('There is no element with this number any more, nothing was done. Read the browser state again and use a current number.')
        if self.want and self.want():     # kept from the keys half way, see hands.py
            return ModelRetry('This was broken off because the user took over the computer. Perhaps a part of it was done, perhaps nothing. Read the browser state and go on from what is there.')
        if error.code == 'service_http_422' or route.startswith('/navigation/'):
            return ModelRetry('The browser could not do this (wrong address, text not found, or page not reachable). Read the browser state and try another way.')
        return error

    def _remember(self, value):
        if isinstance(value, list):
            for item in value:
                self._remember(item)
        elif isinstance(value, dict):
            if isinstance(value.get('header'), dict):
                self.guard.saw(value)
            elif value.get('state_id') and isinstance(value.get('visual'), dict):
                self.guard.saw({**value['visual'], 'header': value})
            for item in value.values():
                self._remember(item)


SEPARATE = ('Completed {done} actions in this call. Stopped at action {next}; no later actions ran. '
            'Focus or the page may have changed, so this action needs a fresh check. '
            'Inspect the current state and send {what} in a separate call. Do not repeat completed actions.')
ACTION = 'just this action'

BY_NUMBER = ('Nothing was carried out. Pressing an element by its ref is switched off here: a program that opens a dialog this way freezes. '
             'Take a screenshot with computer and click the element at its place on the screen. For an entry of a menu, open the menu with a click first. '
             'By ref only focus, set_text and set_value work.')

ALMOST = ('Nothing was carried out. You were about to type the file name {typed}, and the user wrote {meant}. Type it exactly as the user wrote it. If you do mean the other name, '
          'send the same call again.')
NO_SCREEN = ('Nothing was carried out. No command can see windows or the screen. If you have to know whether a window is there, call the tool computer once: it gives you a '
             'picture. Nothing has to be shown either: the system opens the folder for the user at the end. What your commands printed is proof enough. If the work of this step is done, end it now.')
ENOUGH = ' This is the second time in a row. Do not try it a third time. If other work of this step is left, go on with that. Otherwise the step ends here: call terminate now, and if the command that this step was for ran, it is completed.'
TOO_MANY = (f'use at most {MOST_STEPS} steps. The same action many times over is one step that holds all of them. If the user said which parts there are, plan exactly those.')
MISSPELLED = ('the user wrote these, and no step has them exactly as written: {}. Copy names, titles, numbers and addresses character by character into the steps they belong to, '
              'even if they look like a mistake. The first characters of a file name shown here may be ordinary words of the sentence that do not belong to it: leave those out.')
NEXT = ('This task goes on round after round, and the user watches which step it is in. Look once at what is there now. This step is over as soon as “{0}” can begin, '
        'also when the first look shows that it can, because what it needs was open already. Then call terminate at once and do nothing of “{0}” in here: that step goes on from the very same screen.')
STILL_HERE = 'You are still in “{0}”. If “{1}” can begin now, call terminate now and leave everything open: the moves of “{1}” belong to that step.'
QUOTED = re.compile(r'“([^“”\n]{1,40})”|"([^"\n]{1,40})"|「([^「」\n]{1,40})」|『([^『』\n]{1,40})』')
ADDRESS = re.compile(r'''(?i:https?)://[^\s“”"'，。；、！？（）()<>「」『』《》\u4e00-\u9fff]+''')
NAMED = re.compile(r'''[^\s/\\，。；：、！？,;:!?（）()“”"'‘’「」『』《》<>|]{0,200}[^\s/\\，。；：、！？,;:!?（）()“”"'‘’「」『』《》<>|.]\.[A-Za-z][A-Za-z0-9]{0,4}(?![A-Za-z0-9])''')


def misspelled(task, steps):
    """What the user wrote that has to be the same to the letter, and is not in the steps."""
    words = [next(filter(None, m.groups())) for m in QUOTED.finditer(task)]
    links = [m[0].rstrip('.,;/') for m in ADDRESS.finditer(task)]
    missing = [w for w in words if w.strip() and w not in steps] + [w for w in links if w.lower() not in steps.lower()]
    for name in NAMED.findall(ADDRESS.sub(' ', task)):
        # Where a name begins is not certain. Whatever follows one of these words may be all of it.
        # Require the same filename boundary in the plan.
        rests = [name[m.end():] for m in BEFORE_NAME.finditer(name)]
        if name not in steps and not any(re.search(r'(?:^|[^\w.-]|' + BEFORE_NAME.pattern + ')' + re.escape(rest), steps) for rest in rests if rest.rpartition('.')[0]):
            missing.append(name)
    return list(dict.fromkeys(missing))


def apart(a, b):
    """How many letters have to change to get from one to the other."""
    row = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        last, row[0] = row[0], i
        for j, y in enumerate(b, 1):
            last, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, last + (x != y))
    return row[-1]


def mistyped(task, text):
    """(typed, meant) for a file name in the text that is almost one the user gave. Numbered ones, a2.txt beside a1.txt, are names of their own."""
    given = {n for name in NAMED.findall(ADDRESS.sub(' ', task or '')) for n in (name, *(name[m.end():] for m in BEFORE_NAME.finditer(name))) if len(n.rpartition('.')[0]) > 1 + (n != name)}
    bare = lambda name: re.sub(r'\d', '', name)
    for name in NAMED.findall(text):
        if len(name.rpartition('.')[0]) > 1 and name not in task and (meant := min(given, key=lambda n: apart(n, name), default=None)) and apart(meant, name) <= 1 + (len(meant.rpartition('.')[0]) > 3) and bare(meant) != bare(name):
            return name, meant


def smaller(part):
    if not isinstance(part, BinaryContent) or not part.is_image:
        return part
    made = pictures.resized(part.data)
    return BinaryContent(data=made, media_type='image/png') if made else part


def shorter(value):
    if isinstance(value, dict):
        return {k: shorter(v) for k, v in value.items()}
    if not isinstance(value, str) or len(value) <= MOST_OUTPUT:
        return value
    half = MOST_OUTPUT // 2
    return value[:half] + f'\n[... {len(value) - 2 * half} characters left out here. To see a part of them, ask for just that part with grep, head, tail or sed -n ...]\n' + value[-half:]


OLD_PICTURE = ('Nothing was carried out. This state_id belongs to no screenshot that is known here: it is too old, or it was not copied exactly. '
               'Take a new screenshot with computer and use its state_id and the places in it.')

TYPED = (' The first {n} characters of this text are typed already, up to and including {end}. Do not type them again. '
         'Only the remaining text is left, it starts with {rest}.')
UNCLEAR = 'Typing failed on the way. A part of the remaining text may be there as well, so look at the screen before you go on.'

SENT = ('Shift+Enter did not start a new line in this box. What was typed before it may have been sent already: look at the screen first. '
        'If it was sent, the user did not allow that: tell them in your conclusion what went out and where. '
        'Do not press Shift+Enter here again and do not type line breaks. Put the rest in another way, for example write it in Mousepad, '
        'copy it there with ctrl+a and ctrl+c, and paste it here with ctrl+v.')

STILL = ('The user took over the computer while this command was running. It was not stopped and is still running by itself. Never start it again. Its id is {0}: '
         'terminal with command "operation" and this operation_id says whether it is over, and gives its output then. The computer is yours again now. Look at the screen first, '
         'then go on with what does not need this command. Other commands can be run meanwhile, they get a shell of their own, without the variables set before. If something needs its '
         'result, or the same files, wait for it first. The step can end once it is over.')

LEFT = 'the box is empty now'   # browser_service.py says this when a text of several lines went away while it was typed

NOT_THERE = dict(fill=('The user did not agree to put this text on that web site, and nothing was typed there. Keep it on this computer and do it in another way. '
             'Do not try the same with another web site. If it cannot be done without, say in your conclusion where it is stuck.'),
                 upload=('The user did not agree to hand a file to that web site, and it did not get one. Close the window for choosing a file with the Escape key. '
                         'Do the work on this computer in another way, not with another web site. If it cannot be done without, say in your conclusion where it is stuck.'))


def results(approvals):
    """NOCA hands over plain yes and no, and the SDK makes "The tool call was denied." of a no."""
    return executor_results(approvals={call: True if yes else ToolDenied(results.reason or ToolDenied().message) for call, yes in approvals.items()})


executor_results, results.reason, executor.DeferredToolResults = executor.DeferredToolResults, '', results


# Said this exactly because with the bare numbers the model often pressed Return once more when it went on: an empty line.
CUT = 'Of these {of} keys {n} were pressed{last}, then it was stopped. Not done: {left}. When you go on, look first; do not press again what was pressed.'
HALTED = 'The user requested a {want}. Completed {done} actions{last}. Stopped before action {next}. Not done: {left}. When you go on, look first; if it is as you left it, begin with action {next} and do not repeat any before it.'


def short(actions):
    return len(actions) <= 3 and all(a['action'] in ('key_press', 'hotkey', 'click') and a.get('presses', 1) <= 3 for a in actions)


def brief(action):
    what = action.get('text') or '+'.join(action.get('keys') or ()) or action.get('key') or ''
    return action['action'] + (f' {quoted(what[:20])}' if what else '')


def quoted(text):
    return json.dumps(text, ensure_ascii=False)


REFUSED = ('Refused, nothing was carried out. Commands may not touch the programs that control this computer, their addresses, keys and records, '
           'read or debug the memory of other processes, or drive the mouse, the keyboard or the browser. No one can allow it, so do not ask and do not '
           'try a variant. To click or type use computer_action, for web pages the browser tool. Otherwise go on with the task in another way.')

PUT_BACK = ('These files belong to the user. They were gone after this and have been put back: {}. If the task does not need them deleted or moved, leave them. '
            'If it does, run one rm command of its own that writes out their exact names; the user is then asked.')


LOOKS = {'state', 'content', 'navigate', 'new_tab', 'switch_tab', 'close_tab', 'back', 'refresh', 'dropdown_options', 'download_status', 'download_progress', 'downloads',
         'clipboard_read', 'clipboard_clear', 'init', 'cleanup'}   # of the browser: no key and no click


SEES = {'computer', 'open_window', 'computer_action', 'accessibility', 'browser', 'terminal'}
LOOK_FIRST = ('The user was not asked. This was going on when it was interrupted, and nothing has been looked at since. What is on the screen, in a window, on a page or in a '
              'folder, and how far the work has got, you see for yourself: {}. Ask only what only the user can know or decide.')
TWICE = 3   # then the question goes through: better a poor question than none at all


OPENS = re.compile(r'(?:^|[;&|(\n])\s*(?:(?:setsid(?:\s+-\w+)*|nohup|env|\w+=\S*)\s+)*(?:/usr/bin/)?(?:mousepad|thunar|chromium|(?:libreoffice|soffice)(?=[^;&|\n]*\s--(?:writer|calc)\b))(?![\w.-])(?![^;&|\n]*\s--(?:headless|version|help)\b)')
OPENED = 'The window comes up by itself within a few seconds, and the next step looks at it. If this step was only to open it, the step is done: end it now, do not wait for the window and do not look for it.'


def at_the_screen(ctx, tool_def):
    """For a browser step: the screen as well, but only while there is something the browser tools cannot do. A box is open, or one of their answers has sent the model there and it
    has not clicked since. A call that waits for the user counts too: the step begins anew with the answer. Read from the history, which outlives a restart."""
    messages, clicked, looked = ctx.messages, False, False
    if dialogs.watching(watcher.CDP).open():
        return tool_def
    if any(isinstance(p, ToolCallPart) and p.tool_name in ('computer', 'computer_action') for p in next((m for m in reversed(messages) if isinstance(m, ModelResponse)), ModelResponse(parts=[])).parts):
        return tool_def      # its answer may be all there is since
    for message in reversed(messages):
        for part in reversed(message.parts):
            if not isinstance(part, ToolReturnPart):
                continue
            if part.tool_name == 'browser':
                said = str(part.content)
                if dialogs.ON_SCREEN in said and (not looked or dialogs.CANCELLED in said or SAME_NUMBER in said):
                    return None if clicked else tool_def
                looked = True
            elif part.tool_name == 'computer_action':
                clicked = clicked or looked
    return None


def tools(profile, clients, workspace):
    made = profile_tools(profile, clients, workspace)
    if profile == 'browser_use':
        for tool in (clients.interaction.computer, clients.interaction.computer_action):
            made.append(Tool(_grid_tool(tool, clients.interaction.coordinate_scale) if clients.interaction.coordinate_scale else tool, prepare=at_the_screen))
    if profile == 'terminal_use':
        async def computer() -> dict:
            """One picture of the whole desktop, to see whether a window is there. Only when this step cannot end without knowing it: what a
            command did is in its output, and the next step looks for itself. Nothing can be clicked or typed from a terminal step."""
            return await clients.interaction.computer()
        made.append(computer)
    if profile == 'computer_use':
        async def open_window(what: str) -> dict:
            """Opens a program, a file, a folder or a web page on the desktop, waits until its window is there, and gives back its title and a fresh screenshot with a state_id
            to go on from. what: writer, calc, editor (Mousepad, plain text), files, browser or settings for a new empty window; or a path such as /home/user/work/a.docx; or a
            web address. Always use this to open something: never a menu, an icon, or a command typed into a terminal window."""
            try:
                said = await opening.show(what, lambda: not HALT.is_set() and not (clients.want and clients.want()))
            except opening.No as no:
                raise ModelRetry(str(no)) from None
            return dict(await clients.interaction.computer(), **said)

        async def saved_file(path: str) -> dict:
            """What is in a file on the target now, read from the disk: text, paragraphs, cells; for a folder the names in it. Use this to check what you saved. Nothing
            shows on the screen, no terminal is needed."""
            try:
                return await opening.saved(path)
            except opening.No as no:
                raise ModelRetry(str(no)) from None
        made += [open_window, saved_file]
    return made


profile_tools, executor.profile_tools = executor.profile_tools, tools
executor._READ_ONLY_TOOLS |= {'open_window', 'saved_file'}   # if one fails there is nothing to clear up: it can simply be tried again


def same_units(history, step_id, profile, *, coordinate_scale=None):
    """The executor notes the units of a click only in a desktop step, the orchestrator expected them in every step: a yes to a click in a browser step would have ended the task."""
    return pending_approvals(history, step_id, profile, coordinate_scale=coordinate_scale if profile == 'computer_use' else None)


pending_approvals, orchestrator.pending_approvals = orchestrator.pending_approvals, same_units


def restore_geometry(self, observations):
    """The picture that came with a window counts like any other."""
    return restored(self, [replace(o, tool='computer') if o.tool == 'open_window' else o for o in observations])


restored, ComputerInteraction.restore_geometry = ComputerInteraction.restore_geometry, restore_geometry


class DeskHooks(executor._RunHooks):
    moves = 0      # clicks and keys in this step

    def enough(self, tool):
        """Words for a call turned back. From the second one on with nothing done in between: go on with other work, or end the step."""
        self.turned = getattr(self, 'turned', 0) + 1
        return ENOUGH * (self.turned > 1 and tool in ('terminal', 'task_command', 'local_command'))

    async def before_output_validate(self, ctx, *, output_context, output):
        unseen = self.clients.unseen
        if output_context.tool_call is not None and output_context.tool_call.tool_name == 'ask_user' and 0 < len(unseen) < TWICE:
            unseen.append('asked')
            raise ModelRetry(LOOK_FIRST.format('take a screenshot, read the page state or list the folder now'))
        # NOCA lets a question be sent back once in a run, the second time the step fails. Then it is better to show it.
        if output_context.tool_call is not None and output_context.tool_call.tool_name == 'ask_user':
            asked = output
            with suppress(ValueError):
                asked = json.loads(output) if isinstance(output, str) else output
            question = asked.get('question') if isinstance(asked, dict) else None
            self.clients.unasked.pop(self.clients.step or '', None)
            if isinstance(question, str) and not await self.clients.sees_bill(question, back=not ctx.retries.get('ask_user')):
                raise ModelRetry(bill.FIRST.format(bill.STEP))
        # The step ends itself instead of asking again: once it is told that nobody has been asked.
        if output_context.tool_call is not None and output_context.tool_call.tool_name == 'terminate' and not ctx.retries.get('terminate') and not HALT.is_set():
            if question := self.clients.unasked.pop(self.clients.step or '', None):
                raise ModelRetry(bill.UNASKED.format(question))
        return await super().before_output_validate(ctx, output_context=output_context, output=output)

    def check_cancel(self):
        super().check_cancel()   # NOCA hears of a pause up to a tenth of a second later
        if HALT.is_set():
            raise executor._Interrupted()

    async def wrap_tool_execute(self, ctx, *, call, tool_def, args, handler):
        begun = time.monotonic()
        try:
            return await super().wrap_tool_execute(ctx, call=call, tool_def=tool_def, args=args, handler=handler)
        finally:
            self.clients.hands = False
            took(f'tool {call.tool_name}', begun)

    async def after_tool_validate(self, ctx, *, call, tool_def, args):
        """NOCA does not ask the approval function about calls its records call approved. We do, at the last moment: it knows
        what a person really allowed."""
        if ctx.tool_call_approved and self.approval_required(call.tool_name, deepcopy(args)):
            raise ModelRetry('This was not carried out: the approval does not cover what is there now. Look at the current state, and call the tool again if it is still needed.')
        args = await super().after_tool_validate(ctx, call=call, tool_def=tool_def, args=args)
        # The user saw the first question only, even if NOCA marked several siblings approved.
        if self.clients.guard.approved and not getattr(self, 'approved', None):
            self.approved = (call.tool_call_id, *self.clients.guard.approved)
        return args

    async def before_tool_execute(self, ctx, *, call, tool_def, args):
        self.check_cancel()
        guard = self.clients.guard
        if not self.approval_pending:
            guard.permits.clear()
            self.clients.allowed_step = None
            if getattr(self, 'approved', None) and self.approved[0] == call.tool_call_id:
                _, self.clients.allowed_step, key = self.approved
                guard.permits.add(key)
                self.approved = None
            # The SDK validates all calls before executing the first. Rebuild this call's records, not a sibling's.
            at_controller = call.tool_name == 'computer_action' or (call.tool_name == 'browser' and args.get('command') in ('click', 'input'))
            if not at_controller:
                if call.tool_name == 'terminal':
                    await self.clients.where()   # a command in the background may have moved it since the last answer
                if guard.check(call.tool_name, args):
                    raise SkipToolExecution(dict(success=False, retry=SEPARATE.format(done=0, next=1, what=ACTION)))
                if guard.refused:
                    self.clients.refused(call.tool_name, guard.refused['label'])
                    raise SkipToolExecution(dict(success=False, refused=REFUSED + self.enough(call.tool_name)))
                if guard.waits:
                    raise SkipToolExecution(dict(success=False, retry=guard.waits))
                if call.tool_name == 'terminal' and args.get('command') in ('run', 'run_async') and AT_SCREEN.search(args.get('shell_command') or ''):
                    raise SkipToolExecution(dict(success=False, retry=NO_SCREEN + self.enough(call.tool_name)))
        if not self.approval_pending:
            self.back = getattr(self, 'back', []) + await asyncio.to_thread(guard.put_back)   # something left running may have deleted meanwhile
            await asyncio.to_thread(guard.take)
        # Said before the last look at HALT, and nothing waits in between: whoever halts sees either this or no tool.
        self.clients.hands = call.tool_name == 'computer_action' or call.tool_name == 'browser' and args.get('command') not in LOOKS
        return await super().before_tool_execute(ctx, call=call, tool_def=tool_def, args=args)

    async def after_tool_execute(self, ctx, *, call, tool_def, args, result):
        guard = self.clients.guard
        if call.tool_name in SEES and self.clients.unseen and not HALT.is_set():   # what began before the pause has not seen what is there now
            self.clients.unseen.clear()
        if call.tool_name == 'terminal' and isinstance(result, dict) and result.get('working_directory'):
            guard.place = result['working_directory']
        if call.tool_name == 'terminal' and args.get('command') == 'run' and isinstance(result, dict) and result.get('status') == 'running':
            self.operation_ids.add(result['operation_id'])
        if call.tool_name in ('terminal', 'task_command', 'local_command'):
            result = shorter(result)
            if isinstance(result, dict) and result.get('success') is True:
                self.turned = 0
            if isinstance(result, dict) and result.get('return_code') in (0, None) and result.get('status') != 'running' and OPENS.search(args.get('shell_command') or args.get('command') or ''):
                result = dict(result, note=OPENED)
        if self.clients.steps and isinstance(result, dict) and (call.tool_name == 'computer_action' or call.tool_name == 'browser' and args.get('command') not in LOOKS):
            self.moves += 1
            if self.moves % 5 == 0:
                result = dict(result, step=STILL_HERE.format(*self.clients.steps))
        leaving, guard.leaving = guard.leaving, ()
        back = await asyncio.to_thread(guard.put_back, leaving)
        self.back = [*dict.fromkeys(getattr(self, 'back', []) + back)]
        if self.back and isinstance(result, dict):   # a picture has no room for words, then the next answer says it
            self.clients.put_back(self.back)
            result, self.back = dict(result, user_files=PUT_BACK.format('、'.join(self.back))), []
        result = await super().after_tool_execute(ctx, call=call, tool_def=tool_def, args=args, result=result)
        if isinstance(result, ToolReturn) and isinstance(result.content, list) and self.clients.interaction.coordinate_scale:   # in thousandths: any size will do
            result = replace(result, content=[await asyncio.to_thread(smaller, part) for part in result.content])
        return result


executor._RunHooks = DeskHooks


def only_said(result):
    """Whether all that the step did was to say it is completed, and NOCA did not take that. One that tried anything else, or says it failed, has failed.
    Reading the record of another step, or asking once more about what is settled, is no try."""
    idle = executor.NON_EVIDENCE_TOOLS
    if result.error != 'tool_retries_exhausted' or any(o.tool not in idle for o in result.observations) or result.uncertain_call_id or result.operation_ids:
        return False
    calls = [p for m in result.history if isinstance(m, ModelResponse) for p in m.parts if isinstance(p, ToolCallPart) and p.tool_name not in {*idle, 'ask_user'}]
    try:
        return bool(calls) and all(p.tool_name == 'terminate' and p.args_as_dict().get('status') == 'completed' for p in calls)
    except ValueError:      # not even JSON
        return False


def completion_errors(assessment, requirements, active):
    """After a no the check at the end is read with more goodwill, without one it is NOCA's. Then:
    - steps finished before the plan was changed can be cited. They are missing from the plan because it was to list only what is left;
    - one requirement judged in several rows is one: the evidence of all, the worst status;
    - one valid citation is enough, others that are not known do no harm;
    - what was refused has left no trace that could be cited. A requirement whose reason speaks of the no needs none, but once any other step has done
      something not all of them can be let off. A step that ended with nothing done, because of the no, has nothing to cite."""
    noes = completion_errors.noes
    if not noes:
        return noca_errors(assessment, requirements, active)
    valid = orchestrator.eligible_evidence({**completion_errors.results(), **active})
    cited = lambda row: any(e.observation_id in valid.get(e.step_id, ()) for e in row.evidence)
    rows, found = {}, set()
    for row in assessment.requirements:
        rows.setdefault(row.requirement_id, []).append(row)
    if set(rows) != {f'r{i + 1}' for i in range(len(requirements))}:
        found.add('requirement_coverage')
    if any(r.status != 'satisfied' for r in assessment.requirements):
        found.add('unmet_requirement')
    bare = [same for same in rows.values() if not any(map(cited, same))]
    ended = [i for i, r in active.items() if r is not None and r.status == 'completed' and i not in refusal.refused_steps(noes)]
    if ended and (len(bare) < len(rows) or not any(valid.get(i) for i in ended)):
        bare = [same for same in bare if not all(refusal.REFUSED.search(r.reason) for r in same)]
    if ended:
        found |= {'unsupported_evidence' if any(r.evidence for r in same) else 'missing_evidence' for same in bare}
    return sorted(found)


noca_errors, orchestrator.completion_errors, completion_errors.noes, completion_errors.results = orchestrator.completion_errors, completion_errors, (), dict


# What daemon.py and src/backend/real/real.ts put behind the task. A site the user said no to may be named there. sites_test.py compares the wording.
# Keep the user request separate from file lists and context supplied by the backend.
ADDED = re.compile(r'^(?:Files supplied by the user in |Revision request\. Original task:|'
                   r'The app added the following context\. These are not the user’s words:|'
                   r'Earlier user messages for context:|User added:|Previous submission failed review:|' + zh.LEGACY_CONTEXT + ')', re.M)


GOES_ON = 'This step was interrupted and goes on now. Do not start it over: your own history shows what is done already.'
MEANWHILE = ('Meanwhile the user used this computer or said something:\n{}\nBefore you act, look at the screen or the page as it is now: positions and element numbers '
             'from before are out of date, and something may have been changed, closed or finished. Keep what the user changed. Then go on with this step from there. '
             'If it makes the rest of the plan wrong, end this step as failed and say why, then a new plan is made.')


def name(step):
    """What the user sees of a step, see rules.txt."""
    return re.split('[：:\n]', step.description or '', maxsplit=1)[0].strip()[:40]


class DeskOrchestrator(Orchestrator):
    notes = noes = ()
    steady = False # Only the host can request a repeating task.
    sent_back = False
    names = ''     # the user's words in which names are looked for
    told = False   # the notes are in the request that is on its way

    def __init__(self, *args, guard, watch, given, notes=None, noes=None, steady=False, english=False, **options):
        super().__init__(*args, approval_required=guard.check, unattended=True, **options)
        self.english = english
        self.guard, self.watch, self.given, self.steady = guard, watch, given, steady
        self.noes = [] if noes is None else noes      # the daemon's list as well: what the user said a plain no to
        self.notes = [] if notes is None else notes   # the daemon's own list: emptied once the model has read them

    async def run(self, task_id, query, mode):
        said, added = (*ADDED.split(query, maxsplit=1), '')[:2]
        # From boss.ts: the user said several things at once. When their words for this one could not be cut out, the text is the whole sentence, and
        # the names of the other things, which other computers do, must not be asked for here.
        multiple = 'The user gave ' in added or zh.LEGACY_MULTIPLE in added
        part = 'The text above is part of one user message' in added or zh.LEGACY_PART in added
        self.names = '' if multiple and not part else said
        self.guard.task = said   # after a restart it is empty: then the sites it names are asked about as well
        return await super().run(task_id, query, mode)

    # ---- after a pause --------------------------------------------------------------------------
    def _configuration(self):
        return hashlib.sha256(json.dumps([self.settings.models['default'].model, self.settings.compatibility_for('computer_use').coordinate_scale]).encode()).hexdigest()

    async def resume(self, task_id):
        if self.notes:
            self._take_back(task_id)
        return await super().resume(task_id)

    def _take_back(self, task_id):
        """What was asked before the user took over is not asked any more, and a yes from before does not count any more."""
        with self.store.runner(task_id, recover=True) as token:
            state = self.store.read_task(task_id)
            open_ = {r['id'] for r in state['requests'] if r['kind'] == 'input' and (
                r['status'] == 'pending' or r['status'] == 'answered' and r['payload'].get('approvals') and r['response'].get('decision') == 'approve')}
            if not open_ or state['status'] == 'interrupted':   # recovery takes them back itself
                return
            results = []
            for step in state['steps']:
                result = self.store.latest_result(task_id, step['step_id'])
                if result.human_request and result.human_request.request_id in open_:
                    history = list(result.history)
                    close_unresolved_calls(history, result.step_id, result.profile)
                    results.append(replace(result, status='interrupted', error='execution_interrupted', history=history, human_request=None, model_requests=0))
            self.store.save_progress(task_id, token, expected_revision=state['revision'], status='paused', reason='taken_back', results=results,
                                     superseded_requests=sorted(open_), account_requests=False)

    async def _loop(self, query, mode):
        self.asked_for = query
        self.requirements += [n for n in self.notes if n.startswith(WORDS) and n not in self.requirements]   # the check at the end looks at these
        self.requirements[:] = [n for n in self.requirements if refusal.SETTLED not in n]   # NOCA makes one of every answer. A no is nothing to be fulfilled
        completion_errors.noes, completion_errors.results = self.noes, lambda: self.results
        if self.noes and self.plan:
            self.noes[0]['planned'] = True
        if self.noes:
            self.noes[0].setdefault('before', sorted(self.results))      # what fails later is a failure
        return await super()._loop(query, mode)

    def _context(self, role='planner', step_id=None):
        context = super()._context(role, step_id)
        # NOCA asks a separate assessor for the final report. Pass the language to every role.
        language = 'English' if self.english else 'Simplified Chinese'
        context['response_language'] = f'Write plan steps, progress updates, questions and the final conclusion in {language}.'
        # The words that end the refused step stay there. Read by another one, they ended that as well, and nothing had been done.
        context['responses'] = [{**r, 'answer': refusal.ONLY_THAT} if refusal.SETTLED in str(r.get('answer')) else r for r in context['responses']]
        if role == 'executor' and str(context.get('reason')).startswith((refusal.EARLY.split('{')[0], refusal.LEFT.split('{')[0])):   # what is said there is for the planner alone
            context['reason'] = 'initial_plan'
        if self.notes and role != 'executor':
            self.told = True
            context['meanwhile'] = MEANWHILE.format('\n'.join(self.notes))
        if self.noes and role != 'executor':
            plan, check = (refusal.PLAN_EN, refusal.CHECK_EN) if self.english else (refusal.PLAN, refusal.CHECK)
            context['the_user_said_no'] = (plan if role == 'planner' else check).format('\n'.join('- ' + n['about'] for n in self.noes))
            for n in self.noes if role == 'planner' else ():
                n['fresh'] = False
        return context

    def _continuation(self, step_id):
        kwargs = super()._continuation(step_id)
        # NOCA does this for a desktop step alone. A browser step can have pictures as well: without it the click was not carried out after a yes, nobody knew the size.
        self.clients.interaction.restore_geometry(kwargs.get('observations') or [])
        if step_id in self.clients.running:
            kwargs['operation_ids'] = sorted({*kwargs.get('operation_ids', ()), *self.clients.running.pop(step_id)})
        return kwargs

    async def _handle_controls(self):
        kinds = {r['kind'] for r in self._controls()}
        self.clients.pausing = 'pause' in kinds and 'stop' not in kinds
        try:
            return await super()._handle_controls()
        finally:
            self.clients.pausing = False

    def _evidence_images(self, limit=8):
        return [row for row in super()._evidence_images(1 << 30) if not pictures.gone(row[1])][-limit:]

    # ---- approvals ------------------------------------------------------------------------------
    async def _target_state(self):
        """NOCA compares this before it uses an approval, and asks again if it differs. The original covers the whole page, so
        a countdown makes it ask for ever. What matters is the address, the button and the amount. If the button is gone or
        harmless now, the approved call may go ahead: the service refuses it or it does no harm."""
        rows, valid = {r['id']: r for r in self._state()['requests']}, True
        for request in [r.human_request for r in self.results.values() if r.human_request and r.human_request.approvals]:
            row = rows.get(request.request_id)
            if row and (row['response'] or {}).get('decision') == 'approve':
                # Only what the daemon itself was told counts, not what NOCA's records say.
                found = await asyncio.to_thread(lambda: [self.guard.look(call['tool'], call['args']) for call in request.approvals])
                valid &= self.given.get(request.request_id) == dict(decision='approve') and all(f is None or f['key'] in self.guard.permits for f in found)
        if self.target and valid:
            return self.target
        return dict(approvals=uuid4().hex)   # equal to nothing: NOCA asks again

    # ---- recovery -------------------------------------------------------------------------------
    async def _prepare_recovery(self, reason, affected):
        """Replaces "ask about everything from now on" by "look again and replan". The caller returns right after this, so the
        daemon has to resume the task once more. The approval function stays ours."""
        affected = sorted(set(affected) | set((self.recovery or {}).get('steps', [])))
        try:
            settled = await _settle_operations(self.clients, self.results.values())
        except (ServiceError, StoreError):
            self._save('interrupted', 'operation_reconciliation_required')
            raise StoreError('operation_settlement_failed', retryable=True) from None
        await self.clients.adopt()   # the saved record may be older than the browser session
        updates = {r.step_id: r for r in settled}
        profiles = {step.id: step.profile for step in self.plan.steps} if self.plan else {}
        for step_id in affected:
            previous = updates.get(step_id) or self.results.get(step_id) or ExecutionResult(
                step_id, profiles.get(step_id, 'computer_use'), 'interrupted', None, 'result_not_persisted', [], RunUsage(), 0, [])
            updates[step_id] = replace(previous, status='interrupted', output=None, error=previous.error or 'result_not_persisted',
                                       human_request=None, model_requests=0)
        self.results.update(updates)
        self.in_flight, self.recovery, self.needs_plan = [], None, True
        self.reviewed_interruptions = sorted(set(self.reviewed_interruptions) | set(affected))
        self.unattended_recoveries += 1
        self.replan_reason = (
            f"Recovery ({reason}). The last action of step(s) {', '.join(affected) or 'none'} may or may not have taken effect. "
            'Look at the current state first. Never repeat something that was submitted, sent, paid or deleted without checking whether it already happened.')
        requests = self._state()['requests']
        hinted = any(r['kind'] == 'replan' and r['status'] == 'pending' for r in requests)
        gone = [r['id'] for r in requests if r['kind'] == 'input' and r['status'] in ('pending', 'answered', 'consumed') and (
            r['payload'].get('approvals') or r['id'].startswith('recovery-') or hinted and r['status'] == 'pending')]
        options = dict(results=list(updates.values()), superseded_requests=gone)
        self.clients.unseen[:] = ['recovery']
        self.watch('recovery', reason=reason, count=self.unattended_recoveries)
        if self.unattended_recoveries <= MAX_RECOVERIES:
            self._save('planning', 'replan_after_recovery', **options)
        else:
            self.unattended_recoveries = 0
            self._save('awaiting_input', 'too_many_recoveries', **options, input_requests=[dict(
                request_id='request-' + uuid4().hex, question=f'{MAX_RECOVERIES} attempts failed in a row. Keep trying or suggest another approach?' if self.english else zh.RECOVERY.format(MAX_RECOVERIES))])

    def _end(self, words):
        self._save('running', 'ending')   # NOCA lets no task end well straight from planning
        return self._save('succeeded', 'ended_after_no', require_no_controls=True, final=dict(conclusion=words, blocked_steps=[], requirements=[
            dict(requirement_id=f'r{i+1}', requirement=r, status='unknown', reason='The user said no to a part of it.', evidence=[]) for i, r in enumerate(self.requirements)]))

    def look_what_is_left(self):
        """A step that says it is completed and has done and seen nothing has not begun: the end after a no goes past the check that would notice.
        So has one whose "completed" NOCA refused each time, since it cites what another step saw."""
        if self.noes and self.plan:
            seen = orchestrator.eligible_evidence(self.results)
            talk = {s.id for s in self.plan.steps if refusal.TALK.match(s.description)}
            refusal.note_plan(self.noes, [(s.id, s.description) for s in self.plan.steps],
                              {i: None if r.status == 'completed' and not seen.get(i) and i not in talk or i in talk and only_said(r) else r.status for i, r in self.results.items()})

    def _show_what_is_left(self):
        """Once after each no, whatever ends the task: the model is shown what is not done and says whether any of it is still to be done."""
        early = self.plan and any(n.get('shown') == 'no plan' for n in self.noes) and refusal.unfinished(self.noes)     # then there were no steps to show yet
        if all(n.get('shown') for n in self.noes) and not early:
            return None
        for n in self.noes:
            n['shown'] = True if self.plan else 'no plan'
        self.needs_plan = True
        listed, left = lambda texts: '\n'.join('- ' + t for t in texts), refusal.unfinished(self.noes)
        earlier = [t for t in self.noes[0].get('open', ()) if t not in left]
        self.noes[0]['open'] = earlier + left
        what = refusal.NO_PLAN if not self.plan else refusal.STEPS_LEFT.format(listed(left)) if left else refusal.NO_STEPS
        tried = self.noes[0].get('tried')
        self.replan_reason = refusal.LEFT.format(what + refusal.TRIED.format(listed(tried or ())) * bool(tried) + refusal.EARLIER.format(listed(earlier)) * bool(earlier), listed(n['about'] for n in self.noes))
        return self._save('planning', 'parts_left')   # the daemon resumes, as after a recovery

    def _fail(self, reason, **options):
        if self.noes and self.plan and reason in refusal.SETTLES:
            self.look_what_is_left()
            if again := self._show_what_is_left():
                return again
            if refusal.over(self.noes):
                return self._end(refusal.closing(self.noes, self.english))
        return super()._fail(reason, **options)

    async def _ask(self, question, *, requests=()):
        if self.noes and not requests and (ending := refusal.ENDS.fullmatch(question.strip())):
            self.look_what_is_left()
            if again := self._show_what_is_left():
                return again
            if not self.plan:   # its words may speak of work, and there was none
                if self.english:
                    return self._end(refusal.left_out(self.noes, True) + ' I didn’t start anything else.')
                return self._end(refusal.left_out(self.noes)[:-1] + zh.NOTHING_ELSE)   # one sentence: the host tells only the one that speaks of the no
            return self._end(refusal.ended(self.noes, ending[1], self.english)) if refusal.over(self.noes) else super()._fail('no_progress')
        if not requests and not self.plan and self.replan_reason == 'initial_plan' and refusal.too_early(question):
            self.needs_plan, self.replan_reason = True, refusal.EARLY.format(question)
            return self._save('planning', 'asked_early')   # the daemon resumes, as after a recovery. Asked at once again, it is shown
        if not requests and question.startswith(UNAVAILABLE):
            # The daemon restarts the services; nobody has to be asked for that.
            await asyncio.sleep(5)
            broken = [r.step_id for r in self.results.values() if r.uncertain_call_id and r.step_id not in self.reviewed_interruptions]
            return await self._prepare_recovery('service_unavailable', broken)
        if not requests and 0 < len(self.clients.unseen) < TWICE:   # from planning, which cannot look itself
            self.clients.unseen.append('asked')
            self.replan_reason = f'You wanted to ask: {question}\n' + LOOK_FIRST.format('begin the plan with a step that looks at it')
            self.needs_plan = True
            return self._save('planning', 'look_first')   # the daemon resumes, as after a recovery
        if not requests and self.plan and not await self.clients.sees_bill(question, 'plan'):
            self.needs_plan, self.replan_reason = True, f'You wanted to ask: {question}\n' + bill.FIRST.format(bill.PLAN)
            return self._save('planning', 'bill_first')
        # A command that still runs goes on while the user reads the question, as over a pause. NOCA cancels it, and what was cancelled never counts as over for it:
        # after the answer the task stood still for 70 seconds and failed.
        self.clients.pausing = True
        try:
            return await super()._ask(question, requests=requests)
        finally:
            self.clients.pausing = False

    def _without_looks(self, plan):
        """The step after one that only looks does the looking, see NEXT. A step the user asked for by that name stays."""
        for step in [s for s in plan.steps[:-1] if not s.reuse and ONLY_LOOKS.fullmatch(name(s)) and name(s) not in self.asked_for]:
            plan.steps.remove(step)
            for s in plan.steps:
                if step.id in s.dependencies:
                    s.dependencies = [*dict.fromkeys(d for own in s.dependencies for d in (step.dependencies if own == step.id else [own]))]

    def _validate_replacement(self, plan):
        plan.requirements = []
        if self.steady:
            self._without_looks(plan)
        fresh = {s.id: f'{s.id[:80]}-{uuid4().hex[:6]}' for s in plan.steps if not s.reuse and s.id in self.results}
        for step in plan.steps:
            step.id, step.dependencies = fresh.get(step.id, step.id), [fresh.get(d, d) for d in step.dependencies]
        return super()._validate_replacement(plan)

    def _review_replacement(self, plan):
        if reason := super()._review_replacement(plan):
            return reason
        if not self.sent_back:
            many = sum(not s.reuse for s in plan.steps) > MOST_STEPS
            earlier = [d.get('description') or '' for d in self.step_definitions.values()]   # a new plan need not name what is done already
            wrong = misspelled(self.names, '\n'.join([s.description for s in plan.steps] + earlier))
            if many or wrong:
                self.sent_back = True
                code = 'too_many_steps' if many else 'words_changed'
                planner.PLAN_CORRECTIONS[code] = ' And '.join([TOO_MANY] * many + [MISSPELLED.format('; '.join(wrong[:20]))] * bool(wrong))
                return code

    async def _execute_batch(self, batch, allocation):
        results.reason, said = NOT_THERE.get((self.guard.asked or {}).get('kind'), ''), '\n'.join(self.notes)
        self.told, described, names = bool(said), [], []
        for step in batch:
            before, words = self.continuations.get(step.id), []
            for n in self.noes:
                if before and before.human_request and before.human_request.request_id in n['ids'] and step.id not in n.setdefault('steps', []):
                    n['steps'].append(step.id)
            if before and before.human_request and before.human_request.approvals:
                if any(before.human_request.request_id in (*n['ids'], *n.get('repeats', ())) for n in self.noes):
                    results.reason = (results.reason + ' ' + refusal.SETTLED).strip()
                if said:   # an answer goes back as the result of the call, there is no room for more words
                    results.reason = (results.reason or ToolDenied().message) + ' ' + said
            else:
                words = [GOES_ON] * bool(before) + [MEANWHILE.format(said)] * bool(said) + [refusal.STEP.format(' / '.join(n['about'] for n in self.noes)) + refusal.STILL * (not before)] * bool(self.noes)
            later = [s for s in self.plan.steps[[s.id for s in self.plan.steps].index(step.id) + 1:] if s.id not in self.results] if self.steady else []
            names.append((name(step), name(later[0])) if later else None)
            if later and not before:
                words.append(NEXT.format(name(later[0])))
            described.append(step.model_copy(update=dict(description='\n\n'.join([step.description, *words]))))
        batch = described
        self.clients.step = batch[0].id if len(batch) == 1 else None
        self.clients.steps = names[0] if len(names) == 1 else None
        if bill.PLAN in (self.replan_reason or ''):   # it was for the planner. A step reads it as well, also after the user has said yes
            self.replan_reason = bill.PLANNED
        await super()._execute_batch(batch, allocation)
        if any(self.results[s.id].status == 'completed' for s in batch if s.id in self.results):
            self.unattended_recoveries = 0
        if self.noes:
            self.look_what_is_left()
        if any(n['fresh'] for n in self.noes) and not any(self.results[s.id].human_request for s in batch if s.id in self.results):
            self.needs_plan, self.replan_reason = True, 'The user said no to a part of the task. Plan what is left without it, or end the task.'

    # ---- progress -------------------------------------------------------------------------------
    def _audit(self, phase, step_id=None):
        write = super()._audit(phase, step_id)

        def both(event):
            if self.told and event['event'] == 'model_response':
                self.told = False
                self.notes.clear()
            self.watch('audit', phase=phase, step=step_id, event=event)
            write(event)
        return both

    def _save(self, status, reason, **options):
        saved = super()._save(status, reason, **options)
        if saved:
            self.watch('saved', status=status, reason=reason, plan=options.get('plan'), results=options.get('results') or (), started=options.get('started_steps') or ())
        return saved
