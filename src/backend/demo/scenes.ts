import { words } from '../real/words.ts';
import { sceneZh } from './words-zh.ts';
import { initialCatalogs } from '../catalog.ts';
import type { Computer, Demo, Flag, Message, Scene, State, Task } from '../../contract/index.ts';
import { textIn } from '../../text/index.ts';
import * as sample from './recipes-en.ts';
import { finish, newTask, picture, present, start, type World } from './demo.ts';
import { ASKED, CHOICES, DEFAULT_SPEC, DEPOSIT, FLAGS, RECIPES, SAMPLE_FILE, SAMPLE_IMAGE, SPLIT, anything, setupFor, type Recipe, type RecipeName } from './recipes-zh.ts';

const builtin = initialCatalogs().openrouter!.models;
const model = (id: string, name: string) => ({ id: builtin.find(m => m.name === name)?.id ?? id, name });
const PROVIDERS: [string, string][] = [['openrouter', 'OpenRouter'], ['openai', 'OpenAI'], ['anthropic', 'Anthropic'], ['gemini', 'Google Gemini'],
  ['deepseek', 'DeepSeek'], ['kimi', 'Kimi'], ['minimax', 'MiniMax'], ['glm', 'GLM']];

export function demoFor(scene: Scene, language: State['settings']['language']): Demo {
  return { scene, sample: language === 'en' ? {
    text: sample.request, file: { ...SAMPLE_FILE, name: sample.customers }, image: { ...SAMPLE_IMAGE, name: 'Office.qcow2', folder: 'D:\\Images' },
  } : { text: ASKED, file: SAMPLE_FILE, image: SAMPLE_IMAGE } };
}

export function blank(scene: Scene, language: State['settings']['language'] = process.env.DESKMUSTER_LANGUAGE === 'en' ? 'en' : 'zh'): World {
  const state: State = {
    demo: demoFor(scene, language),
    trouble: null,
    providers: PROVIDERS.map(([id, name]) => ({ id, name, key: null, state: 'none' })),
    catalogs: initialCatalogs(),
    models: { boss: 'openrouter:anthropic/claude-opus-5.6', hands: 'openrouter:anthropic/claude-sonnet-5.6' },
    choices: {
      boss: [model('claude-opus-5.6', 'Claude Opus 5.6'), model('gpt-6.3-astra', 'GPT-6.3 Astra'), model('gemini-4-carbon', 'Gemini 4 Carbon'), model('glm-5.4', 'GLM 5.4'), model('deepseek-v4-pro', 'DeepSeek V4 Pro')],
      hands: [model('claude-sonnet-5.6', 'Claude Sonnet 5.6'), model('gpt-6.2-sol', 'GPT-6.2 Sol'), model('gemini-3.8-flash', 'Gemini 3.8 Flash'), model('kimi-k3.2-flash', 'Kimi K3.2 Flash'), model('deepseek-v4.1-flash', 'DeepSeek V4.1 Flash')],
    },
    memory: { total: 32, others: 9 },
    computers: [], tasks: [], headline: null, thinking: false, talk: [],
    settings: { language, theme: 'system', autoUpdate: false },
  };
  return { state, runs: {}, later: [], ids: 100 };
}

export function scene(w: World, name: Scene, exact: boolean): void {
  const { state } = w;
  const { language } = state.settings, en = language === 'en', recipes = en ? sample.samples : RECIPES;
  const deposit = en ? sample.deposit : DEPOSIT;
  const say2 = en ? 'One question about “Compare restaurants”.' : sceneZh.foodQuestion;
  const company = en ? 'Company PC' : sceneZh.company;
  const clock = (h: number, m: number, minutesAgo: number) => exact ? new Date(2026, 11, 26, h, m).getTime() : Date.now() - minutesAgo * 60_000;
  const computer = (n: number, more: Partial<Computer> = {}): Computer => {
    const c: Computer = {
      id: `pc-${n}`, name: textIn(language).create.office(n), flag: FLAGS[n - 1] as Flag, own: false, spec: DEFAULT_SPEC, state: 'on', download: null, why: null,
      control: 'ai', task: null, clock: null, screen: null, ...more,
    };
    if (c.state === 'on') c.screen = { kind: name === 'many' ? 'moving' : 'still', picture: picture(c, 'idle') };
    state.computers.push(c);
    return c;
  };
  const task = (what: RecipeName | Recipe, more: Partial<Task> = {}): Task => {
    const recipe: Recipe = typeof what === 'string' ? recipes[what] : what;
    const t = { ...newTask(typeof what === 'string' ? what : `t-${++w.ids}`, recipe), ...more };
    w.runs[t.id] = start(recipe);
    state.tasks.push(t);
    present(t, start(recipe));
    return t;
  };
  const working = (c: Computer, what: RecipeName | Recipe, step: number, at: number, spent: number, more: Partial<Task> = {}, line: string | null = null): Task => {
    const t = task(what, { state: 'working', computer: c.id, ...more });
    const run = { ...start((w.runs[t.id] as { recipe: Recipe }).recipe), step, at, line };
    w.runs[t.id] = run;
    present(t, run);
    c.task = t.id;
    c.clock = { spent: spent * 1000, since: null };
    if (c.screen?.kind === 'still') c.screen.picture = picture(c, run.recipe.steps[Math.min(step, run.recipe.steps.length - 1)]?.shot ?? 'idle');
    return t;
  };
  const done = (what: RecipeName | Recipe, flag: Flag, at: number, summary?: string): Task => {
    const recipe: Recipe = typeof what === 'string' ? recipes[what] : what;
    const t = newTask(typeof what === 'string' ? what : `t-${++w.ids}`, recipe);
    finish(t, recipe, flag, at);
    if (summary && t.result) t.result.summary = summary;
    state.tasks.push(t);
    return t;
  };
  const say = (from: Message['from'], text: string, more: Partial<Message> = {}) => state.talk.push({ id: `m-${++w.ids}`, from, text, to: null, asks: null, ...more });
  const keys = () => {
    Object.assign(state.providers[0] as object, { key: '…demo', state: 'ok' });
    Object.assign(state.providers[2] as object, { key: '…demo', state: 'ok' });
  };

  if (name === 'first') return;
  keys();
  if (name === 'idle') { for (const n of [1, 2, 3]) computer(n); return; }
  if (name === 'downloading') {
    computer(1, { state: 'downloading', download: { done: 1.2, total: 2.2 } });
    return;
  }

  const talkSoFar = () => {
    say('user', en ? sample.request : ASKED, { files: [{ ...SAMPLE_FILE, name: en ? sample.customers : SAMPLE_FILE.name }] });
    say('boss', en ? sample.split : SPLIT, { cards: ['names', 'plan', 'buy', 'food'] });
    say('user', en ? 'Could you also sort out parking, draft a short welcome speech and make a seating chart?' : sceneZh.extraRequest);
    say('boss', en ? 'I’ll get those started as computers free up. I’ll wait for the room details before I draw the seating chart.' : sceneZh.extraReply, { cards: ['park', 'welcome', 'seats'] });
    say('user', en ? 'Once the list is ready, can you split it up by supplier?' : sceneZh.splitRequest, { to: 'pc-2' });
    say('boss', en ? 'I’ll have Office 2 do that after “List supplies”.' : sceneZh.splitReply, { cards: ['split'] });
  };

  if (name === 'done') {
    for (const n of [1, 2, 3]) computer(n);
    talkSoFar();
    done('split', 'ochre', clock(11, 33, 2));
    done('seats', 'slate', clock(11, 31, 4));
    done('food', 'indigo', clock(11, 30, 5), en ? 'Riverside is the better of the two options' : sceneZh.advice);
    done('plan', 'teal', clock(11, 27, 8));
    done('buy', 'ochre', clock(11, 26, 9));
    done('park', 'moss', clock(11, 25, 10));
    done('welcome', 'plum', clock(11, 24, 11));
    done('names', 'teal', clock(11, 12, 23));
    state.headline = { text: words(language).finishedAll(state.tasks.length), about: null };
    say('boss', state.headline.text);
    return;
  }

  if (name === 'six' || name === 'many') {
    const light = { ...DEFAULT_SPEC, memory: 3 };
    const pcs = [1, 2, 3, 4, 5, 6].map((n) => computer(n, { spec: light }));
    const [a, b, c, d, e, f] = pcs as [Computer, Computer, Computer, Computer, Computer, Computer];
    talkSoFar();
    asking(c, 244);
    working(a, 'plan', 5, 0, 520, {}, words(language).lines.saving);
    w.later.push({ left: 9, what: 'review', task: 'plan' });
    working(b, 'buy', 4, 1, 573);
    working(d, 'park', 2, 1, 72);
    working(e, 'welcome', 2, 1, 70);
    working(f, 'seats', 1, 2, 36);
    task('split', { computer: b.id });
    task(recipes.english, { title: en ? 'Translate to English' : sceneZh.translate, computer: e.id });
    const queued = en ? ['List badges', 'Make sign-in sheet', 'Sort photos', 'Draft press brief', 'Plan pickups', 'Book a room', 'Make place cards',
      'Check hotel rooms', 'Check weather', 'Map tour route', 'Make survey', 'Sort group photos', 'Write thank-you note', 'List dietary needs'] : sceneZh.queued;
    for (const t of queued) task(anything(t, en ? t : `${t}。`, en));
    const old = en ? ['Take minutes', 'Find a room', 'Check route', 'Sort contacts', 'Write invites', 'Check dates', 'Plan budget', 'Check parking'] : sceneZh.old;
    old.forEach((t, k) => done(anything(t, '', en), FLAGS[k % 6] as Flag, clock(11, 19 - k, 6 + k)));
    done('names', 'teal', clock(11, 2, 40));
    state.headline = { text: en ? 'I’ve queued all 16 tasks. I put the ones that need earlier results at the end.' : sceneZh.queuedAll, about: null };
    say('boss', state.headline.text);
    return;
  }

  const [one, two, three] = [computer(1), computer(2), computer(3)];
  talkSoFar();
  asking(three, 244);
  const later = name === 'four' ? 110 : 0;
  if (name === 'boot') {
    const own = computer(4, { name: company, own: true, state: 'starting' });
    working(own, setupFor(company, language), 5, 2, 48, { kind: 'setup' });
    task(en ? anything('Number contracts', 'Add missing numbers to the contract register.', true) : anything(sceneZh.numberContracts, sceneZh.numberRequest), { computer: own.id });
  }
  working(one, 'plan', 2, 2, 192 + later);
  working(two, 'buy', 3, 2, 245 + later);
  if (name === 'four' || name === 'task-failed') {
    const four = computer(4);
    if (name === 'four') working(four, 'park', 2, 2, 72);
    else {
      const t = working(four, 'park', 0, 0, 95);
      t.state = 'asking';
      t.question = { kind: 'failed', text: en ? 'The visitor portal didn’t open after three tries. Trying again will start the task over.' : sceneZh.failed, options: [] };
      present(t, w.runs[t.id] ?? start(recipes.park));
    }
  } else task('park');
  task('welcome');
  task('seats', { waitsFor: { task: 'plan', name: recipes.plan.title } });
  task('split', { computer: two.id });
  done('names', 'teal', clock(11, 12, 8));

  state.headline = { text: say2, about: null };
  if (name === 'four') state.headline = { text: en ? 'Office 4 is ready. I’ll start with “Book parking”.' : sceneZh.ready, about: 'park' };
  if (name === 'task-failed') state.headline = { text: en ? 'I couldn’t open the visitor portal to book parking.' : sceneZh.stopped, about: 'park' };
  if (name === 'bad-key') { state.trouble = { kind: 'key', provider: 'openrouter' }; Object.assign(state.providers[0] as object, { state: 'bad' }); }
  if (name === 'offline') state.trouble = { kind: 'offline' };
  if (name === 'no-start') computer(4, { state: 'failed', why: 'no-virtualization' });
  if (name === 'no-memory') { one.spec = { ...DEFAULT_SPEC, cores: 4, memory: 8, disk: 80 }; three.spec = one.spec; state.memory.others = 11; }

  function asking(c: Computer, spent: number): void {
    const t = working(c, 'food', 2, 4, spent);
    t.state = 'asking';
    t.question = { kind: 'ask', text: deposit, options: en ? sample.choices : CHOICES };
    present(t, w.runs[t.id] ?? start(recipes.food));
    say('boss', `${say2}${en ? ' ' : ''}${deposit}`, { asks: t.id, questionFor: t.id });
  }
}
