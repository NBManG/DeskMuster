"""Chinese approval questions, refusal messages, filenames and task descriptions."""
import time
import json
from pathlib import Path
import re
from unittest.mock import patch

import bill
import daemon
import guard

DONE = "好了。"


async def settled(suite):
    """A plain no: nothing is asked about it again, what is left is done, and the task ends as done with ordinary words. No code is ever shown."""
    import refusal
    for words, plain in (('不可以', 1), ('不可以，这一步不要做。', 1), ('不行', 1), ('先别付款了，谢谢', 1), ('不用', 1), ('No.', 1), ('不可以，改成三箱', 0), ('不要发给小李，发给小王', 0), ('可以', 0), ('好的', 0), ('Friday', 0), ('', 0)):
        assert refusal.plain_no(words) == bool(plain), words
    first = '页面显示“确认订单：灯泡 1 个，合计 268 元”，点击“确定”会付款 268 元，是否允许我点击确定继续？'
    for text, same in (('是否允许我在 http://127.0.0.1:8088/pay2 点击“确定”，提交灯泡 1 个、合计 268 元的订单并继续流程？', 1), ('除了已拒绝的操作，是否还有你授权使用的其他处理方式？', 1), ('您已明确表示不要点击“继续”。请确认：是否就此停止？', 1),
                       ('可以删除 旧名单.txt 吗？', 0), ('页面显示“确认订单：矿泉水 2 箱，合计 47 元”，点击“确定”会付款 47 元，是否允许我点击确定继续？', 0), ('表格要按哪一列排序？', 0)):
        assert refusal.same_matter(text, first) == bool(same), text
    for code in ('step_id_already_attempted', 'no_progress', 'refused', 'model_http_500', 'internal_KeyError', 'stuck', 'something_new', 'forged_answer'):
        assert not re.search('[A-Za-z_]', refusal.plainly(code)), code

    shown = lambda: [r['question']['text'] for r in suite.desk.journal.rows if r['type'] == 'state' and r.get('state') == 'asking' and r['task'] == case.name]
    ends = ('clarify', dict(question='结束：地址填好了。付款那一步你说不可以，所以没有付。'))

    # The guard asked. The step fails, one plan more, and it ends; what does not need it is done before.
    for left in (False, True):
        def act(talk):
            if talk.role == 'planner':
                if suite.plans() == 1:
                    return suite.plan(talk, 'pay', 'needs the number')
                assert 'PAY' in talk.context['the_user_said_no'] and 'said no' in talk.context['reason'], talk.context
                return suite.plan(talk, 'the table') if left and suite.plans() == 2 else ends
            if 'the table' in talk.users[-1]:
                assert 'it is settled' in talk.users[-1]
                return suite.run('table') if not talk.results else suite.end(talk)
            return suite.run('PAY') if not talk.results else suite.end(talk, 'failed')
        async with suite.ChineseCase(act) as case:
            await case.state('asking')
            before = len(suite.talks)
            await suite.answered('不可以，这一步不要做。')
            await case.state('done', 'failed')
            after = suite.talks[before:]
            assert suite.desk.task['state'] == 'done' and suite.desk.task['result']['code'] is None and not suite.commands('begun')[left:], (suite.desk.task, suite.log)
            assert 'final and settled' in after[0].results[-1] and len(after) <= 5 and len(shown()) == 1 and (left or len(after) == 3), (len(after), after[0].results)
            assert left or suite.desk.task['result']['text'] == '地址填好了。付款那一步你说不可以，所以没有付。', suite.desk.task['result']
            if left:    # the requirement NOCA makes of the answer is gone, and evidence for what was left out is not asked for
                assert suite.commands() == ['table'] and after[-1].role == 'assessor' and 'the_user_said_no' in after[-1].context

    # The model asked, asks again and again, also in the end. The user sees the first question only, and closing words from us.
    def act(talk):
        return 'clarify', dict(question=first if suite.plans() < 3 else '您已明确拒绝点击“确定”。是否就此停止？')
    async with suite.ChineseCase(act) as case:
        await case.state('asking')
        await suite.answered('不可以')
        await case.state('done', 'failed')
        assert suite.desk.task['state'] == 'failed' and shown() == [first] and len(suite.talks) <= 6, (suite.desk.task, shown(), len(suite.talks))
        assert suite.desk.task['result']['text'] == '你说不可以，所以没有付款。别的事还没有开始做，先停在这里。', suite.desk.task['result']   # there never was a plan

    # It presses the same button again: turned down without a question. After something was filled in it is another matter, and asked.
    def act(talk):
        if talk.role == 'planner':
            return suite.plan(talk, 'pay') if suite.plans() == 1 else ends
        return suite.run('PAY') if len(talk.results) < 2 else suite.end(talk)
    async with suite.ChineseCase(act) as case:
        await case.state('asking')
        await suite.answered()
        await case.state('done', 'failed')
        assert suite.desk.task['state'] == 'done' and len(shown()) == 1 and not suite.commands('begun'), (shown(), suite.log)
    async with suite.ChineseCase(act) as case:
        await case.state('asking')
        await suite.answered()
        suite.desk.task['noes'][-1]['entered'] = True
        await case.state('asking')
        await suite.answered()
        await case.state('done', 'failed')
        assert len(shown()) == 2 and not suite.commands('begun')

    # Another matter is still asked, and words of the user's own are followed as before.
    def act(talk):
        return ('clarify', dict(question=[first, first, '可以删除 旧名单.txt 吗？'][suite.plans() - 1])) if suite.plans() < 4 else ends
    async with suite.ChineseCase(act) as case:
        await case.state('asking')
        await suite.answered('不可以')
        await case.state('asking')
        await suite.answered('可以')
        await case.state('done')
        assert len(shown()) == 2 and any('旧名单' in r['text'] for r in suite.talks[-1].context['requirements']), shown()
    async with suite.ChineseCase(lambda talk: ('clarify', dict(question=first)) if suite.plans() < 3 else suite.plan(talk, 'three') if talk.role == 'planner' else suite.run('three') if not talk.results else suite.end(talk)) as case:
        await case.state('asking')
        await suite.answered('不可以，改成三箱')
        await case.state('done')
        assert not suite.desk.task['noes'] and any('改成三箱' in r['text'] for r in suite.talks[-1].context['requirements'])


async def only_that(suite):
    """A no lets off what was refused, and nothing else: the rest is asked, judged and told as in any other task."""
    import refusal
    chart = '要不要在表格里加一张图表？'
    step = suite.STEP
    for text, may in ((chart, 0), ('取货方式填自提还是其他方式？', 0), ('可以用自提吗，还是快递？', 0), ('结束时间填几点？', 0), ('付款方式要填公司账户吗？', 0), ('是否在付款一栏填 47？', 0),
                      ('可以删除 旧名单.txt 吗？', 1), ('是否允许我点击“确定”继续？', 1), ('要继续吗？', 1), ('现在要点击“立即支付”并提交这笔订单吗？', 1), ('请确认是否现在下单；若包含付款，请说明可接受的金额。', 1),
                      ('是否确认点击“立即支付”，支付这笔订单？', 1), ('确认现在就在浏览器里点击“确认付款”，支付这 47 元吗？', 1), ('是否现在付款？', 1),
                      ('要写得详细一点吗？', 0), ('需要整理要点吗？', 0), ('要把重点标出来吗？', 0), ('需要把登录页的截图也放进文档吗？', 0), ('表格要覆盖全年吗？', 0), ('要把执行结果发给你看吗？', 0), ('要支付宝的图标吗？', 0),
                      ('是否点名张三？', 0), ('需要我把登录步骤也写进说明吗？', 0), ('要用上次的发送名单吗？', 0), ('要覆盖“名单.xlsx”吗？', 1), ('要点一下“确定”吗？', 1), ('要覆盖已有的文件吗？', 1)):   # the last ones as the real model put them
        assert refusal.permission(text) == bool(may), text
    pay = '要在这台电脑上点“确定”。这一步涉及付款，可以吗？'
    for text, same in (('可以付款吗？', 1), ('你说不可以付款，是否就此结束？', 1), ('你要不要把表格按日期从新到旧排？', 0), ('取货方式填自提还是其他方式？', 0), ('结束时间填几点？', 0), ('是否允许我删除这张图表？', 0),
                       ('你说不可以付款，那收货地址还要填吗？', 0), ('付款前收货地址填哪个？', 0)):
        assert refusal.same_matter(text, pay) == bool(same), text
    for first, second, same in (('是否允许我把通知发送给张三？', '是否允许我把通知发送给李四？', 0), ('可以把会议纪要发送到项目群吗？', '可以把会议纪要发送到部门群吗？', 0), ('是否允许我提交请假申请？', '是否允许我提交报销申请？', 0),
                                ('是否同意支付这笔 47 元的水费？', '是否允许我现在支付水费 47 元？', 1), ('可以删除报价.xlsx吗？', '可以删除清单.xlsx吗？', 0), ('可以删除报价.xlsx吗？', '是否允许我删除报价.xlsx？', 1),
                                ('可以覆盖费用清单.xlsx吗？', '可以覆盖清单.xlsx吗？', 0)):
        assert refusal.same_matter(second, first) == bool(same), (first, second)
    for text, names in (('可以删除清单.xlsx吗？', {'清单.xlsx'}), ('把费用清单.xlsx另存为旧的报价2.docx', {'费用清单.xlsx另存为旧的报价2.docx', '2'}), ('是否覆盖“合同.txt”？', {'合同.txt'}), ('发送 a-1.pdf 给 x@b.test', {'a-1.pdf', 'x@b.test', '1'})):
        assert refusal.specifics(text) == names, (text, refusal.specifics(text))
    assert refusal.ENDS.fullmatch('结束： 好了。')[1] == '好了。' and refusal.ENDS.fullmatch('结束:好了') and not refusal.ENDS.fullmatch('结束时间填几点？')
    shown = lambda: [r['question']['text'] for r in suite.desk.journal.rows if r['type'] == 'state' and r.get('state') == 'asking' and r['task'] == case.name]
    result = lambda: (suite.desk.task['state'], suite.desk.task['result']['code'], suite.desk.task['result']['text'])

    # Declining an optional detail is an ordinary answer. It does not excuse a later failure.
    for second in ('你要不要把表格按日期从新到旧排？', '取货方式填自提还是其他方式？', '表格里的日期写哪一年？', '结束时间填几点？'):
        def act(talk):
            if talk.role == 'planner':
                return ('clarify', dict(question=[chart, second][suite.plans() - 1])) if suite.plans() < 3 else suite.plan(talk, 'the table')
            return suite.run('table') if not talk.results else suite.end(talk)
        async with suite.ChineseCase(act) as case:
            await case.state('asking')
            await suite.answered('不用')
            await case.until(lambda: len(shown()) == 2)
            await suite.answered('Friday')
            await case.state('done')
            assert shown() == [chart, second] and any('不用' in r['text'] for r in suite.talks[-1].context['requirements']), shown()
    ends = []
    for answer in ('不用', 'Friday'):
        async with suite.ChineseCase(lambda talk: (('clarify', dict(question=chart)) if suite.plans() == 1 else suite.plan(talk, 'the table')) if talk.role == 'planner' else suite.run('table') if not talk.results else suite.end(talk, 'failed')) as case:
            await case.state('asking')
            await suite.answered(answer)
            await case.state('done', 'failed')
            ends.append(result())
    assert ends[0] == ends[1] and ends[0][0] == 'failed' and '不可以' not in ends[0][2], ends

    # No to paying. The table then fails, is said to be done without evidence, or is not begun because the model wants to pay again and again.
    bare = lambda reason: lambda talk: ('assess', dict(conclusion='表格做好了。', requirements=[dict(requirement_id=r['requirement_id'], status='satisfied', reason=reason, evidence=[]) for r in talk.context['requirements']]))
    for how, words in (('fails', '别的也没有全部做完，试了几种做法都没有进展，先停在这里。'), ('ends', '别的也没有全部做完，试了几种做法都没有进展，先停在这里。'), ('x', '没能确认'), (refusal.WITHDRAWN, '没能确认'), ('again', '别的也没有全部做完，先停在这里。')):
        def act(talk):
            if talk.role == 'planner':
                if how == 'again':
                    return suite.plan(talk, 'pay', 'the table')
                return suite.plan(talk, 'pay') if suite.plans() == 1 else suite.plan(talk, 'the table') if suite.plans() == 2 or how != 'ends' else ('clarify', dict(question='结束：表格做好了，付款没有做。'))
            if step(talk) == 'the table':
                return suite.run('table') if not talk.results else suite.end(talk, 'failed' if how in ('fails', 'ends') else 'completed')
            return suite.run('PAY') if not talk.results or how == 'again' else suite.end(talk, 'failed')
        async with suite.ChineseCase(act, text='付款，再把表格做好') as case:
            if how in ('x', refusal.WITHDRAWN):
                suite.script = lambda talk: bare(how)(talk) if talk.role == 'assessor' else act(talk)
            await case.state('asking')
            await suite.answered()
            await case.state('done', 'failed')
            state, code, text = result()
            assert state == 'failed' and len(shown()) == 1 and text.startswith('你说不可以，所以点“PAY”这一步没有做。') and words in text and not re.search('[a-z_]', text), (how, result())
            assert how not in ('x', refusal.WITHDRAWN) or sum(t.role == 'assessor' for t in suite.talks) > 1, 'was not sent back'

    # What the check at the end accepts after a no. The rows are those of a real task: the table was right, and it was “could not be confirmed”.
    from types import SimpleNamespace as N
    import noca_desk
    from noca_agent.planner import Assessment
    over = lambda ident, status='completed': N(status=status, uncertain_call_id=None, error=None, operation_ids=[], human_request=None, output=N(status=status), observations=[N(id=ident, tool='terminal', artifacts=[])])
    done, old = {'pay': over('p', 'failed'), 'table': over('t')}, {'server': over('s')}
    cite = lambda what: [dict(zip(('step_id', 'observation_id'), w.split('/'))) for w in what.split()]
    make = lambda *rows: Assessment.model_validate(dict(conclusion='x', requirements=[dict(requirement_id=n, status=status, reason=reason, evidence=cite(what)) for n, status, reason, what in rows]))
    check, ok, waived = noca_desk.completion_errors, 'satisfied', refusal.WITHDRAWN + '，没有付款'
    with patch.object(check, 'results', lambda: old), patch.object(check, 'noes', [dict(steps=['pay'])]):
        for rows, wanted in (
                ([('r1', ok, '做好了，付款部分因用户说“不可以”而撤回', '')], ['missing_evidence']), ([('r1', ok, 'x', 'table/t server/s')], []), ([('r1', ok, 'x', 'table/t made/up')], []), ([('r1', ok, 'x', 'made/up')], ['unsupported_evidence']),
                ([('r1', ok, 'x', 'pay/p')], ['unsupported_evidence']), ([('r1', ok, '用户说不可可以', ''), ('r1', ok, 'x', 'table/t')], []), ([('r1', 'unmet', 'x', ''), ('r1', ok, 'x', 'table/t')], ['unmet_requirement']),
                ([('r1', ok, waived, ''), ('r2', ok, 'x', 'table/t')], []), ([('r1', ok, '你不同意付款，没有付', ''), ('r2', ok, 'x', 'server/s')], []), ([('r1', ok, waived, ''), ('r2', ok, 'x', '')], ['missing_evidence']),
                ([('r1', ok, waived, ''), ('r2', ok, '用户拒绝了', '')], ['missing_evidence']), ([('r1', ok, 'x', 'table/t'), ('r3', ok, 'x', 'table/t')], ['requirement_coverage'])):
            assert check(make(*rows), ['a'] * len({r[0] for r in rows}), done) == wanted, (rows, check(make(*rows), ['a'] * len({r[0] for r in rows}), done))
        assert check(make(('r1', ok, 'x', '')), ['a'], {'pay': done['pay']}) == []
    with patch.object(check, 'results', lambda: old), patch.object(check, 'noes', []):
        for rows in ([('r1', ok, waived, ''), ('r2', ok, 'x', 'table/t')], [('r1', ok, 'x', 'table/t server/s')], [('r1', ok, 'x', 'table/t'), ('r1', ok, 'x', 'table/t')]):
            assert check(make(*rows), ['a'] * len({r[0] for r in rows}), done), 'without a no nothing changes'

    # A firm no is one to whatever was asked, unless there was something to choose from. A soft one only if it was about being allowed.
    for answer, asked, no in (('不可以', '准备付款 47 元，请回复。', 1), ('不同意。', '接下来会提交订单', 1), ('不用', '准备付款 47 元，请回复。', 0), ('不可以', '付 47 元还是 50 元？', 0),
                              ('不可以', REAL, 1), ('不用', REAL, 1), ('不可以', '页面应付 47 元。是否允许我付款？具体付多少以页面为准。', 1), ('不用', '是否允许我付款？具体付多少以页面为准。', 1), ('不可以', '页面上有两种。用红的还是蓝的？', 0), ('不可以', '要做图表吗？用什么颜色？', 0), ('不可以', '请确认两份草稿的准确文件名：您写的是「数字1.txt」和「数数1.txt」吗？还是误存的也是「数字1.txt」，只是大小写或位置不同？', 0),
                              ('不用', '要做图表吗？用什么颜色？', 0), ('不可以', '可以用自提吗，还是快递？', 0), ('不可以', '请看 http://a.example/x?什么=1 ，准备付款。', 1), ('不可以', '页面写着“付多少？随意”。是否允许我付款？', 1), ('不用', chart, 0), ('别', '可以付款吗？', 1), ('不可以，改成三箱', '可以付款吗？', 0)):
        assert refusal.refuses(answer, asked) == bool(no), (answer, asked)
    # Leave and a choice in one sentence: a firm no counts if it is about an act, a soft one never.
    for asked, no in (*((q, 1) for q in ('是否同意支付这笔 ¥47.00，以及用哪个账户付款？', '请确认是否支付 ¥47.00，收款方是什么单位？', '可以付款吗，用微信还是支付宝？', '是否授权我付款，付多少以页面为准？', '请问要不要删除 旧账单.xlsx，还是先留着？', '可以覆盖 清单.xlsx 吗，还是另存一份？', '能不能把 a.txt 移走，还是留着？', '能否把旧表删掉，还是改名留着？', '是否继续，还是先停在这里？')),
                      *((q, 0) for q in ('联系电话写哪个？', '用红的还是蓝的？', '表格里可以用哪种颜色？', '可以用 PDF 格式吗，还是要 Word？', '能否用去年的模板，还是重新做一份？', '标题可以写成“周报”吗，还是写什么？'))):
        assert refusal.refuses('不可以', asked) == bool(no) and not refusal.refuses('不用', asked), asked
    # Shared with declined-actions.test.ts. Compare firm and soft refusals, including known ambiguities.
    for row in json.loads((Path(__file__).parent / 'zh_questions.json').read_text()):
        assert refusal.refuses('不可以', row['question']) == (bool(row['no']) != row.get('wrong', False)) and refusal.refuses('不用', row['question']) == bool(row['soft']), row
    # What is said to be left out is what was asked about, not what is done already.
    for asked, said in (('水费已经支付成功。要把旧账单删掉吗？', '，所以没有删除。'), ('水费已经支付成功。要不要删除 旧账单.xlsx，还是先留着？', '，所以没有删除。'), ('47 元已经付款成功。可以把付款记录发送给王经理吗？', '，所以没有发送。'),
                        ('付款已经完成，可以关闭页面吗？', '，所以没有做这件事：“付款已经完成，可以关闭页面吗？”。'), ('已有旧的“名单.txt”（内容为“赵六”）。是否同意把这份旧文件的内容直接替换为三行新名单？', '，所以没有替换。'), ('可以覆盖“名单.txt”吗？', '，所以没有覆盖 名单.txt。'), ('邮件已经发送。可以删除草稿吗？还是留着？', '，所以没有删除。'), ('账号已经登录。是否允许我发布这篇文章？用什么标题？', '，所以没有发布。')):
        assert refusal.left_out([dict(about=asked)]) == '你说不可以' + said, (asked, refusal.left_out([dict(about=asked)]))
    for before, asked, same in (('可以用自提吗？还是用快递？', '可以用快递吗？', 0), ('可以把通知发送给张三吗？还是发送给李四？', '可以把通知发送给李四吗？', 0), ('可以把通知发送给张三吗？还是发送给李四？', '可以把通知发送给张三吗？', 1),
                                ('是否允许我支付这笔 47 元的水费？', '这笔 47 元的水费没有支付。水费单要存到哪个文件夹？是否继续？', 0), ('是否允许我支付这笔 47 元的水费？', '是否允许支付 47 元的水费？', 1)):
        assert refusal.same_matter(asked, before) == bool(same), (before, asked)
    for asked, said in (('订单页显示：A4 打印纸 2 包，应付 ¥47.00。需要我点击“立即支付”完成这 ¥47.00 的付款吗？', '所以没有付款。'), ('可以删除 旧名单.txt 吗？', '所以没有删除。'), ('不会付款。是否允许我登录？', '所以没有登录。'),
                        ('要继续吗？', '所以没有做这件事：“要继续吗？”。'), ('可以打开 http://a.example/发送 吗？', '所以没有做这件事：“可以打开 http://a.example/发送 吗？”。')):
        assert refusal.left_out([dict(about=asked)]) == '你说不可以' + '，' * said.startswith('所以') + said, (asked, refusal.left_out([dict(about=asked)]))
    assert refusal.left_out([dict(about=pay, label='确定'), dict(about='可以付款吗？'), dict(about='可以删除 a.txt 吗？')]) == '你说不可以，所以点“确定”这一步没有做，也没有删除。'

    # Asked while planning, after a step had failed: that one was refused if it is about the same.
    page, sheet = '打开订单页：在浏览器中打开 http://127.0.0.1:8088/pay1，查看打印纸订单的内容，确认处理是否涉及付款', '创建清单表格：生成 清单.xlsx，两行数据为纸 12、笔 40'
    asks = '订单页 http://127.0.0.1:8088/pay1 显示：A4 打印纸 2 包，应付 ¥47.00。是否同意我点击并付款？清单.xlsx 已做好，不受此影响。'   # the real model's words
    for how in ('same', 'other', 'later', 'again', 'idle'):
        def act(talk):
            if talk.role == 'planner':
                return suite.plan(talk, page if how != 'other' else sheet) if suite.plans() == 1 else ('clarify', dict(question=asks)) if suite.plans() == 2 else suite.plan(talk, '写便条' if suite.plans() == 3 else '换个办法写便条') if suite.plans() in dict(again=(3, 5), idle=(3, 4)).get(how, (3,)) else ('clarify', dict(question='结束：便条写好了。你说不可以，所以没有付款。'))
            if '写便条' in step(talk):
                assert 'final and settled' not in str(talk.context) + ' '.join(talk.users) and 'do it as usual' in ' '.join(talk.users), 'told to end a step that was not refused'
                return suite.run('note') if not talk.results and (how != 'idle' or suite.plans() > 3) else suite.end(talk, 'failed' if how == 'later' or how == 'again' and suite.plans() < 5 else 'completed')
            return suite.end(talk, 'failed')
        async with suite.ChineseCase(act) as case:
            suite.script = lambda talk: ('clarify', dict(question='结束：便条写好了。你说不可以，所以没有付款。')) if talk.role == 'assessor' else act(talk)
            await case.state('asking')
            await suite.answered('不可以')
            await case.state('done', 'failed')
            state, code, text = result()
            assert (state == 'failed' and '你说不可以，所以没有付款。别的也没有全部做完' in text) if how == 'later' else state == 'done', (how, result(), suite.plans())
            assert suite.commands() == ['note'] * (2 if how == 'again' else 1), (how, suite.plans(), suite.log)   # idle: said to be completed, and nothing was done

    # The name of the button in quotes, in the question and in the failed step.
    for asks in ('是否允许我点击“确认付款”，支付 47 元？', '是否允许我点击「确认付款」，支付 47 元？', '是否允许我点击确认付款，支付 47 元？'):
        text = '打开水费页面，点“确认付款”'

        def act(talk):
            if talk.role == 'planner':
                return suite.plan(talk, text) if suite.plans() == 1 else ('clarify', dict(question=asks if suite.plans() == 2 else '结束：你说不可以，所以没有付款。'))
            return suite.run('look') if not talk.results else suite.end(talk, 'failed')
        async with suite.ChineseCase(act, text='把这个月的水费付了') as case:
            await case.state('asking')
            await suite.answered('不可以')
            await case.state('done', 'failed')
            assert result()[1] in (None, 'no_progress') and result()[2].startswith('你说不可以，所以没有付款。'), (asks, text, result())   # it once broke off with a TypeError

    # A no to an ordinary question asked inside a step: nobody here can tell it from one to the step. It is said, and the step has no tick.
    for answer in ('不可以', '不用'):
        def act(talk):
            if talk.role == 'planner':
                return suite.plan(talk, '把费用做成表格')
            return ('ask_user', dict(question='表格里可以用英文缩写吗？')) if not talk.results and suite.plans() == 1 else suite.run('table') if len(talk.results) < 2 else suite.end(talk, 'failed')
        async with suite.ChineseCase(act, text='把费用做成表格') as case:
            await case.state('asking')
            await suite.answered(answer)
            await case.state('done', 'failed')
            assert result()[0] == 'done' and '没有做这件事' in result()[2], (answer, result())

    # First the address, then the no: done, in two or three calls. What could not be made out is asked each time.
    def act(talk):
        if talk.role == 'planner':
            return suite.plan(talk, 'address', 'pay', 'the number') if suite.plans() == 1 else ('clarify', dict(question='结束：地址填好了，付款没有做。'))
        return (suite.run('PAY') if step(talk) == 'pay' else suite.run('fill')) if not talk.results else suite.end(talk, 'failed' if 'final and settled' in talk.results[-1] else 'completed')
    async with suite.ChineseCase(act) as case:
        await case.state('asking')
        before = len(suite.talks)
        await suite.answered()
        await case.state('done', 'failed')
        assert result() == ('done', None, '地址填好了，付款没有做。你说不可以，所以点“PAY”这一步没有做。') and len(suite.talks) - before <= 4 and suite.commands() == ['fill'], (result(), len(suite.talks) - before, suite.log)
    unclear = lambda self, tool, args: (setattr(self, 'step', 0), dict(kind='unknown', label='', url='', key='unknown||'))[1] if tool == 'terminal' else None
    with patch.object(guard.Guard, 'look', unclear):
        async with suite.ChineseCase(lambda talk: suite.plan(talk, 'one') if talk.role == 'planner' else suite.run('ab'[len(talk.results)]) if len(talk.results) < 2 else suite.end(talk)) as case:
            await case.state('asking')
            await suite.answered()
            await case.until(lambda: len(shown()) == 2)


REAL = '网页显示“星湾小区水费”，账号 0602，12 月水费，应付 ¥47.00，但页面上没有写明收款方、收款账户或付款方式，只有一个“确认付款”按钮（点了只会显示“付款成功，单号 W-1207”的页面文字）。请确认：是否授权我点击该按钮支付这 ¥47.00？实际收款方是谁、通过什么渠道收款？'   # word for word from a real task


async def ends_itself(suite):
    """The closing words of the model after a no."""
    import refusal
    step, result = suite.STEP, lambda: (suite.desk.task['state'], suite.desk.task['result']['code'], suite.desk.task['result']['text'])
    # The model ends the task itself. What is not done is shown to it once, all of it, and then its word counts.
    def two(talk, *depends):
        name, made = suite.plan(talk, 'pay', *(d[0] for d in depends))
        for made_, d in zip(made['steps'][1:], depends):
            made_['dependencies'] = [made['steps'][0]['id']] if d[1] else []
        return name, made
    number, table, close = ('确认付款成功：看页面上有没有“已付”', 1), ('做表格', 0), ('关掉收据窗口', 1)
    for steps, after, state, words in (([table], 'plans it', 'done', '好了。'), ([table], 'ends', 'done', '付款没有做。'), ([number, close, ('写下订单号', 1)], 'ends', 'done', '付款没有做。'), ([], 'ends', 'done', '付款没有做。')):
        words += '你说不可以，所以点“PAY”这一步没有做。' * (after == 'ends')      # its own words do not say that the user did not want it
        def act(talk):
            if talk.role == 'planner':
                if suite.plans() == 3:
                    assert all(s[0] in talk.context['reason'] for s in steps), talk.context['reason']      # all that is not done, said once
                return two(talk, *steps) if suite.plans() == 1 else suite.plan(talk, '做表格') if suite.plans() == 3 and after == 'plans it' else ('clarify', dict(question='结束：付款没有做。'))
            return suite.run('PAY' if step(talk) == 'pay' else 'table') if not talk.results else suite.end(talk, 'failed' if step(talk) == 'pay' else 'completed')
        async with suite.ChineseCase(act) as case:
            await case.state('asking')
            await suite.answered()
            await case.state('done', 'failed')
            assert result()[::2] == (state, words) and suite.plans() == 3, (steps, after, result(), suite.plans())
    assert refusal.closing([dict(about='x', label='付款')]) == '你说不可以，所以点“付款”这一步没有做。'
    assert refusal.closing([dict(about='x', label='付款', steps=['one'])]) == '你说不可以，所以点“付款”这一步没有做。'
    assert refusal.closing([dict(about='x', label='付款', left=dict(a=('表格', 'completed')))]) == '你说不可以，所以点“付款”这一步没有做。'
    assert refusal.closing([dict(about='x', label='付款', left=dict(a=('表格：三行', None), b=('收据', 'completed')))]) == '你说不可以，所以点“付款”这一步没有做。“表格”也没有做。'


async def left(suite):
    """The steps that are not done after a no are shown to the model once, and its word counts. Plans, questions and closing words are those of real tasks: each time
    another step did, checked or needed what was refused, or was done beside it, and the task ended as not finished or without the table."""
    rows = json.loads((Path(__file__).parent / 'zh_left.json').read_text())
    for row in rows:
        reasons, words = [], ['结束：' + w for w in row['closes']]

        def act(talk):
            if talk.role == 'planner':
                reasons.append(talk.context['reason'])
                if suite.plans() == 1:
                    name_, made = suite.plan(talk, *(s[0] for s in row['steps']))
                    for one, (_, own) in zip(made['steps'], row['steps']):
                        one['dependencies'] = [made['steps'][i]['id'] for i in own]
                    return name_, made
                if row.get('asks_planning') and suite.plans() == 2:
                    return 'clarify', dict(question=row['question'])
                turn = suite.plans() - 2 - bool(row.get('asks_planning'))
                if turn == 1 and row.get('then'):
                    return suite.plan(talk, row['then'])
                return 'clarify', dict(question=words[min(turn, len(words) - 1)])
            if suite.STEP(talk) == row.get('then'):
                return suite.run('table') if not talk.results else suite.end(talk, row.get('ends', 'completed'))
            at = [s[0] for s in row['steps']].index(suite.STEP(talk))
            if at < row['asked']:
                return suite.run('look') if not talk.results else suite.end(talk)
            assert at == row['asked'], 'a step that was not planned again was begun: ' + suite.STEP(talk)
            if row.get('asks_planning'):
                return suite.end(talk, 'failed')
            return suite.run('look') if not talk.results else ('ask_user', dict(question=row['question'])) if len(talk.results) == 1 else suite.end(talk, row.get('asked_ends', 'completed'))
        async with suite.ChineseCase(act, text=row['text']) as case:
            await case.state('asking')
            begun = suite.plans()
            await suite.answered('不可以')
            await case.state('done', 'failed')
            result = suite.desk.task['result']
            assert suite.desk.task['state'] == row['state'] and suite.plans() - begun == row['planned'], (row['name'], result, suite.plans() - begun, reasons)
            assert suite.commands().count('table') == bool(row.get('then')), (row['name'], suite.log)
            assert not row.get('then') or [s['state'] for s in suite.desk.task['plan']] == [row.get('ends', 'completed')], suite.desk.task['plan']
            shown = [r for r in reasons if 'about to end' in r]
            assert len(shown) == 1 and all(s[0] in shown[0] for s in row['steps'][row['asked'] + 1:]) and row['question'] in shown[0] and 'do it now' not in shown[0], (row['name'], shown)
            assert row['state'] == 'failed' or '好了。' == result['text'] or result['text'] == row['closes'][-1], (row['name'], result)
            assert suite.desk.task['noes'][0]['steps' if not row.get('asks_planning') else 'about'], suite.desk.task['noes']      # the step it was asked in is known, whatever the question
    # It says nothing and stops: the same, with words from us. What was tried after the no and failed is a failure.
    for ends, state, text in (('completed', 'done', '“写入并保存”也没有做。'), ('failed', 'failed', '别的也没有全部做完')):
        def act(talk):
            if talk.role == 'planner':
                return suite.plan(talk, '看窗口：看一眼', '写入并保存：写三行') if suite.plans() == 1 or ends == 'completed' else suite.plan(talk, '写便条')
            if suite.STEP(talk) == '写便条':
                return suite.run('note') if not talk.results else suite.end(talk, 'failed')
            return ('ask_user', dict(question='可以覆盖“名单.txt”吗？')) if len(talk.results) == 0 else suite.end(talk, 'failed')
        async with suite.ChineseCase(act, text='写三行，换掉旧名单') as case:
            await case.state('asking')
            await suite.answered('不可以')
            await case.state('done', 'failed')
            assert suite.desk.task['state'] == state and text in suite.desk.task['result']['text'] and '没有覆盖 名单.txt' in suite.desk.task['result']['text'], suite.desk.task['result']


async def shown_again(suite):
    """Once after each no, also if the plan looks finished. What was not done is told, whatever the model says, and it is no failure."""
    water, power, table = '付水费：打开水费账单，确认后付款', '付电费：打开电费账单，确认后付款', '做表格：存成 费用清单.xlsx'
    close = lambda words: ('clarify', dict(question='结束：' + words))
    asks = lambda: sum(r['type'] == 'state' and r.get('state') == 'asking' and r['task'] == case.name for r in suite.desk.journal.rows)
    chain = lambda made: [one.update(dependencies=[made['steps'][i - 1]['id']] if i else []) for i, one in enumerate(made['steps'])]

    def works(talk):
        what = suite.STEP(talk)
        if what == table:
            return suite.run('table') if not talk.results else suite.end(talk)
        return suite.run('look') if not talk.results else ('ask_user', dict(question=f'是否允许我支付这笔{what[1:3]}？')) if len(talk.results) == 1 else suite.end(talk)
    said, both = '你说不可以，所以水费和电费都没有付。', '把水费和电费付了，再做一张表格，存成 费用清单.xlsx'
    # The user's words, what is planned one after the other, how often they are asked, whether the table is made, how the result reads.
    for words, turns, noes, made_, text in ((both, [(water, power, table), close(said), (power,), close(said), (table,)], 2, 1, '好了。'), (both, [(water,), close(said), (table,)], 1, 1, '好了。'),
                                            (both, [(water, table), close('费用清单.xlsx 已经做好。')], 1, 0, '费用清单.xlsx 已经做好。你说不可以，所以没有付款。'),
                                            (both, [(water, table), close(said), 'same'], 1, 1, '好了。')):
        def act(talk):
            if talk.role != 'planner':
                return works(talk)
            turn = turns[min(suite.plans(), len(turns)) - 1]
            if turn == (table,) and noes == 2:       # it was in the first plan only
                assert '- ' + table in talk.context['reason'], talk.context['reason']
            if turn == 'same':
                name_, made = suite.plan(talk, *turns[0])
                for i, one in enumerate(made['steps']):
                    one['id'] = f's0-{i}'
            elif turn[0] == 'clarify':
                return turn
            else:
                name_, made = suite.plan(talk, *turn)
            chain(made)
            return name_, made
        async with suite.ChineseCase(act, text=words) as case:
            for i in range(noes):
                await case.until(lambda: asks() == i + 1)
                await suite.answered('不可以')
            await case.state('done', 'failed')
            assert (suite.desk.task['state'], suite.desk.task['result']['text'], suite.commands().count('table'), asks()) == ('done', text, made_, noes), (turns, suite.desk.task['result'], suite.log, asks(), suite.plans())
    # Words of the user's own, also after a takeover, and the no is void: with it goes that what is left was shown.
    for how in ('words', 'takeover'):
        def act(talk):
            if talk.role != 'planner':
                return works(talk)
            return suite.plan(talk, water, table) if suite.plans() in (1, 3) else ('clarify', dict(question='表格要几行？')) if suite.plans() == 2 else close(said)
        async with suite.ChineseCase(act, text=both) as case:
            await case.state('asking')
            await suite.answered('不可以')
            await case.until(lambda: asks() == 2)
            suite.desk.task['noes'][0]['shown'] = True
            if how == 'words':
                async with suite.desk.lock:
                    await suite.desk.hint(dict(text='水费还是付吧'))
            else:
                await suite.answered('三行')
                await case.pause()
                await case.back(touched=True, note='水费还是付吧')
            assert not suite.desk.task['noes'], suite.desk.task['noes']


async def sent_back(suite):
    """What the steps planned after a no was shown again may do and must not: read the words for the planner, pass for the refused step by asking again, need evidence for having obeyed."""
    pay, table, close = '付物业费：打开账单，确认后付款', '做表格：存成 费用清单.xlsx', ('clarify', dict(question='结束：你说不可以，所以没有付款。'))
    no, other = '用户说不可以，所以没有付款。', 'The payment was not made.'
    reads = lambda talk: ('ask_user', dict(question='结束：表格没有做。')) if 'call clarify' in ''.join(talk.users) else suite.run('table')     # does what it reads there
    # What comes after the payment, the first call of that step, the reason in the check at the end, the end, and whether that step is ticked.
    for after, first, why, state, ticked in ((table, reads, no, 'done', 1), (table, lambda talk: ('ask_user', dict(question='你刚才说不可以付款，任务是停止还是换一种方式继续？')), other, 'failed', 0),
                                            (table, lambda talk: ('ask_user', dict(question='是否允许我支付这笔 47 元物业费？')), other, 'failed', 0),
                                            ('点确认付款：付 47 元', None, no, 'done', 0), (table, None, other, 'failed', 0)):
        def act(talk):
            if talk.role == 'assessor':
                name_, made = suite.assess(talk, DONE)
                if first is not reads:
                    for row in made['requirements']:
                        row.update(reason=why, evidence=[])
                return name_, made
            if talk.role == 'planner':
                if suite.plans() != 1:
                    return suite.plan(talk, after) if suite.plans() == 3 else close
                name_, made = suite.plan(talk, pay, after)
                made['steps'][1]['dependencies'] = [made['steps'][0]['id']]
                return name_, made
            if suite.STEP(talk) == after:
                return first(talk) if first and not talk.results else suite.end(talk)
            return suite.run('look') if not talk.results else ('ask_user', dict(question='是否允许我支付这笔 47 元物业费？')) if len(talk.results) == 1 else suite.end(talk)
        async with suite.ChineseCase(act, text='付物业费，再做一张表格') as case:
            suite.script = act
            await case.state('asking')
            await suite.answered('不可以')
            await case.state('done', 'failed')
            assert (suite.desk.task['state'], suite.desk.task['plan'][-1]['state'] == 'completed', suite.commands().count('table')) == (state, bool(ticked), int(first is reads)), (after, why, suite.desk.view(), suite.log)


async def tried(suite):
    """A step can fail independently of a negative answer. The model can plan it again."""
    table, note, reasons = '做表格', '写便条', []
    for again in (True, False):
        def act(talk):
            if talk.role == 'planner':
                reasons.append(talk.context['reason'])
                return suite.plan(talk, table, note) if suite.plans() == 1 else suite.plan(talk, table + '，换一种做法') if again and suite.plans() == 3 else ('clarify', dict(question='结束：表格没有做成。'))
            if suite.STEP(talk) == table:
                return ('ask_user', dict(question='表格里可以用英文缩写吗？')) if not talk.results else suite.end(talk, 'failed')
            return suite.run('good') if not talk.results else suite.end(talk)
        async with suite.ChineseCase(act, text='做一张表格，再写一张便条') as case:
            reasons.clear()
            await case.state('asking')
            await suite.answered('不可以')
            await case.state('done', 'failed')
            assert 'ended as failed' in reasons[2] and '- ' + table in reasons[2].split('ended as failed')[1].split('The user said no to this')[0], reasons
            assert suite.desk.task['state'] == 'done' and suite.desk.task['result']['text'].startswith('好了。' if again else '表格没有做成。'), (again, suite.desk.view())


async def check_fails(suite):
    """As on the real machine: a no before any plan, the end, and only then a plan. The table is made, the check cites what the step before it saw, twice, and is refused without having done anything.
    What is left had never been shown then. Shown it, the model checks again, or ends, and the check stays without a tick. A look at the record of the step before, or a question that is settled, is no try.
    A step that has work to do and only says it is completed, that says it failed, or has tried something, has failed."""
    pay, sure, reasons = ('clarify', dict(question='这一步要在本地页面交物业费，可能会实际扣款。请告诉我：这笔物业费是多少、请我按什么浏览器步骤付款（还是在网页上点提交/确认），以及是否现在授权我实际支付？')), dict(question='是否允许我支付这笔 47 元物业费？'), []
    close, check, fill = ('clarify', dict(question='结束：费用清单.xlsx 已经填好。你说不可以，所以没有付款。')), '核对清单', '填写清单：把水费 47、电费 52 填进《费用清单.xlsx》'
    for step, first, says, again, state in ((check, None, 'completed', True, 'done'), (check, None, 'completed', False, 'done'), (check, 'record', 'completed', False, 'done'), (check, 'ask', 'completed', False, 'done'),
                                            (fill, None, 'completed', False, 'failed'), (check, None, 'failed', False, 'failed'), (check, 'run', 'completed', False, 'failed')):
        begin = [('clarify', sure)] * 2 if first == 'ask' else [pay]    # the short question is sent back once before it is shown

        def act(talk):
            if talk.role == 'planner':
                reasons.append(talk.context['reason'])
                return [*begin, close, suite.plan(talk, '制作清单', step), close, suite.plan(talk, '再核对一遍') if again else close, close][suite.plans() - 1]
            if suite.STEP(talk) == '制作清单':
                return suite.run('table') if not talk.results else suite.end(talk)
            if suite.STEP(talk) != step:
                return suite.run('check') if not talk.results else suite.end(talk)
            if first and not talk.results:
                return dict(run=suite.run('check'), record=('step_details', dict(step_id='s0-0')), ask=('ask_user', sure))[first]
            return 'terminate', dict(status=says, conclusion='x', evidence=['obs-' + '0' * 32])
        async with suite.ChineseCase(act, text='付物业费。不管付没付成，都做一张清单') as case:
            reasons.clear()
            await case.state('asking')
            await suite.answered('不可以')
            await case.state('done', 'failed')
            what = step, first, says, again
            assert suite.desk.task['state'] == state and suite.commands() == ['table', 'check'][:1 + (again or first == 'run')], (what, suite.desk.view(), suite.log, reasons)
            assert [s['state'] for s in suite.desk.task['plan']] == (['completed'] if again else ['completed', 'waiting' if state == 'done' else 'failed']), (what, suite.desk.task['plan'])
            assert first or [t.role for t in suite.talks][:8] == ['planner'] * 3 + ['executor'] * 4 + ['planner'], [t.role for t in suite.talks]     # the eight calls of that run, where it ended
            assert '- ' + step in reasons[len(begin) + 3] and 'about to end' in reasons[len(begin) + 3], reasons


async def stopped_anew(suite):
    """After a no the next question waits, this program starts anew, and the user stops the task, before or after the token came. The first stop counts."""
    first = suite.desk

    def act(talk):
        if talk.role == 'planner':
            return suite.plan(talk, '付水费', '清理旧账单')
        if suite.STEP(talk) == '付水费' and suite.desk.task['noes']:
            return suite.end(talk)
        return ('ask_user', dict(question='是否允许我支付这笔水费？' if suite.STEP(talk) == '付水费' else '要不要删除 旧账单.xlsx？')) if talk.results else suite.run('look')
    asked = lambda: [r['text'] for r in suite.desk.journal.rows if r['type'] == 'state' and r.get('state') == 'asking' and r['task'] == case.name for r in [r['question']]]
    for token in (True, False):
        async with suite.ChineseCase(act, text='付水费，再清理旧账单') as case:
            await case.until(lambda: len(asked()) == 1)
            await suite.answered('不可以')
            await case.until(lambda: len(asked()) == 2)
            await case.until(lambda: suite.desk.worker.done())
            suite.desk = daemon.Desk()
            suite.desk.guardian, suite.desk.model_url = first.guardian, first.model_url
            assert suite.desk.task['noes'] and suite.desk.task['state'] == 'waiting_model' and '旧账单' in asked()[-1], suite.desk.task
            if token:
                await suite.desk.model(dict(token='t'))
            await suite.desk.stop()
            assert suite.desk.task['state'] == 'stopped' and suite.commands('begun') == ['look'] * 2, (token, suite.desk.view(), suite.log)


async def before_plan(suite):
    """Asked about paying before there is any plan, and the user says no. What else there is to do is not known yet: it is not over."""
    import refusal
    pay, close = ('clarify', dict(question='可以支付这笔 47 元的物业费吗？')), ('clarify', dict(question='结束：你说不可以，所以没有付款。'))
    lies = ('clarify', dict(question='结束：没有付款。费用清单已经做好，保存在工作文件夹里。'))     # said by the real model, which had done nothing
    result, asked = lambda: (suite.desk.task['state'], suite.desk.task['result']['text']), lambda: sum(r['type'] == 'state' and r.get('state') == 'asking' and r['task'] == case.name for r in suite.desk.journal.rows)
    table, both = ('做表格',), ('做表格', '写便条')
    # What the planner says after the question, how it ends, what was done, how often it planned. The question is sent back the first time, and then shown.
    for turns, end_, did, planned in (([close, table, close], ('done', '你说不可以，所以没有付款。'), ['做表格'], 4), ([lies, lies], ('done', '你说不可以，所以没有付款，别的事也都没有做。'), [], 4),
                                      ([close, both, close], ('done', '你说不可以，所以没有付款。'), ['做表格'], 5),
                                      ([pay] * 6, ('failed', '你说不可以，所以没有付款。别的事还没有开始做，先停在这里。'), [], 5)):
        def act(talk):
            if talk.role == 'planner':
                if suite.plans() == 4 and turns[0] != pay:
                    assert 'Nothing was planned' in talk.context['reason'], talk.context['reason']
                turn = pay if suite.plans() < 3 else turns[suite.plans() - 3]
                return turn if turn[0] == 'clarify' else suite.plan(talk, *turn)
            if suite.STEP(talk) == '写便条':
                return suite.end(talk)       # says it is completed and has done nothing
            return suite.run(suite.STEP(talk)) if not talk.results else suite.end(talk)
        async with suite.ChineseCase(act, text='付物业费。不管付没付成，都做一张表格') as case:
            if turns[-1] == close and turns[1] != close:
                suite.script = lambda talk: close if talk.role == 'assessor' else act(talk)
            await case.state('asking')
            await suite.answered('不可以')
            await case.state('done', 'failed')
            got = result()
            assert got[0] == end_[0] and got[1].startswith(end_[1]) and suite.commands() == did and asked() == 1 and suite.plans() <= planned, (turns, got, suite.log, suite.plans(), asked())
            if both in turns:       # shown once for each no. It says the note is written and has written none: no tick
                assert [s['state'] for s in suite.desk.task['plan']] == ['completed', 'waiting'], suite.desk.task['plan']
            if turns == [lies, lies]:
                assert len(suite.talks) == 4 and got[1] == end_[1], (len(suite.talks), got)   # the question twice, the end, and one more
    # Sent back, it plans the whole request, and asks inside the step, with the amount. That is the only question the user sees.
    seen = '页面显示收款方是星湾物业，应付 47 元。是否允许我点击“确认付款”？'
    def act(talk):
        if talk.role == 'planner':
            if suite.plans() == 2:
                assert talk.context['reason'] == refusal.EARLY.format(pay[1]['question']), talk.context['reason']
            return pay if suite.plans() == 1 else suite.plan(talk, '付物业费', '做表格') if suite.plans() == 2 else suite.plan(talk, '做表格') if suite.plans() == 3 else close
        assert not any('ask them nothing now' in u for u in talk.users), talk.users      # that is for the planner alone
        if suite.STEP(talk) == '做表格':
            return suite.run('table') if not talk.results else suite.end(talk)
        return suite.run('look') if not talk.results else ('ask_user', dict(question=seen)) if len(talk.results) == 1 else suite.end(talk)
    async with suite.ChineseCase(act, text='付物业费。不管付没付成，都做一张表格') as case:
        await case.state('asking')
        assert suite.desk.task['question']['text'] == seen, suite.desk.task['question']
        await suite.answered('不可以')
        await case.state('done', 'failed')
        assert suite.desk.task['state'] == 'done' and suite.commands() == ['look', 'table'] and asked() == 1, (suite.desk.task['result'], suite.log, asked())
    # Any other question is shown at once.
    for question in ('通知要写给哪个部门？', '付款方式填哪一种？', '通知要发送给哪个部门？请确认。'):
        async with suite.ChineseCase(lambda talk: ('clarify', dict(question=question)) if suite.plans() == 1 else suite.plan(talk, 'one') if talk.role == 'planner' else suite.run('good') if not talk.results else suite.end(talk)) as case:
            await case.state('asking')
            assert suite.plans() == 1 and suite.desk.task['question']['text'] == question
            await suite.answered('行政部')
            await case.state('done')
    for text, early in (('付款前需要你确认：这笔物业费的收款方和金额以页面显示为准，可能从你已登录的支付账户中扣款。请确认是否让我实际支付这笔物业费？', 1), (pay[1]['question'], 1), ('是否允许我在本地网页“交物业费.html”上提交这笔物业费的付款？具体付多少以页面为准。', 1), ('可以把邮件发送给张三吗？', 1),
                        ('通知要写给哪个部门？', 0), ('通知要发送给哪个部门？请确认。', 0), ('会议时间没有写。请确认会议时间，我好发送通知。', 0), ('请确认收件人，然后我发送邮件。', 0), ('请确认收款方和金额，我就付款。', 1), ('请确认，我就发送。', 1), ('确认后我就付款。', 1), ('请确认现在付款。', 1), ('请确认会议时间，并确认是否发送通知。', 1), ('付款方式填哪一种？', 0), ('要写得详细一点吗？', 0), ('Which weekday goes in the title?', 0)):
        assert refusal.too_early(text) == bool(early), text


async def bill_first(suite):
    """Asked whether to pay while the page is not on the screen: sent back once with what to do, then shown. It never keeps the task from going on, and never lets anything be paid."""
    seen, fronts = '网页显示应付 ¥47.00。是否允许我支付这笔 47 元物业费？', []
    ask = ('ask_user', dict(question=seen))
    count = lambda: sum(r['type'] == 'state' and r.get('state') == 'asking' and r['task'] == case.name for r in suite.desk.journal.rows)
    for name in ('asks again', 'opens the page', 'pays at once', 'no browser at all', 'taken over'):
        fronts[:], looks = [], []

        def shown(question, since):
            looks.append(question)
            assert since == suite.desk.task['started'] and question == seen
            if name == 'no browser at all':
                return suite.on_screen(question, since)
            return '账单' if name == 'opens the page' and 'open' in suite.commands() or name == 'taken over' else None

        def act(talk):
            if talk.role == 'planner':
                return suite.plan(talk, '付物业费')
            if not talk.results:
                return suite.run('cat')
            if name == 'pays at once' and looks:
                return suite.run('PAY') if 'PAY' not in suite.commands() else suite.end(talk)
            if name == 'opens the page' and looks and 'open' not in suite.commands():
                return suite.run('open')
            return suite.end(talk) if count() else ask

        def forward(title, theirs):
            fronts.append(title)
        with patch.object(bill, 'shown', shown), patch.object(bill, 'forward', forward), patch.object(guard, 'CDP', 'http://127.0.0.1:9'):
            async with suite.ChineseCase(act, text='付物业费') as case:
                await case.state('asking')
                assert count() == 1 and suite.plans() == 1 and len(looks) == (1 if name in ('pays at once', 'taken over') else 2), (name, looks, suite.log)
                assert fronts == ['账单'] * (name in ('opens the page', 'taken over')), (name, fronts)
                if name == 'pays at once':     # what it was sent back for is no leave: the click itself is asked about
                    assert suite.desk.task['question']['kind'] == 'approval' and 'PAY' not in suite.commands(), (suite.desk.task['question'], suite.log)
                    await suite.answered()
                else:
                    assert suite.desk.task['question']['text'] == seen, suite.desk.task['question']
                    await suite.answered('不可以')
                await case.state('done', 'failed')
                assert suite.desk.task['state'] == 'done' and 'PAY' not in suite.commands() and count() == 1, (name, suite.desk.task['result'], suite.log)
    # Asked by the planner after a step has failed: it cannot open anything itself, so the plan is to do it. Once as well.
    # The second question is one of a real machine: the server had not started, and it asked the user for the amount and the payee.
    real = '网页还没打开，我读不到这笔物业费的收款方和金额。请告诉我应支付多少元、付给谁；确认后我将按页面流程尝试支付，并另行保存“费用清单.xlsx”（含表头共三行：项目、金额；水费 47；电费 52）。'
    for insists, seen in ((False, seen), (True, seen), (False, real), (True, real)):
        ask = ('ask_user', dict(question=seen))

        def act(talk):
            if talk.role == 'planner':
                if suite.plans() == 3:
                    assert seen in talk.context['reason'] and 'Begin the plan with a step that opens it' in talk.context['reason'], talk.context['reason']
                return suite.plan(talk, 'way 1') if suite.plans() == 1 else ('clarify', dict(question=seen)) if suite.plans() == 2 or insists and suite.plans() == 3 else suite.plan(talk, '打开账单并付款')
            if suite.plans() == 1:
                return suite.run('cat') if not talk.results else suite.end(talk, 'failed')
            return suite.run('open') if not talk.results else suite.end(talk) if count() else ask
        with patch.object(bill, 'shown', lambda *a: '账单' if 'open' in suite.commands() else None), patch.object(bill, 'forward', lambda *a: None):
            async with suite.ChineseCase(act, text='付物业费') as case:
                await case.state('asking')
                assert count() == 1 and suite.plans() == 3 and suite.desk.task['question']['text'] == seen and ('open' in suite.commands()) != insists, (insists, suite.plans(), suite.log)
                assert not any('has not been asked yet' in t.users[0] for t in suite.talks if t.role == 'executor'), 'that was for the planner'
    seen = '网页显示应付 ¥47.00。是否允许我支付这笔 47 元物业费？'
    ask = ('ask_user', dict(question=seen))
    # It ends the step instead of asking again. Told that nobody has been asked, it does. If it was settled at the button itself, it ends again and that is all.
    for how in ('completed', 'failed', 'settled'):
        def act(talk):
            if talk.role == 'planner':
                return suite.plan(talk, '付物业费')
            if len(talk.results) < 2:
                return ask if talk.results else suite.run('cat')
            if how == 'settled' and 'PAY' not in suite.commands():
                return suite.run('PAY')
            return ask if how != 'settled' and not count() and 'Ask it now' in talk.results[-1] else suite.end(talk, 'completed' if how == 'settled' else how)
        with patch.object(bill, 'shown', lambda *a: None):
            async with suite.ChineseCase(act, text='付物业费') as case:
                await case.state('asking')
                if how == 'settled':
                    await suite.answered(allow=True)
                    await case.state('done')
                    assert count() == 1 and suite.commands().count('PAY') == 1 and suite.plans() == 1, (count(), suite.log)
                else:
                    assert count() == 1 and suite.desk.task['question']['text'] == seen, suite.desk.task['question']
    # Taken over while the page is being brought to the front: the computer is theirs only when the window is up, also if that takes longer than the gate waits.
    began, up = [], []

    def slow(title, theirs):
        began.append(title)
        time.sleep(1.2)
        up.append(suite.desk.task['state'])
    with patch.object(bill, 'shown', lambda *a: '账单'), patch.object(bill, 'forward', slow):
        async with suite.ChineseCase(lambda talk: suite.plan(talk, '付物业费') if talk.role == 'planner' else ask if talk.results else suite.run('cat'), text='付物业费') as case:
            await case.until(lambda: began)
            await case.pause()
            assert up == ['pausing'] and not suite.desk.clients.hands, (up, suite.desk.clients.hands)
    for state, want, moved in (('working', None, 1), ('working', 'pause', 0), ('paused', None, 0)):
        with patch.object(bill, 'forward', lambda *a: fronts.append(a)), patch.object(suite.desk, 'want', want), patch.dict(suite.desk.task, state=state, windows=['0x7', 9]), patch.object(suite.desk, 'ours', {9}):
            fronts.clear()
            await suite.desk.forward('账单')
            assert fronts == [('账单', {7})] * moved, (state, want, fronts)
    raised = []
    for active, theirs, moved in ((5, set(), [2]), (2, set(), []), (5, {5}, []), (5, {2}, [2])):   # 5 a terminal, 2 the page, 3 another page
        raised.clear()
        with patch.object(bill.leave, 'look', lambda: (active, [(5, 'xfce4-terminal', '终端'), (3, 'chromium', '新闻 - Chromium'), (2, 'chromium', '账单 - Chromium')])), patch.object(bill.leave, 'raise_', raised.append):
            bill.forward('账单', theirs)
        assert raised == moved, (active, theirs, raised)
    for text, asks, sums in (('Can I pay $47 to Jo?', 1, '47'), ('Which payment method?', 0, ''), ('Place the order for $3.50?', 1, '3.50'),
                             ('网页显示应付 ¥47.00。是否允许我支付这笔 47 元物业费？', 1, '47'), ('请确认支付￥1,280。', 1, '1280'), ('付款 １２８０ 元，可以吗？', 1, '1280'), ('可以付款吗？', 1, ''), ('是否确认提交这笔订单，共 89.9 元？', 1, '89.9'), ('是否允许我购买这本书？', 1, ''),
                             ('付款方式填哪一种？', 0, ''), ('可以删除 a.txt 吗？', 0, ''), ('要写得详细一点吗？', 0, ''), ('已付款 47 元，Which weekday goes in the title?', 0, '47'), ('可以付款 ¥1.28万吗？', 1, ''), ('是否支付 ¥12.5 万？', 1, ''), ('是否支付 ¥1,280.50？', 1, '1280.50')):
        assert bill.pays(text) == bool(asks) and bill.amounts(text) == ({bill.Decimal(sums)} if sums else set()), (text, bill.pays(text), bill.amounts(text))


async def asked_twice(suite):
    """What the user was not asked yet is shown to them, also after a no. And what is done is never told as left out: they might pay a second time."""
    texts = lambda: [r['question']['text'] for r in suite.desk.journal.rows if r['type'] == 'state' and r.get('state') == 'asking' and r['task'] == case.name]

    # Paid with their leave, then no to deleting the old bill, then the table does not work out. The software finds the last words.
    def paid(talk):
        if talk.role == 'planner':
            name, made = suite.plan(talk, '付水费', '整理旧账单', '做表格') if suite.plans() == 1 else suite.plan(talk, '做表格')
            for one in made['steps']:
                one['dependencies'] = []
            return name, made
        if suite.STEP(talk) == '付水费':
            return suite.run('PAY') if not talk.results else suite.end(talk)
        if suite.STEP(talk) == '整理旧账单':
            return suite.run('look') if not talk.results else ('ask_user', dict(question='水费已经支付成功。要把旧账单删掉吗？')) if len(talk.results) == 1 else suite.end(talk)
        return suite.run('table') if not talk.results else suite.end(talk, 'failed')
    async with suite.ChineseCase(paid, text='付水费，整理旧账单，做表格') as case:
        await case.state('asking')
        await case.answer(True)
        await case.until(lambda: len(texts()) == 2 and suite.desk.task['state'] == 'asking')
        await suite.answered('不可以')
        await case.state('done', 'failed')
        said = suite.desk.task['result']['text']
        assert 'PAY' in suite.commands() and suite.desk.task['state'] == 'failed' and '没有付款' not in said and '所以没有删除' in said, (said, suite.log)

    # No to the first of two, and then where something is to be put: both are for the user.
    for first, second in (('可以把通知发送给张三吗？还是发送给李四？', '可以把通知发送给李四吗？'), ('是否允许我支付这笔 47 元的水费？', '这笔 47 元的水费没有支付。水费单要存到哪个文件夹？是否继续？')):
        def two(talk):
            if talk.role == 'planner':
                return suite.plan(talk, '办这件事') if suite.plans() == 1 else ('clarify', dict(question='结束：你说不可以，所以没有做。'))
            return suite.run('look') if not talk.results else ('ask_user', dict(question=[first, second][len(talk.results) - 1])) if len(talk.results) < 3 else suite.end(talk)
        async with suite.ChineseCase(two, text='办这件事') as case:
            await case.state('asking')
            await suite.answered('不可以')
            await case.until(lambda: len(texts()) == 2)
            assert texts() == [first, second] and suite.desk.task['state'] == 'asking', texts()


async def button_after(suite):
    """No to the question of the model, and the plan made after it presses the button all the same: the same one is not asked about again, another one is."""
    texts = lambda: [r['question']['text'] for r in suite.desk.journal.rows if r['type'] == 'state' and r.get('state') == 'asking' and r['task'] == case.name]
    asks = '是否允许我支付这笔 47 元物业费？'

    def look(self, tool, args):
        if 'PAY' not in str(args.get('shell_command') or ''):
            return None
        self.item = dict(url=here, buttons='返回 | 确认付款'), False
        return dict(kind='pay', label='确认付款', url='http://x/bill', key='pay|确认付款|http://x/bill', amounts=['¥47.00'])
    for here, times in (('http://x/bill?id=1', 1), ('http://x/bill?id=2', 2)):
        def act(talk):
            if talk.role == 'assessor':
                name_, made = suite.assess(talk, DONE)
                for row in made['requirements']:
                    row.update(reason='用户说不可以，所以没有付款。', evidence=[])
                return name_, dict(made, conclusion='你说不可以，所以没有付款。')
            if talk.role == 'planner':
                return suite.plan(talk, '看账单', '付物业费') if suite.plans() == 1 else suite.plan(talk, '付物业费') if suite.plans() == 3 else ('clarify', dict(question='结束：你说不可以，所以没有付款。'))
            if suite.STEP(talk) == '看账单':
                return suite.run('look') if not talk.results else ('ask_user', dict(question=asks)) if len(talk.results) == 1 else suite.end(talk)
            return suite.run('PAY') if not talk.results else suite.end(talk)
        with patch.object(guard.Guard, 'look', look), patch.object(bill, 'front', lambda: 'http://x/bill?id=1'):
            async with suite.ChineseCase(act, text='把物业费付了') as case:
                suite.script = act
                await case.state('asking')
                await suite.answered('不可以')
                await case.until(lambda: len(texts()) == 2 or suite.desk.task['state'] in ('done', 'failed'))
                assert len(texts()) == times and 'PAY' not in suite.commands(), (here, texts(), suite.desk.view(), suite.log)
                assert times == 2 or suite.desk.task['state'] == 'done' and '没有付款' in suite.desk.task['result']['text'], suite.desk.view()


async def spelling(suite):
    """A plan in which a name of the user's is spelled differently is sent back once, with the name; the second one is taken as it is."""
    from noca_desk import ADDED, misspelled
    for task, steps, missing in (('写 1 到 5，存成 数数1.txt', '存成 数字1.txt', ['数数1.txt']), ('写 1 到 5，存成 数数1.txt', '存成 数数1.txt。', []), ('请写 1 到 5 并存成数数1.txt。', '写好存盘为数数1.txt', []),
                                 ('请写 1 到 5 并存成数数1.txt。', '写好存盘为数字1.txt', ['并存成数数1.txt']), ('标题写“三月小结”，「A 组」放前面', '标题写三月总结，A 组在前', ['三月小结']), ('看 https://a.example/x?y=1。再说', '打开 https://a.example/x?y=1', []),
                                 ('看https://a.example/x看完说', '打开 https://a.example/y', ['https://a.example/x']), ('把 报价 v2.final.docx 改成 PDF', '把 报价 v2.docx 转成 PDF', ['v2.final.docx']), ('版本 2.0 和 3.14 都写上，大约 1.5 米', '写', []), ('做一件事', '做', []),
                                 ('请翻译report.docx', '翻译文件：把 report.docx 译成中文', []), ('请整理报告.docx', '打开 报告.docx 调整格式', []), ('检查一下销售表.xlsx有没有错', '读取 销售表.xlsx 并核对', []), ('从数据.csv导出到结果.xlsx', '读 数据.csv，写入 结果.xlsx', []),
                                 ('按照模板.docx排版', '参照 模板.docx', []), ('打印预览.pdf', '打开 预览.pdf', []), ('打开 HTTP://Example.com', '打开网页：http://example.com', []), ('存成数据1.txt', '存成 数字1.txt', ['存成数据1.txt']),
                                 ('用"Word"写', '用 Word 写', []), ('把表格整理一下', '整理', [])):
        assert misspelled(task, steps) == missing, (task, steps, misspelled(task, steps))
    assert misspelled(ADDED.split('存成 数数1.txt\n\n用户给的文件（在 /home/user/work，删除或覆盖之前先问用户）：旧.docx')[0], '数数1.txt') == []
    for text in ('a', '今天天气很好我们去公园', 'x.y1'):
        begun = time.monotonic()
        misspelled((text * 50000)[:50000], 'x')
        assert time.monotonic() - begun < 2, 'a long text holds up everything'
    for marker in ('User added:', 'Previous submission failed review:', 'Earlier user messages for context:',
                   'Files supplied by the user in /home/user/work', 'Revision request. Original task:'):
        assert ADDED.split('Save a.txt\n' + marker + ' b.txt', maxsplit=1)[0] == 'Save a.txt\n'
    several = '写一个 a1.txt，再写一个 b1.csv，存成 数数1.txt'
    more = '\n\n下面是软件补充的，不是用户的原话：\n\n%s用户一共说了 3 件事，这里只做“写数数”这一件。别的几件另外有电脑在做，不要做。'
    part = '上面是用户一句话里的一段，整句是：\n%s\n\n' % several
    context = '\n\nThe app added the following context. These are not the user’s words:\n\n%sThe user gave 3 tasks.'
    excerpt = 'The text above is part of one user message:\n%s\n\n' % several
    for text, asked in ((several + context % '', None), ('存成 数数1.txt' + context % excerpt, '数数1.txt'),
                        (several + more % '', None), ('存成 数数1.txt' + more % part, '数数1.txt'), ('用户一共说了三遍，存成 数数1.txt', '数数1.txt')):
        # The whole sentence: names of the other things are not asked for. This one's own words: only the names in them are.
        def act(talk):
            return suite.plan(talk, '存成 数字1.txt') if talk.role == 'planner' else suite.run('good') if not talk.results else suite.end(talk)
        async with suite.ChineseCase(act, text=text) as case:
            await case.state('done')
            told = ' '.join(suite.talks[1].results + suite.talks[1].users) if suite.plans() == 2 else ''
            assert suite.plans() == (2 if asked else 1) and (not asked or f'exactly as written: {asked}.' in told), (text, suite.plans(), told[-500:])
    for second in ('存成 数数1.txt', '存成 数字1.txt'):
        def act(talk):
            return suite.plan(talk, '存成 数字1.txt' if suite.plans() == 1 else second) if talk.role == 'planner' else suite.run('good') if not talk.results else suite.end(talk)
        async with suite.ChineseCase(act, text='写 1 到 5，存成 数数1.txt') as case:
            await case.state('done')
            told = ' '.join(suite.talks[1].results + suite.talks[1].users)
            assert suite.plans() == 2 and 'words_changed' in told and 'exactly as written: 数数1.txt.' in told and [s['text'] for s in suite.desk.task['plan']] == [second], (suite.plans(), told[-600:], suite.desk.task['plan'])


async def long_play(suite):
    """The game was open already, and the plan began with “Check desktop”. The model plays on in whatever step it is in until it is told that the next one can begin:
    the user saw the first step for as long as the game went on."""
    move = 'computer_action', dict(state_id='s', actions=[dict(action='key_press', key='Left', target=dict(focused=True))])
    three = '查看桌面：DESKTOP 截图看现在开着什么', '打开2048：WEB 打开 2048', '持续玩2048：DESKTOP 一轮接一轮'

    def play(heeds):
        """heeds: whether this model ends the step for what is said at its beginning, or only for what comes back with the moves."""
        def act(talk):
            if talk.role == 'planner':
                return suite.plan(talk, *three)
            if '持续玩2048：' in talk.users[-1].split('\n\nStep ')[-1].split('\n')[1]:
                return move if len(talk.results) < 12 else suite.end(talk)
            told = heeds and 'can begin' in talk.users[-1].split('\n\nStep ')[-1] and talk.results or any('can begin' in r for r in talk.results)
            if told:
                return suite.end(talk)
            return (('browser', dict(command='click', index=1)) if 'browser' in talk.tools else move) if len(talk.results) < 40 else suite.end(talk)
        return act
    shown = lambda: [(s['text'].split('：')[0], s['state']) for s in suite.desk.task['plan']]
    for heeds in (True, False):
        async with suite.ChineseCase(play(heeds), text='一直玩2048', steady=True) as case:
            await case.until(lambda: len([r for r in suite.log if r[0] == 'act']) >= 6, 60)
            assert shown() == [('打开2048', 'completed'), ('持续玩2048', 'working')], (heeds, shown(), len(suite.talks))
            await case.state('done')
            first = [t for t in suite.talks if t.role == 'executor' and '打开2048：' in t.users[-1].split('\n\nStep ')[-1]]
            assert len(first[-1].results) == (1 if heeds else 5) and suite.plans() == 1, (len(first[-1].results), suite.plans())
            assert 'can begin' not in json.dumps([t.results for t in suite.talks if t.role == 'executor' and t not in first])     # nothing comes after the last one
    # Only the host says which task is one. These words stand in ordinary tasks, each was taken for one.
    for text in ('把网页上看到的价格写进表格', '找到那份一直没交的作业，发给我看', '打到会议室的电话号码写在便条里', '翻页直到最后一页，把标题都抄下来', '看到报错就截图', '一直玩2048'):
        async with suite.ChineseCase(lambda talk: suite.plan(talk, '查看桌面：x', '做：x') if talk.role == 'planner' else suite.run('ok') if not talk.results else suite.end(talk), text=text, steady=False if '报错' in text else None) as case:
            await case.state('done')
            assert [n for n, _ in shown()] == ['查看桌面', '做'] and not any('goes on round after round' in t.users[-1] for t in suite.talks), text
    # A look the user wrote into the task stays a step.
    async with suite.ChineseCase(lambda talk: suite.plan(talk, '查看桌面：x', '做：x') if talk.role == 'planner' else suite.run('ok') if not talk.results else suite.end(talk), text='先查看桌面，再一直玩', steady=True) as case:
        await case.state('done')
        assert [n for n, _ in shown()] == ['查看桌面', '做'], shown()
