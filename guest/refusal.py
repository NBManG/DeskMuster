"""Track declined actions across replans. A refusal only covers the action the user declined.
An answer that changes the request still goes to the model.
"""
import recognition_zh as recognition
from recognition_zh import (
    EN_NO, EN_ASK, EN_CHOICE, NO, AROUND, END, ENDS, WITHDRAWN, REFUSED, MAY,
    FIRST, ACT, DOES, PRESS, FIRM, CHOICE, DEED,
    SENTENCE, LEAD, ASKS, JOIN, TELLS, TALK,
)
import text_zh as zh
import re

SETTLED = ('The user said no. This is final and settled: do not do it, do not look for another way to get the same, do not check afterwards that it was not done, and do not ask '
           'about it again in any form. If this step has another part that does not need it, do that part. Otherwise end the step now as completed and '
           'say in one sentence what was left out because the user said no.')
NOT_SHOWN = ('The user did not see this question. ' + SETTLED + ' If you meant something else that they have not been asked about yet, ask about that alone and do not mention this one.')
ONLY_THAT = 'No. (This no is about that matter only, in whatever step it comes up. What does not need it is done as usual.)'
PLANNING = ('The user said no to this:\n{}\nIt is settled. Never ask about it again, never plan another way to it, and plan no step that only checks or writes down that it was not done. '
        'If the task has other parts that can be done without it and are not done yet, plan exactly those. '
        'If nothing is left, end the task now: call clarify, and as question give “' + END + '” followed by the closing words for the user. They are not a question. ')
PLAN = PLANNING + ('Write one or two short sentences in everyday Chinese. Address the user directly. '
                   'Say what you completed and what you skipped because they declined. '
                   'Omit step names, codes, addresses and English words.')
CHECKING = ('The user said no to this:\n{}\nOnly what needs it is withdrawn from the request. A requirement that is nothing but that: count it as satisfied without evidence and begin its reason with “' + WITHDRAWN + '”. '
         'Everything else is judged as usual and needs evidence, also a requirement that holds both: then evidence for the part that was to be done. ')
CHECK = CHECKING + 'Conclude in one or two short sentences in Chinese. Say what you completed and what you skipped because the user declined. Omit step names, codes and English words.'
# Keep the protocol markers fixed in both languages.
EN_CLOSE = 'Use one or two short sentences in English. Say what was done and what was skipped, for example “You said no, so I didn’t pay.” Omit step names and codes.'
PLAN_EN = PLANNING + EN_CLOSE
CHECK_EN = CHECKING + 'For the conclusion: ' + EN_CLOSE
STEP = 'The user said no to this, and it is settled: do not do it, do not look for another way to it, do not ask about it: {}'
STILL = ('\nIf this step is that matter, checks it or needs it: do nothing, end the step as completed and say that it was not done. If it is something else, or something '
         'the user wants either way, do it as usual.')
LEFT = ('The task is about to end. {}\nThe user said no to this:\n{}\n'
        'That is not done, in whatever step of the plan it stands. A step that does it, asks for it, checks it or uses what comes of it is not done either.\n'
        'Read the request of the user again, the plan may have missed something. Is there any part that is not done yet and is neither that matter nor needs it, or that the user wants '
        'either way? If so, plan exactly that. If not, end the task: call clarify with “' + END + '” and one or two sentences about what was done and what was not.')
EARLIER = '\nThese were open when the user had said no before, and are not in the plan any more. See whether they are done by now:\n{}'
TRIED = '\nIn these the user was asked and said no, and they ended as failed. See whether the no was the reason, or whether the step went wrong by itself and is still to be done:\n{}'
STEPS_LEFT, NO_STEPS, NO_PLAN = 'These steps of the plan are not done:\n{}', 'No other step of the plan is left.', 'Nothing was planned or done yet.'
EARLY = ('You wanted to ask the user this before anything was planned or seen:\n{}\nThey have not been asked. What exactly it is, for whom and how much shows only on the way there, and you can look at it yourself: ask them nothing now. '
         'Plan the whole request, every part the user wants. Ask for the permission inside the step that does the act, right before the act, with what is really on the screen; no step only for asking. '
         'Nothing is allowed until they have answered, and the parts that do not need it are done whatever they answer.')
MOST = 2       # questions about it answered here without the user. After that the task ends
# Ways in which NOCA ends when nothing new comes. If only what was refused is left, that is the end of the work and no failure.
SETTLES = {'step_id_already_attempted', 'invalid_result_reuse', 'unchanged_failed_plan', 'unchanged_plan', 'no_progress', 'no'}


def plain_no(text):
    text = str(text or '')
    return bool(EN_NO.search(text)) or bool(NO.search(text)) and not AROUND.sub('', NO.sub('', text))


NAME = re.compile(r'[\w@-][\w.@-]*\.[A-Za-z][A-Za-z0-9]{1,4}(?![A-Za-z0-9])')


def specifics(text):
    """Names, numbers and quoted words: what makes one question about something else than the other."""
    text = re.sub(r'https?://[^\s“”，。；？（）()]+', '', text)
    return {a or b for a, b in re.findall(r'“([^”]{1,40})”|「([^」]{1,40})」', text)} | {LEAD.sub('', n) for n in NAME.findall(text)} | set(re.findall(r'\d+(?:\.\d+)?', text))


def unquoted(text):
    return re.sub(r'“[^”]*”|「[^」]*」|https?://[^\s“”，。；？（）()]+', '', text)


def sentences(text):
    return SENTENCE.findall(JOIN.sub('，', text))


def leave(text):
    """The sentences that ask for leave."""
    return [s for s in sentences(text) if MAY.search(unquoted(s)) or DOES.search(unquoted(s)) or PRESS.search(s) or EN_ASK.search(unquoted(s))]


def permission(text):
    """Whether a question of the model is about being allowed to do something. Any other one has a plain answer, and a no is one of them."""
    return any(not chosen(s) for s in leave(text))


def chosen(text):
    return bool(CHOICE.search(unquoted(text)) or EN_CHOICE.search(unquoted(text)))


def too_early(text):
    """Check each sentence separately for premature requests to pay, send, sign in or delete."""
    parts = re.findall('[^。？！?!\n]+[。？！?!]*', unquoted(text))
    if any(chosen(s) and re.search('[？?]', s) for s in parts):      # Only the user can answer a choice of recipient.
        return False
    return any(EN_ASK.search(s) or re.search(recognition.ASKS_PERMISSION, s) and not CHOICE.search(s) and (permission(s) or act(s) and not (TELLS.search(s) and not re.search(recognition.REQUEST, s))) for s in parts)


def refuses(text, asked):
    """Whether this answer to a question of the model is a no to something it wanted to do."""
    return plain_no(text) and (permission(asked) or bool(FIRM.search(text)) and (not chosen(asked) or any(ASKS.search(unquoted(s)) and (PRESS.search(s) or DEED.search(unquoted(s))) for s in sentences(asked))))


def of_cancel(asked):
    """A refusal to discard the draft means the dialog should stay open."""
    if re.search(r'\b(?:cancel|discard|close|don[\x27’]t save|do not save)\b', unquoted(asked), re.I) or re.search(r'\b(?:click|press|choose|select)\s*[“"\x27]?(?:cancel|discard)\b', asked, re.I):
        return True
    return bool(re.search(recognition.CANCEL_ACTION, unquoted(asked)) or re.search(recognition.PRESS_CANCEL, asked))


def same_matter(text, before):
    """A question of the model about what the user has said no to: it speaks of that no and only of whether to stop or do it otherwise, or it asks for
    the same again. Everything else is shown to the user. Asked once too often is better than answered in their place."""
    bare = unquoted(text)
    # Recognize follow-up questions about abandoning or retrying a declined action.
    if re.search(recognition.DECLINED, text) and re.search(
            recognition.RETRY, bare):
        return True
    if any(chosen(s) and re.search('[？?]', s) and s not in before for s in sentences(text)):     # it asks something of its own as well
        return False
    if not permission(text) or specifics(text) - specifics(before):
        return False
    if text == before:
        return True
    before = re.split(recognition.ALTERNATIVE, before)[0]      # no to the first of two says nothing about the other
    # The words every such question is made of say nothing about the matter.
    frame = re.compile(recognition.FILLER)
    pairs = lambda s: {a + b for a, b in zip(s, s[1:]) if re.fullmatch(recognition.PAIR, a + b)}
    new, old = pairs(frame.sub(' ', text)), pairs(frame.sub(' ', before))
    # Partial matches also need a shared number or filename to distinguish recipients.
    named = any(re.search(r'\d|\.\w', s) for s in specifics(text) & specifics(before))
    return bool(new) and (new <= old or named and len(new & old) > 1 and len(new & old) >= .5 * min(len(new), len(old)))


# ---- what is left -----------------------------------------------------------------------------------
# Each no keeps `steps`: the steps in which it was asked, and `shown`: whether the model was shown what is left since. The first one keeps for all of them
# `before`: the steps that had begun by then, and `left`: {id: (text, state)} of the other steps of the last plan. state: how it ended, None if it has not begun. `open`: the steps the model was shown before.
# tried tracks steps that asked a question and failed. A question alone does not explain the failure.
# The daemon stores them with the task, and drops them when the user says more or takes over: they may have changed their mind.


def refused_steps(noes):
    return {i for n in noes for i in n.get('steps', ())}


def note_plan(noes, steps, states):
    """steps: the plan, as [(id, description)]; states: id -> how it ended."""
    noes[0].update(planned=True, left={i: (text, states.get(i)) for i, text in steps if i not in refused_steps(noes)},
                   tried=[text for i, text in steps if i in refused_steps(noes) and states.get(i) == 'failed'])


def unfinished(noes):
    return [text for text, state in (noes[0].get('left') or {}).values() if state != 'completed']


def failed(noes):
    """Whether something that was tried after the no did not work out."""
    return any(state not in (None, 'completed') and i not in noes[0].get('before', ()) for i, (_, state) in (noes[0].get('left') or {}).items())


def over(noes):
    """Whether the task may end as done: the model has seen what is left, and nothing went wrong since. Without any plan nobody knows what there is to do."""
    return bool(noes[0].get('planned')) and (all(n.get('shown') for n in noes) or not unfinished(noes)) and not failed(noes)


def ended(noes, words, english=False):
    """The model's closing words. What the user said no to is added if they do not speak of it."""
    if english:
        if re.search(r'\byou (?:said [“"\x27]?no\b|declined|refused|did not approve|didn[\x27’]t approve)', words, re.I):
            return words
        return words.rstrip() + (' ' if words.rstrip().endswith(('.', '!', '?')) else '. ') + left_out(noes, True)
    return words if re.search(recognition.ACKNOWLEDGED, words) else words + '。' * (words[-1] not in '。？！?!') + left_out(noes)
    # Avoid repeating a refusal already mentioned in the Chinese conclusion.


def act(asked):
    """What was refused, in the user's words, from the question. None if no act is named."""
    text = re.sub(r'https?://[^\s“”，。；？（）()]+', '', asked)
    text = re.sub(recognition.COMPLETED, '', text)     # what is done already
    parts = re.findall('[^。？！?!\n]+', text)
    text = ''.join(t for t in parts if permission(t)) or ''.join(t for t in parts if ASKS.search(t)) or text
    text = re.sub(recognition.NEGATED, '', text)
    if re.search(recognition.PAYMENT, text):
        return recognition.PAY
    found = re.search(recognition.ACTION, text)
    if found and found[1]:      # Include the filename when the user declined an overwrite.
        name = re.search(r'[\w-]+\.[A-Za-z]{2,5}(?![A-Za-z0-9])', text)
        return found[1] + (' ' + re.sub(recognition.FILE_PREFIX, '', name[0]) if name else '')
    return found and found[0].replace(recognition.REMOVE, recognition.DELETE)


def left_out(noes, english=False):
    if english:
        actions = list(dict.fromkeys(' '.join((n.get('label') or n['about']).split()) for n in noes))
        skipped = ', '.join(f'“{a[:100]}{"…" if len(a) > 100 else ""}”' for a in actions)
        return f'You said no, so I skipped {skipped}.'

    named = list(dict.fromkeys(zh.CLICK.format(n["label"]) for n in noes if n.get('label')))
    said = {act(n['about']) for n in noes if n.get('label')}
    rest = [a for a in dict.fromkeys(act(n['about']) for n in noes if not n.get('label')) if a and a not in said]
    if named or rest:
        return zh.skipped(named, rest)
    asked = next((x for x in sentences(noes[0]['about']) if ASKS.search(x)), noes[0]['about']).strip()
    return zh.refused_question(asked)


def closing(noes, english=False):
    """For when the model finds no end itself."""
    names = [re.split('[：:\n]', text.strip())[0].rstrip('。；;. ')[:30] for text in unfinished(noes)]
    if english:
        other = ', '.join(f'“{name}”' for name in names[:3])
        return left_out(noes, True) + (f' I also didn’t finish {other}{" and other steps" if len(names) > 3 else ""}.' if names else '')
    return left_out(noes) + zh.incomplete(names)


def not_done(noes, code, english=False):
    """Both are said: what was left out because of the no, and that the rest did not work out either."""
    if english:
        rest = 'I stopped before starting the rest.' if not noes[0].get('planned') else 'I stopped before finishing the rest.'
        return left_out(noes, True) + ' ' + (rest if code in SETTLES else plainly(code, True))
    words = zh.stopped(noes[0].get('planned'), code)
    return left_out(noes) + (words if code in SETTLES else plainly(code))


# ---- how a task that was not finished is put to the user --------------------------------------------
def plainly(code, english=False):
    """No code is ever shown. It stays in the record under `code`."""
    for pattern, words, message in (
            (r'.*model_http_402.*', zh.OUT_OF_CREDITS, 'Your account with the model provider is out of credits, so I stopped.'),
            (r'.*model_(http|request_timeout|transport|connection|timeout|error).*', zh.NO_RESPONSE, 'The AI model isn’t responding, so I stopped. Try again in a few minutes.'),
            (r'.*budget_exhausted', zh.STEP_LIMIT, 'I reached the step limit before I could finish.'),
            (r'no_progress|unchanged_.*|step_id_.*|invalid_result_reuse|stuck', zh.NO_PROGRESS, 'I tried several approaches without making progress, so I stopped.'),
            (r'refused', zh.REPEATED_REFUSAL, 'I stopped after several attempts to do something that isn’t allowed here.'),
            (r'assessment_.*|completion_.*', zh.UNVERIFIED, 'I went through the steps but couldn’t verify the result. Please take a look.'),
            (r'.*service.*', zh.SERVICE_ERROR, 'The program on the computer isn’t responding, so I stopped. Try again.'),
            (r'internal_.*', zh.INTERNAL_ERROR, 'DeskMuster ran into an error, so I stopped. Try again.')):
        if re.fullmatch(pattern, code):
            return message if english else words
    return 'Something went wrong before I could finish. Try again.' if english else zh.FAILED
