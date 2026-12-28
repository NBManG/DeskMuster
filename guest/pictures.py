"""Between NOCA and the relay: gives every screenshot a size at which the model reads positions correctly, passes the rest on.

Measured on 2026-12-26 with deepseek-v4.1-flash-1214 at CoreWeave (tests/coordinates.py): at the four sizes below all points
were right to within 7 pixels. Others are read 15 to 85 pixels too low in part of the picture, 1600 x 900 almost always.
With coordinate_scale 1000 NOCA asks for thousandths of the picture, so stretching it does not change the answer and
the desktop and its windows may have any size.

Without thinking first, this model answers in pixels of the picture it was given, whatever it is told: a third of its clicks landed.
So it is asked for pixels, and Pixels below translates. NOCA, the approvals and the history all keep the thousandths.
Places on the desktop (bounds of windows and buttons, desktop_px) are twice as large as those in the picture. Seeing both kinds, it mixed them
up (tests/bounds.py in the lab), so they too are given and taken in pixels of the picture of the whole desktop.
"""
import asyncio
import base64
import hashlib
import io
import json
import math
import os
import re
import sys
from uuid import uuid4

import httpx
from PIL import Image
from starlette.applications import Starlette
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

SIZES = [(1280, 720), (1024, 768), (768, 1024), (720, 1280)]
GRID = 1000
MOST, RECENT = 10**9, 40   # bytes of screenshots one task may keep; the latest stay in any case
# An old one is not removed but becomes this grey dot: NOCA does not go on with a task when a file it wrote is missing.
DOT = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==')
KEEP = {}   # picture -> resized picture, None if it was right already, as nearly all are (noca_desk.py, 18); every request repeats all earlier pictures, and identical bytes keep the provider's cache


def gone(path):
    """Was this screenshot cleared?"""
    try:
        return os.path.getsize(path) == len(DOT)
    except OSError:
        return True


def small(path, content, when):
    """In one move: whoever has the file open reads the old one to its end. It keeps its date, or it would be one of the latest."""
    part = path.with_name('.' + path.name + '.part')
    part.write_bytes(content)
    os.utime(part, ns=(when, when))
    os.replace(part, path)


def thin(folder, used=(), most=MOST):
    """Once the screenshots of a task take more than this, the oldest are cleared until a fifth of it is free. used: observations that a step or a question rests on."""
    rows = []
    for path in [*folder.glob('obs-*'), *folder.glob('vision-*.json')]:   # the second: a question about one picture, with the picture
        info = path.stat()
        rows.append((info.st_mtime_ns, path.name, path, info.st_size))
    rows.sort()
    total, used = sum(r[3] for r in rows), set(used)
    if total <= most:
        return
    for when, name, path, size in rows[:-RECENT]:
        if total <= most * .8:
            return
        dot = DOT if name.startswith('obs-') else b'[]'
        if size > len(dot) and name.rsplit('-', 1)[0] not in used:
            small(path, dot, when)
            total -= size


def nearest(wide, high):
    return min(SIZES, key=lambda s: abs(math.log(s[0] / s[1] * high / wide)))


def resized(raw):
    """The picture as the model gets it, or None if it has one of the sizes already."""
    with Image.open(io.BytesIO(raw)) as image:
        size = nearest(*image.size)
        if image.size == size:
            return None
        out = io.BytesIO()
        image.convert('RGB').resize(size, Image.LANCZOS).save(out, 'PNG')
        return out.getvalue()


def fitted(url):
    head, _, data = url.partition(',')
    if not head.startswith('data:image/') or not head.endswith(';base64'):
        return url
    key = hashlib.sha256(data.encode()).digest()
    if key not in KEEP:
        made = resized(base64.b64decode(data))
        KEEP[key] = made and 'data:image/png;base64,' + base64.b64encode(made).decode()
        while len(KEEP) > 200:
            del KEEP[next(iter(KEEP))]
    return KEEP[key] or url


def fit(body):
    changed = False
    for message in body.get('messages') or []:
        for part in message.get('content') if isinstance(message.get('content'), list) else []:
            if part.get('type') == 'image_url' and (new := fitted(part['image_url']['url'])) != part['image_url']['url']:
                part['image_url']['url'], changed = new, True
    return changed


WORDS = [   # what NOCA says about its grid (profiles.py, visual_tools.py, interaction.py) -> what is true for the model. pictures_test.py holds this against NOCA itself
    (f'Use a 0-{GRID} grid for capture_px points, regions and zoom_screenshot crops. Both axes run from 0 at the top left to {GRID} at the bottom right of the original screenshot. '
     'Width and height use the same grid. Do not convert to pixels.',
     'capture_px points, regions and zoom_screenshot crops are pixels of the screenshot as you see it, counted from its top left corner. The whole desktop is shown 1280 pixels wide and 720 high; '
     'every screenshot names its own size as image_width_px and image_height_px.'),
    ('Crop grid coordinates', 'Crop pixels'),
    (f'Use the 0-{GRID} grid for capture_px points and regions.', 'capture_px points and regions are pixels of the screenshot as you see it, image_width_px wide and image_height_px high.'),
    (f'a 0-{GRID} screenshot grid', 'pixels of the screenshot as you see it'),
    (f"use the original screenshot's 0-{GRID} grid", 'are pixels of the original screenshot as you saw it'),
    ('Use coordinate_mapping to return to the original grid', 'Use coordinate_mapping to return to pixels of the original screenshot'),
    ('desktop_px for absolute desktop coordinates', 'desktop_px for pixels of the screenshot of the whole desktop, which is also what every bounds is given in'),
    ('For an accessibility snapshot use its refs or desktop_px bounds.', 'To click something from an accessibility snapshot, take a screenshot and use its bounds as desktop_px.'),
    (f'must be within the 0-{GRID} grid', 'must be within image_width_px and image_height_px of the screenshot'),
    (f'must fit within the 0-{GRID} grid', 'must fit within image_width_px and image_height_px of the screenshot')]
DESK = [(2560, 1440)]   # the whole desktop in real pixels, as last seen
SHOWN = {}   # state or observation id -> (real width, real height, width shown, height shown). Kept because older screenshots leave the history


def reworded(text):
    for old, new in WORDS:
        text = text.replace(old, new)
    return text


def number(value):
    value = round(value, 1)
    return int(value) if value == int(value) else value


def is_place(key, item):
    return (key.endswith(('bounds', '_desktop_px')) or key == 'desktop_coordinates') and isinstance(item, dict) and all(type(item.get(k)) in (int, float) for k in ('x', 'y'))


def desktops(node):
    """Sizes of everything that starts at the top left corner of the desktop: a picture or a root."""
    if isinstance(node, list):
        for item in node:
            yield from desktops(item)
    elif isinstance(node, dict):
        for key, item in node.items():
            if (key == 'capture_bounds_desktop_px' or key == 'bounds' and node.get('kind') == 'desktop') and is_place(key, item) and item['x'] == item['y'] == 0:
                if all(type(item.get(k)) in (int, float) and item[k] > 0 for k in ('width', 'height')):
                    yield item['width'], item['height']
            else:
                yield from desktops(item)


def only_two(node):
    """Takes the two units nobody explains to the model out of the form."""
    for item in node.values() if isinstance(node, dict) else node if isinstance(node, list) else ():
        only_two(item)
    if isinstance(node, dict) and isinstance(node.get('enum'), list) and {'capture_px', 'desktop_px'} <= set(map(str, node['enum'])):
        node['enum'] = ['capture_px', 'desktop_px']


class Pixels:
    """One request in thousandths, rewritten to pixels of the pictures in it, and its answer the other way round."""
    def __init__(self, body):
        found = []
        for message in body.get('messages') or []:
            if message['role'] == 'tool' and isinstance(message.get('content'), str) and 'bounds' in message['content']:
                try:
                    found += desktops(json.loads(message['content']))
                except (ValueError, TypeError):
                    pass
        if found:
            DESK[0] = max(found, key=lambda s: s[0] * s[1])
        self.desk = (*DESK[0], *nearest(*DESK[0]))
        for tool in body['tools']:
            tool = tool['function']
            tool['description'] = reworded(tool.get('description') or '')
            if tool['name'] == 'accessibility':
                tool['description'] += '\nbounds are pixels of the screenshot of the whole desktop, not of the screen: the middle of a bounds is the point to click.'
            if tool['name'] == 'computer_action':
                only_two(tool.get('parameters'))
            if tool['name'] == 'zoom_screenshot':   # its limits are those of the grid; NOCA checks the translated numbers
                for key in ('x', 'y', 'width', 'height'):
                    for limit in ('maximum', 'exclusiveMaximum'):
                        tool.get('parameters', {}).get('properties', {}).get(key, {}).pop(limit, None)
        for message in body.get('messages') or []:
            if message['role'] == 'assistant':
                self.calls(message, lambda value, real, shown: number(value * shown / real))
            elif isinstance(message.get('content'), str) and message['role'] != 'user':
                message['content'] = self.result(message['content']) if message['role'] == 'tool' else reworded(message['content'])
            elif message['role'] in ('system', 'developer'):
                for part in message.get('content') or []:
                    if part.get('type') == 'text':
                        part['text'] = reworded(part['text'])

    def calls(self, message, turn):
        for call in message.get('tool_calls') or []:
            call = call['function']
            if call['name'] not in ('computer_action', 'zoom_screenshot'):
                continue
            try:
                given = json.loads(call['arguments'])
                if call['name'] == 'zoom_screenshot':
                    spots, seen = [given], SHOWN.get(given.get('observation_id'))
                else:
                    ends = [a[k] for a in given['actions'] for k in ('target', 'from', 'to') if isinstance(a.get(k), dict)]
                    spots = [s for e in ends for k in ('point', 'region') if isinstance(s := e.get(k), dict) and s.get('space') in ('capture_px', 'desktop_px')]
                    seen = SHOWN.get(given.get('state_id'))
                wide, high = seen[2:] if seen else SIZES[0]
                for spot in spots:
                    across, down = ((self.desk[0], self.desk[2]), (self.desk[1], self.desk[3])) if spot.get('space') == 'desktop_px' else ((GRID, wide), (GRID, high))
                    for key, sides in (('x', across), ('y', down), ('width', across), ('height', down)):
                        if type(spot.get(key)) in (int, float):
                            spot[key] = turn(spot[key], *sides)
            except (ValueError, KeyError, TypeError, AttributeError):
                continue   # not the form NOCA asks for: it refuses the call and says why
            call['arguments'] = json.dumps(given, ensure_ascii=False)

    def result(self, text):
        try:
            data = json.loads(text)
        except ValueError:
            return reworded(text)
        if not isinstance(data, dict):
            return text
        self.placed = False
        last = self.sizes(data, None)
        if last and isinstance(data.get('observation_id'), str):
            SHOWN[data['observation_id']] = last
        while len(SHOWN) > 2000:
            del SHOWN[next(iter(SHOWN))]
        zoom = data.get('result')
        if isinstance(zoom, dict) and isinstance(zoom.get('coordinate_mapping'), dict):
            self.zoomed(zoom)
        elif not last and not self.placed:
            return reworded(text)
        return reworded(json.dumps(data, ensure_ascii=False))

    def place(self, item):
        """From real pixels of the desktop to those of its picture."""
        self.placed = True
        for key, real, shown in (('x', self.desk[0], self.desk[2]), ('y', self.desk[1], self.desk[3]), ('width', self.desk[0], self.desk[2]), ('height', self.desk[1], self.desk[3])):
            if type(item.get(key)) in (int, float):
                item[key] = number(item[key] * shown / real)

    def sizes(self, node, state):
        """Every geometry says how big its picture is for the model; where an action landed is given in the same pixels."""
        last = None
        if isinstance(node, list):
            for item in node:
                last = self.sizes(item, state) or last
        elif isinstance(node, dict):
            head = node.get('header')
            state = head.get('state_id') if isinstance(head, dict) else node.get('state_id') or node.get('base_state_id') or state
            shape = node.get('geometry')
            if isinstance(shape, dict) and type(shape.get('image_width_px')) is int and type(shape.get('image_height_px')) is int:
                wide, high = shape['image_width_px'], shape['image_height_px']
                last = (wide, high, *nearest(wide, high))
                if isinstance(state, str):
                    SHOWN[state] = last
                shape.update(image_width_px=last[2], image_height_px=last[3])
                shape.pop('capture_to_desktop_transform', None)   # was for the real pixels
                for key, item in shape.items():
                    if is_place(key, item):
                        self.place(item)
            seen = SHOWN.get(state) if isinstance(state, str) else None
            for key, item in node.items():
                if is_place(key, item) or key == 'source_coordinates' and isinstance(item, dict) and item.get('space') == 'desktop_px':
                    self.place(item)
                elif key in ('source_coordinates', 'capture_coordinates') and isinstance(item, dict):
                    if seen and (key == 'capture_coordinates' or item.get('space') == 'capture_px') and type(item.get('x')) in (int, float) and type(item.get('y')) in (int, float):
                        item.update(x=number(item['x'] * seen[2] / seen[0]), y=number(item['y'] * seen[3] / seen[1]))
                elif key != 'geometry':
                    last = self.sizes(item, state) or last
        return last

    @staticmethod
    def zoomed(zoom):
        seen, was = SHOWN.get(zoom.get('source_observation')), zoom['coordinate_mapping']
        try:
            wide, high, shown_wide, shown_high = seen or (*SIZES[0], *SIZES[0])
            part, tall = was['grid_units_per_crop_unit_x'], was['grid_units_per_crop_unit_y']
            crop = nearest(part * wide, tall * high)
            zoom['coordinate_mapping'] = dict(origin_x=number(was['origin_x'] * shown_wide / GRID), origin_y=number(was['origin_y'] * shown_high / GRID),
                                              original_pixels_per_crop_pixel_x=round(part * shown_wide / crop[0], 4), original_pixels_per_crop_pixel_y=round(tall * shown_high / crop[1], 4))
            zoom['note'] = (f'The crop is shown {crop[0]} pixels wide and {crop[1]} high. For pixels of the original screenshot use x = origin_x + crop_x * original_pixels_per_crop_pixel_x '
                            'and likewise for y. A crop is retained evidence and cannot refresh the state.')
        except (KeyError, TypeError, ValueError, ZeroDivisionError):
            pass

    def answer(self, data):
        try:
            answer = json.loads(data)
            for choice in answer['choices']:
                self.calls(choice['message'], lambda value, real, shown: value * real / shown)
        except (ValueError, KeyError, TypeError):
            return data
        return json.dumps(answer, ensure_ascii=False).encode()


def quiet(name):
    """How to ask this model not to think first. Its provider knows only on and off: minimal, low and high all think as long
    (tests/effort.py). Other models may refuse the word, so they get nothing."""
    return dict(reasoning_effort='none') if 'deepseek' in name.lower() else {}


def sums_up(body):
    """NOCA's request to sum up older history. It leaves the reasoning effort out on purpose; this model then thinks until the
    output limit is used up, and a summary that was cut off is thrown away. So: no thinking and room to finish."""
    head = json.dumps((body.get('messages') or [''])[0], ensure_ascii=False)
    if body.get('tools') or 'Summarize the supplied older execution prefix' not in head:
        return False
    body.pop('max_completion_tokens', None)
    body.update(quiet(body.get('model') or ''), max_tokens=16000)
    return True


def lost_in_thought(data):
    """The answer is all thinking, stopped by the output limit, or a call that was cut off because the thinking had left no room for it. About one call in 400 with this model, and it tends to happen
    again on a plain repeat: twice in a row while planning ended a whole task (invalid_plan)."""
    try:
        choice = json.loads(data)['choices'][0]
        return choice['finish_reason'] == 'length' and bool(choice['message'].get('tool_calls') or not choice['message'].get('content'))
    except (ValueError, KeyError, IndexError, TypeError):
        return False


def fits(value, form, root=None):
    """Whether a value has what this JSON schema asks for. Only what NOCA's own forms use; anything else passes, NOCA checks it again."""
    root = root or form
    if ref := form.get('$ref'):
        return fits(value, root.get('$defs', {}).get(ref.rsplit('/', 1)[-1], {}), root)
    if several := form.get('anyOf') or form.get('oneOf'):
        return any(fits(value, one, root) for one in several)
    kind = form.get('type')
    if not isinstance(value, dict(object=dict, array=list, string=str, null=type(None)).get(kind, object)) or 'enum' in form and value not in form['enum']:
        return False
    if kind == 'object':
        parts = form.get('properties', {})
        return all(n in value for n in form.get('required', ())) and all(fits(v, parts[n], root) for n, v in value.items() if n in parts)
    if kind == 'array':
        return len(value) >= form.get('minItems', 0) and all(fits(v, form.get('items', {}), root) for v in value)
    return kind != 'string' or len(value) >= form.get('minLength', 0)


class Listening:
    """The check at the end is one call. This model went on after it: the same sentence some hundred times, or the same call thirteen times, up to the
    output limit, 16 and 24 seconds and once a correction besides (2026-12-27). So this answer is read while it comes, and broken off when a call that
    fits is there and more follows, or when it goes round in circles."""
    PAST = 200     # characters after the call. One that ends by itself says what it has cost

    def __init__(self, tools):
        self.forms = {t['function']['name']: t['function'].get('parameters') or {} for t in tools}
        self.head, self.text, self.thought, self.calls = {}, '', '', []
        self.usage = self.finish = self.good = self.error = None
        self.after, self.round = 0, False

    def add(self, row):
        """One event. True: enough."""
        self.error = self.error or row.get('error')
        self.head = {**{k: row[k] for k in ('id', 'model', 'provider', 'created') if row.get(k)}, **self.head}
        self.usage = row.get('usage') or self.usage
        for choice in row.get('choices') or ():
            delta, had = choice.get('delta') or {}, self.good
            self.finish = choice.get('finish_reason') or self.finish
            said, thought = delta.get('content') or '', delta.get('reasoning') or delta.get('reasoning_content') or ''
            self.text, self.thought = self.text + said, self.thought + thought
            if had is not None:
                self.after += len(said) + len(thought)
            for part in delta.get('tool_calls') or ():
                place = part.get('index', 0)
                while len(self.calls) <= place:
                    self.calls.append(dict(id=None, type='function', function=dict(name='', arguments='')))
                call, function = self.calls[place], part.get('function') or {}
                if had is not None and place == had:     # the call is whole: spaces, or a second answer in the same place
                    self.after += len(function.get('arguments') or '')
                    continue
                call['id'] = part.get('id') or call['id']
                call['function']['name'] += function.get('name') or ''
                call['function']['arguments'] += function.get('arguments') or ''
                if had is not None and place != had:
                    return True
                if self.good is None and call['function']['arguments'].rstrip().endswith('}'):
                    try:
                        if fits(json.loads(call['function']['arguments']), self.forms[call['function']['name']]):
                            self.good = place
                    except (ValueError, KeyError):
                        pass
            for all_, new in ((self.text, said), (self.thought, thought)):
                if new and len(all_) > 1500 and all_.count(all_[-100:]) > 4:
                    self.round = True
        return self.after > self.PAST or self.round

    def answer(self):
        """What NOCA gets, in the form of an answer that came in one piece."""
        calls = [self.calls[self.good]] if self.good is not None else self.calls
        message = dict(role='assistant', content=self.text or None, **dict(tool_calls=[dict(c, id=c['id'] or 'call_' + uuid4().hex) for c in calls]) if calls else {},
                       **dict(reasoning=self.thought) if self.thought else {})
        return dict(self.head, object='chat.completion', choices=[dict(index=0, finish_reason='tool_calls' if self.good is not None else self.finish or 'length', message=message)],
                    **dict(usage=self.usage) if self.usage else {})


async def listen(client, path, content, headers):
    """Asks the relay for the answer bit by bit and returns it whole, and whether it was going round in circles without a call."""
    body = json.loads(content)
    heard = Listening(body['tools'])
    async with client.stream('POST', path, content=json.dumps(dict(body, stream=True), ensure_ascii=False).encode(), headers=headers) as answer:
        if answer.status_code != 200 or 'event-stream' not in answer.headers.get('content-type', ''):
            await answer.aread()
            return answer, False
        over = False
        async for line in answer.aiter_lines():
            if line.startswith('data:') and (row := line[5:].strip()):
                if row == '[DONE]' or heard.add(json.loads(row)):
                    over = True
                    break
        if heard.error:
            return httpx.Response(502, json=dict(error=dict(code='provider_error', message='The answer broke off.'))), False
        if not over and not heard.finish:
            raise httpx.RemoteProtocolError('the answer broke off')
    if heard.round or heard.after > heard.PAST or len(heard.calls) > 1:
        print(f'model: went on after its answer, stopped at {len(heard.text)} characters and {len(heard.calls)} calls', file=sys.stderr, flush=True)
    return httpx.Response(200, json=heard.answer()), heard.round and heard.good is None


def unfold(data, offered):
    """This model writes its calls in a text form of its own, which the provider turns into tool calls. With a plain tab or line
    break inside a text it gives up and returns the raw form as an answer in words. NOCA then asks again, gets the same, and drops
    the step. The form is complete, so it is read here; whatever does not fit exactly stays as it was."""
    try:
        answer = json.loads(data)
        choice = answer['choices'][0]
        message = choice['message']
        found = None if message.get('tool_calls') else re.fullmatch(r'(.*?)<｜DSML｜\s*\w*calls>(.*)</｜DSML｜\s*\w*calls>\s*', message.get('content') or '', re.S)
        if not found:
            return data
        calls = []
        for name, inside in re.findall(r'<｜DSML｜\s*invoke name="([\w-]+)">(.*?)</｜DSML｜\s*invoke>', found[2], re.S):
            values = re.findall(r'<｜DSML｜\s*parameter name="(\w+)" string="(true|false)">(.*?)</｜DSML｜\s*parameter>', inside, re.S)
            if name not in offered or len(values) != inside.count('parameter name='):
                return data
            calls.append(dict(id='call_' + uuid4().hex, type='function', function=dict(name=name, arguments=json.dumps(
                {k: v if text == 'true' else json.loads(v, strict=False) for k, text, v in values}, ensure_ascii=False))))
        if not calls or len(calls) != found[2].count('invoke name='):
            return data
    except (ValueError, KeyError, IndexError, TypeError):
        return data
    message.update(content=found[1].strip() or None, tool_calls=calls)
    choice['finish_reason'] = 'tool_calls'
    print('model: a call returned as words was read:', ', '.join(c['function']['name'] for c in calls), file=sys.stderr, flush=True)
    return json.dumps(answer, ensure_ascii=False).encode()


def app(model, renewed=lambda sent: sent):
    """model: unix:<path> or http://host:port of the relay. renewed: the authorization to pass on for the one that was sent."""
    unix = model.startswith('unix:')
    client = httpx.AsyncClient(transport=httpx.AsyncHTTPTransport(uds=model[5:]) if unix else None, base_url='http://relay' if unix else model.rstrip('/'),
                               timeout=httpx.Timeout(600, connect=10), trust_env=False)

    async def forward(request):
        data, path, again, offered, pixels = await request.body(), request.url.path, None, set(), None
        if request.method == 'POST':
            body = json.loads(data)
            changed = sums_up(body)
            offered = {t['function']['name'] for t in body.get('tools') or []} if not body.get('stream') else set()
            if path.startswith('/fit/') and await asyncio.to_thread(fit, body) or changed:
                data = json.dumps(body, ensure_ascii=False).encode()
            calm = quiet(body.get('model') or '')
            if calm and path.startswith('/fit/') and 'computer_action' in offered:   # another model may well prefer the grid it is asked for
                pixels = Pixels(body)
                data = json.dumps(body, ensure_ascii=False).encode()
            if calm and not body.get('stream') and body.get('reasoning_effort') != 'none':
                again = json.dumps(dict({k: v for k, v in body.items() if k != 'max_completion_tokens'}, **calm, max_tokens=8192), ensure_ascii=False).encode()
        headers = {k: v for k, v in request.headers.items() if k in ('authorization', 'content-type', 'accept')}
        if 'authorization' in headers:
            headers['authorization'] = renewed(headers['authorization'])

        async def ask():
            """The whole answer. One lost in thought is asked for once more without thinking; the relay counts both."""
            if 'assess' in offered:
                for left in (1, 0):
                    answer, circles = await listen(client, path.removeprefix('/fit'), again if left == 0 and again else data, headers)
                    if not circles and not (again and lost_in_thought(answer.content)):
                        break
                return answer
            for content in (data, again):
                answer = await client.request(request.method, path.removeprefix('/fit'), content=content, headers=headers)
                if not again or not lost_in_thought(answer.content):
                    break
                print('model: lost in thought, asked again without thinking', file=sys.stderr, flush=True)
            return answer
        sending = asyncio.create_task(ask())
        gone = asyncio.create_task(request.receive())   # after the body, the next message is that the caller hung up (task stopped)
        await asyncio.wait([sending, gone], return_when=asyncio.FIRST_COMPLETED)
        if not sending.done():
            sending.cancel()   # the relay then breaks off the paid request as well
            return JSONResponse({}, 499)
        gone.cancel()
        try:
            answer = sending.result()
        except httpx.HTTPError as error:
            return JSONResponse(dict(error=dict(code='relay_unreachable', message=type(error).__name__)), 502)
        content = unfold(answer.content, offered) if offered and answer.status_code == 200 else answer.content
        return Response(pixels.answer(content) if pixels and answer.status_code == 200 else content, answer.status_code, {k: v for k, v in answer.headers.items() if k in ('content-type', 'retry-after')})
    return Starlette(routes=[Route('/{path:path}', forward, methods=['GET', 'POST'])])
