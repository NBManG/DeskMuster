"""Check the language NOCA receives without a desktop, model or VM."""
from unittest.mock import patch

from batch import guard
import daemon
import dialogs
import noca_desk


def check(english, language):
    desk = object.__new__(noca_desk.DeskOrchestrator)
    desk.english, desk.notes, desk.noes = english, [], []
    with patch.object(noca_desk.Orchestrator, '_context', side_effect=lambda *_: dict(responses=[])):
        for role in ('planner', 'executor', 'assessor'):
            context = desk._context(role)
            assert f'final conclusion in {language}.' in context['response_language']
    with patch.object(daemon, 'ENGLISH_DESKTOP', not english):
        rules = daemon.rules(english)
        assert f'Write conclusions in {"English" if english else "Chinese"}.' in rules
        assert f'Begin the description of every plan step with a short {"English" if english else "Chinese"} name' in rules


check(True, 'English')
check(False, 'Simplified Chinese')
g = guard.Guard()
g.english = True
g.key = guard.zh.ENTER
assert g.hands_in(dict(kind='send', label='', url='mail.example')) == 'Press Enter (mail.example)'
assert dialogs.on_screen('Submit', [dict(type='confirm')], True) == 'Submit' + dialogs.UNCERTAIN_EN
