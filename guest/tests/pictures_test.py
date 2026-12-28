"""An answer lost in thought is asked for again without thinking, everything else once: python3 tests/pictures_test.py   (needs httpx, starlette, pillow)
With NOCA_KIT also: the wording about the grid is still the one NOCA uses."""
import asyncio
import json
import os
import sys
from pathlib import Path

import httpx

sys.path[:0] = [str(Path(__file__).resolve().parent.parent)]
import pictures

LOST = dict(choices=[dict(finish_reason='length', message=dict(content=None, reasoning='...'))])
HALF = dict(choices=[dict(finish_reason='length', message=dict(content=None, tool_calls=[1]))])
CUT = dict(choices=[dict(finish_reason='length', message=dict(content='half'))])
GOOD = dict(choices=[dict(finish_reason='tool_calls', message=dict(content=None, tool_calls=[1]))])


async def ask(body, *answers):
    seen, answers = [], list(answers)

    def relay(request):
        seen.append(json.loads(request.content))
        status, answer = answers.pop(0)
        if hasattr(answer, '__aiter__'):
            return httpx.Response(status, content=answer, headers={'content-type': 'text/event-stream'})
        return httpx.Response(status, json=answer)
    real = httpx.AsyncHTTPTransport
    pictures.httpx.AsyncHTTPTransport = lambda **_: httpx.MockTransport(relay)
    try:
        app = pictures.app('unix:/none')
    finally:
        pictures.httpx.AsyncHTTPTransport = real
    done = asyncio.Event()
    sent, first = [], [dict(type='http.request', body=json.dumps(body).encode(), more_body=False)]

    async def receive():
        if first:
            return first.pop()
        await done.wait()

    async def send(message):
        sent.append(message)
    await app(dict(type='http', method='POST', path='/fit/chat/completions', raw_path=b'', query_string=b'', headers=[], http_version='1.1', scheme='http', server=('x', 1)), receive, send)
    return seen, sent[0]['status'], json.loads(b''.join(m.get('body', b'') for m in sent[1:]))


async def main():
    deep = dict(model='deepseek/x', messages=[])
    seen, status, answer = await ask(deep, (200, LOST), (200, GOOD))
    assert [s.get('reasoning_effort') for s in seen] == [None, 'none'] and status == 200 and answer == GOOD
    seen, _, answer = await ask(dict(deep, max_completion_tokens=2500), (200, HALF), (200, GOOD))
    assert answer == GOOD and 'max_completion_tokens' not in seen[1] and seen[1]['max_tokens'] == 8192     # half a plan is no plan, and the second one has room
    seen, _, answer = await ask(deep, (200, LOST), (200, LOST))
    assert len(seen) == 2 and answer == LOST                       # once more, never endlessly
    for body, reply in ((deep, (200, GOOD)), (deep, (200, CUT)), (deep, (429, dict(error=1))), (dict(deep, model='other/x'), (200, LOST)), (dict(deep, reasoning_effort='none'), (200, LOST))):
        seen, status, answer = await ask(body, reply)
        assert len(seen) == 1 and (status, answer) == reply
    seen, status, _ = await ask(deep, (200, LOST), (402, dict(error=1)))
    assert status == 402                                           # out of money on the second one is said, not hidden
    raw = ('\n\n<｜DSML｜ calls>\n<｜DSML｜ invoke name="act">\n<｜DSML｜ parameter name="state" string="true">s_1</｜DSML｜ parameter>\n'
           '<｜DSML｜ parameter name="actions" string="false">[{"text": "Vendor\tPrice\nAcme"}]</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>')
    words = dict(choices=[dict(finish_reason='stop', message=dict(content=raw))])
    offer = dict(deep, tools=[dict(function=dict(name='act'))])
    _, _, answer = await ask(offer, (200, words))
    call = answer['choices'][0]['message']['tool_calls'][0]['function']
    assert call['name'] == 'act' and json.loads(call['arguments']) == dict(state='s_1', actions=[dict(text='Vendor\tPrice\nAcme')]) and answer['choices'][0]['finish_reason'] == 'tool_calls'
    for text in (raw.replace('"act"', '"other"'), raw.replace(']<', '<'), raw + ' and so on', raw[:-20], 'plain words'):   # not offered, not readable, only quoted, cut off
        odd = dict(choices=[dict(finish_reason='stop', message=dict(content=text))])
        assert (await ask(offer, (200, odd)))[2] == odd, text


def bit(text=None, call=None, args=None, finish=None, **more):
    calls = {} if call is None else dict(tool_calls=[dict(index=call, **dict(id=f'c{call}') if args[:1] == '{' else {}, function=dict(**dict(name='assess') if args[:1] == '{' else {}, arguments=args))])
    return dict(id='x', model='m', choices=[dict(index=0, delta=dict(content=text, **calls), finish_reason=finish)], **more)


async def listening():
    """The check at the end: the first call that fits is the answer, and what would come after it is not waited for."""
    form = dict(type='object', required=['conclusion', 'requirements'], properties=dict(conclusion=dict(type='string', minLength=1), requirements=dict(type='array', minItems=1, items={'$ref': '#/$defs/One'})), **{'$defs': dict(
        One=dict(type='object', required=['requirement_id', 'status', 'reason'], properties=dict(requirement_id=dict(type='string'), status=dict(type='string', enum=['satisfied', 'unmet']), requirement=dict(anyOf=[dict(type='string'), dict(type='null')]))))})
    row = dict(requirement_id='r1', status='satisfied', reason='x', requirement=None)
    made = lambda n, **change: json.dumps(dict(conclusion=f'attempt {n}', requirements=[{k: v for k, v in dict(row, **change).items() if v != 'gone'}]), ensure_ascii=False)
    for change, ok in ((dict(), 1), (dict(reason='gone'), 0), (dict(status='maybe'), 0), (dict(requirement=5), 0)):
        assert pictures.fits(json.loads(made(1, **change)), form) == bool(ok), change
    assert not pictures.fits(dict(conclusion='', requirements=[row]), form) and not pictures.fits(dict(conclusion='x', requirements=[]), form) and not pictures.fits([], form)
    body = dict(model='deepseek/x', messages=[], reasoning_effort='none', tools=[dict(function=dict(name='assess', parameters=form)), dict(function=dict(name='clarify', parameters=dict(type='object')))])
    taken = []

    def events(rows):
        async def come():
            for r in rows:
                taken.append(r)
                yield f': waiting\n\ndata: {json.dumps(r)}\n\n'.encode()
            yield b'data: [DONE]\n\n'
        return come()
    whole = lambda n, at, **change: [bit(call=at, args=made(n, **change)[:30]), bit(call=at, args=made(n, **change)[30:])]
    usage = dict(usage=dict(prompt_tokens=7, completion_tokens=8))
    circle, end_ = [bit('You tried to call a tool, but the tool is not available. ')] * 400, [bit(finish='tool_calls', **usage)]
    told = lambda answer: [json.loads(c['function']['arguments'])['conclusion'] for c in answer['choices'][0]['message'].get('tool_calls') or ()]
    for rows, calls, most, asked in ((whole(1, 0) + end_, ['attempt 1'], 3, 1), (whole(1, 0) + whole(2, 1) + whole(3, 2) + end_, ['attempt 1'], 3, 1), (whole(1, 0) + circle, ['attempt 1'], 8, 1), (whole(1, 0, reason='gone') + whole(2, 1) + whole(3, 2), ['attempt 2'], 5, 1),
                                     (whole(1, 0, reason='gone') + end_, ['attempt 1'], 3, 1), ([bit('OK, ')] + whole(1, 0) + end_, ['attempt 1'], 4, 1), (whole(1, 0) + [bit(call=0, args=' ' * 50)] * 200, ['attempt 1'], 8, 1), (whole(1, 0) + whole(2, 0) + end_, ['attempt 1'], 5, 1), (circle + whole(1, 0), [], 100, 2)):
        taken.clear()
        seen, status, answer = await ask(body, *[(200, events(rows))] * 1, *[(200, events(rows))] * (asked - 1))
        assert status == 200 and len(seen) == asked and all(s['stream'] for s in seen) and told(answer) == calls and {c['function']['name'] for c in answer['choices'][0]['message'].get('tool_calls') or ()} <= {'assess'} and len(taken) <= most, (calls, told(answer), len(taken), len(seen))
        if rows[-1:] == end_ and len(taken) == len(rows):
            assert answer['usage'] == usage['usage'] and answer['choices'][0]['finish_reason'] == 'tool_calls'
    seen, status, answer = await ask(body, (402, dict(error=dict(code='task_budget_exhausted'))))
    assert (status, answer['error']['code'], len(seen)) == (402, 'task_budget_exhausted', 1)
    assert (await ask(body, (200, events([bit('half'), dict(error=dict(code=500))]))))[1] == 502
    seen, _, _ = await ask(dict(body, tools=[dict(function=dict(name='propose_plan'))]), (200, GOOD))
    assert 'stream' not in seen[0]


async def pixels():
    """The model is asked for and answers in pixels of the picture it sees; NOCA sends and gets thousandths."""
    def shot(state, wide, high, seen):
        return dict(role='tool', tool_call_id='c', content=json.dumps(dict(observation_id=seen, result=dict(ok=True, data=dict(state=dict(header=dict(state_id=state), geometry=dict(
            image_width_px=wide, image_height_px=high, capture_bounds_desktop_px=dict(x=0, y=0, width=wide, height=high))))))))

    def call(name, **given):
        return dict(id='c', type='function', function=dict(name=name, arguments=json.dumps(given)))

    def click(state, x, y, space='capture_px'):
        return call('computer_action', state_id=state, actions=[dict(action='click', target=dict(point=dict(space=space, x=x, y=y)))])
    tools = [dict(type='function', function=dict(name=n, description='', parameters=dict(properties=dict(x=dict(maximum=1000))))) for n in ('computer_action', 'zoom_screenshot')]
    landed = dict(role='tool', tool_call_id='c', content=json.dumps(dict(observation_id='o3', result=dict(ok=True, data=dict(base_state_id='s1', results=[dict(
        execution=dict(source_coordinates=dict(space='capture_px', x=2560 * .5, y=1440 * .9), desktop_coordinates=dict(x=1280, y=1296)), successor=dict(state_id='s3', visual=dict(geometry=dict(image_width_px=2560, image_height_px=1440))))])))))
    zoom = dict(role='tool', tool_call_id='c', content=json.dumps(dict(observation_id='o4', result=dict(source_observation='o1', coordinate_mapping=dict(origin_x=500, origin_y=500, grid_units_per_crop_unit_x=.25, grid_units_per_crop_unit_y=.25), note='0-1000 grid'))))
    body = dict(model='deepseek/x', reasoning_effort='none', tools=tools, messages=[shot('s1', 2560, 1440, 'o1'), dict(role='assistant', content=None, tool_calls=[click('s1', 500, 900)]), landed, shot('s2', 600, 800, 'o2'), zoom])
    told = dict(choices=[dict(finish_reason='tool_calls', message=dict(content=None, tool_calls=[click('s1', 640, 706), click('s2', 384, 256), click('s3', 1280, 720), click('s1', 640, 706, 'desktop_px'),
        call('zoom_screenshot', observation_id='o2', x=0, y=512, width=384, height=256),
        call('computer_action', state_id='s1', actions=[dict(action='drag', **{'from': dict(region=dict(space='capture_px', x=64, y=72, width=128, height=72)), 'to': dict(point=dict(space='capture_px', x=320, y=360))})])]))])
    seen, _, answer = await ask(body, (200, told))
    messages = [json.loads(m['content']) if m['role'] == 'tool' else m for m in seen[0]['messages']]
    assert messages[0]['result']['data']['state']['geometry'] == dict(image_width_px=1280, image_height_px=720, capture_bounds_desktop_px=dict(x=0, y=0, width=1280, height=720))
    assert json.loads(messages[1]['tool_calls'][0]['function']['arguments'])['actions'][0]['target']['point'] == dict(space='capture_px', x=640, y=648)
    execution = messages[2]['result']['data']['results'][0]['execution']
    assert execution == dict(source_coordinates=dict(space='capture_px', x=640, y=648), desktop_coordinates=dict(x=640, y=648)), execution
    assert messages[4]['result']['coordinate_mapping'] == dict(origin_x=640, origin_y=360, original_pixels_per_crop_pixel_x=.25, original_pixels_per_crop_pixel_y=.25)
    assert 'maximum' not in seen[0]['tools'][1]['function']['parameters']['properties']['x']
    got = [json.loads(c['function']['arguments']) for c in answer['choices'][0]['message']['tool_calls']]
    points = [(g['actions'][0]['target']['point']['x'], g['actions'][0]['target']['point']['y']) for g in got[:4]]
    assert points == [(500, 706 / .72), (500, 250), (1000, 1000), (1280, 1412)], points      # the second in a tall window, shown 768 x 1024; desktop_px becomes real pixels
    assert got[4] == dict(observation_id='o2', x=0, y=500, width=500, height=250), got[4]
    assert got[5]['actions'][0]['from']['region'] == dict(space='capture_px', x=50, y=100, width=100, height=100) and got[5]['actions'][0]['to']['point'] == dict(space='capture_px', x=250, y=500)
    again = dict(body, messages=body['messages'] + [dict(role='assistant', content=None, tool_calls=answer['choices'][0]['message']['tool_calls'])])
    seen, _, _ = await ask(again, (200, told))
    back = [json.loads(c['function']['arguments']) for c in seen[0]['messages'][-1]['tool_calls']]
    assert back == [json.loads(c['function']['arguments']) for c in told['choices'][0]['message']['tool_calls']], back   # it reads its own numbers again
    nodes = dict(state=dict(header=dict(state_id='s9', lane='semantic')), nodes=[dict(ref='@e1', name='File(F)', bounds=dict(x=966.0, y=468.0, width=72.0, height=32.0)), dict(ref='@e2', bounds=None)])
    tree = dict(role='tool', tool_call_id='c', content=json.dumps(dict(observation_id='o9', result=dict(ok=True, data=nodes))))
    enum = dict(type='object', properties=dict(space=dict(enum=['capture_px', 'model_px', 'desktop_px', 'display_px'])))
    forms = [dict(type='function', function=dict(name='computer_action', description='', parameters=dict(x=[enum]))), dict(type='function', function=dict(name='accessibility', description=''))]
    seen, _, answer = await ask(dict(body, tools=forms, messages=[tree]), (200, told))      # alone: the size of the desktop is remembered
    got = json.loads(seen[0]['messages'][0]['content'])['result']['data']['nodes']
    assert got[0]['bounds'] == dict(x=483, y=234, width=36, height=16) and got[1]['bounds'] is None, got
    assert seen[0]['tools'][0]['function']['parameters']['x'][0]['properties']['space']['enum'] == ['capture_px', 'desktop_px'] and 'bounds are pixels' in seen[0]['tools'][1]['function']['description']
    small = dict(role='tool', tool_call_id='c', content=json.dumps(dict(result=dict(data=dict(roots=[dict(kind='desktop', bounds=dict(x=0, y=0, width=1920, height=1080)), dict(kind='window', bounds=dict(x=960, y=540, width=96, height=54))])))))
    seen, _, answer = await ask(dict(body, messages=[small]), (200, told))      # another size of desktop
    assert json.loads(seen[0]['messages'][0]['content'])['result']['data']['roots'][1]['bounds'] == dict(x=640, y=360, width=64, height=36)
    assert json.loads(answer['choices'][0]['message']['tool_calls'][3]['function']['arguments'])['actions'][0]['target']['point'] == dict(space='desktop_px', x=960, y=1059)
    pictures.DESK[0] = (2560, 1440)
    for wrong in ('{"state_id": "s1", "actions": "click"}', 'no json', '{"state_id": "s1", "actions": [{"target": {"point": {"space": "capture_px", "x": "a"}}}]}'):
        odd = dict(choices=[dict(finish_reason='tool_calls', message=dict(content=None, tool_calls=[dict(id='c', type='function', function=dict(name='computer_action', arguments=wrong))]))])
        assert (await ask(body, (200, odd)))[2] == odd
    other = dict(body, model='other/x')
    seen, _, answer = await ask(other, (200, told))
    assert seen[0] == other and answer == told                     # another model is left with the grid
    if os.environ.get('NOCA_KIT'):
        kit = Path(os.environ['NOCA_KIT'])
        sys.path[:0] = [str(kit / 'noca_agent'), *(str(kit / d) for d in ('agent-site',))]
        from noca_agent import interaction, profiles, visual_tools
        from noca_agent.planner import Assessment
        form, one = Assessment.model_json_schema(), dict(requirement_id='r1', requirement='write', status='satisfied', reason='x', evidence=[dict(step_id='s', observation_id='obs-1')])
        for given, ok in ((one, 1), ({k: v for k, v in one.items() if k != 'reason'}, 0), (dict(one, status='done'), 0), (dict(one, evidence=[dict(step_id='s')]), 0), (dict(one, requirement=None, evidence=[]), 1)):   # the reason was left out in the real one
            assert pictures.fits(dict(conclusion='done', requirements=[given]), form) == bool(ok), given
        said = [profiles.profile_instructions('computer_use', 1000), *(profiles._grid_tool(t, 1000).__doc__ for t in (interaction.ComputerInteraction.computer, interaction.ComputerInteraction.computer_action)),
                *(t.__doc__ for t in visual_tools.visual_tools([], 1000))]
        for text in said:
            new = pictures.reworded(text)
            assert new != text and 'grid' not in new and '1000' not in new and 'absolute' not in new, new
asyncio.run(main())
asyncio.run(pixels())
asyncio.run(listening())
print('good')
