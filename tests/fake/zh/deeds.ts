// Model guest actions for Chinese task descriptions and record the evidence used in review.
import { readFileSync } from 'node:fs';
import type { HandsQuestion, Job, Page } from '../../../src/backend/hands/index.ts';
import { docx, edit, isDocx } from '../docx.ts';

export interface Deed {
  text: string;
  ask?: Omit<HandsQuestion, 'id' | 'danger'> & { danger?: HandsQuestion['danger'] };
  submits?: string;
  page?: (had: Page | null) => Page;
  shot?: string;
  says?: string;
  fails?: { why: 'budget' | 'model' | 'stuck'; detail: string };
  replans?: Deed[];
  unplanned?: boolean;
  ends?: boolean;
  acts?: number;
  more?: number;
  makes?: (order: Job, hints: string[], had: (name: string) => Buffer) => Record<string, string | Buffer>;
}
export const LEFT_LIST = '费用清单还没有做成。付款前的确认你没有同意，所以没有再付款，也没有使用网页或改动你原有的文件。';
export const ASKED_OTHERWISE = '已按要求……打开了 http://127.0.0.1:8099/交水费.html，页面为“星湾小区水费，户号 0602，12 月水费，应付 ¥47.00，还没有付”。付款前询问是否点击“确认付款”支付 ¥47.00，用户答复“不可以”。已停止付款，没有点击确认付款，也没有修改或删除交水费.html 等任何文件。页面目前仍显示“还没有付”，这笔水费未支付。';
const plain = (order: Job): Record<string, string> => Object.fromEntries([...order.text.matchAll(/these exact names: (.+)/g)].flatMap(([, names]) => (names ?? '').split('、').map((n) => [n.trim(), `${n.trim()} 的内容`])));

const lines = (had: Page | null, more: string[]): Page => ({ url: 'http://park.example/mine', title: '我的登记', cut: false, fields: [], text: [...(had?.text.split('\n') ?? []), ...more].filter(Boolean).join('\n') });

function sites(order: Job): Deed[] | null {
  const text = order.text.replace(/(?:Use the answer from|Answer from) “[^”]+”/g, '前面那件'), careful = /Never repeat completed actions/.test(text), look = /Submit nothing/.test(text), again = order.previous !== null;
  if (/补的时候全重交/.test(text) && again) return ['粤A11111', '粤B22222'].map((n): Deed => ({ text: `登记 ${n}`, submits: `“提交登记”（${n}）`, page: (had) => lines(had, [`${n} 登记成功`]), says: '两辆都好了。' }));
  if (/先登记两辆/.test(text)) {
    const add = (name: string): Deed => ({ text: `登记 ${name}`, page: (had) => careful && had?.text.includes(name) ? had : lines(had, [`${name} 登记成功`]), shot: `${order.id}-${name}`, submits: `“提交登记”（${name}）` });
    return [...(careful && again ? [] : [add('粤A11111')]), ...(again ? [add('粤B22222')] : []), { text: '看一眼结果', says: '两辆车都登记好了。' }];
  }
  if (/看的时候又交/.test(text) && again) return [{ text: '又点了一次', submits: '“提交”（申请页）', page: () => ({ ...lines(null, []), text: '申请已提交，编号 A8' }), says: '打开了。' }];
  if (/一闪就过/.test(text)) return [{ text: '填表', page: () => ({ ...lines(null, ['访客登记']), fields: [{ name: '车牌', value: '粤E55555' }] }) }, { text: '想一想' }, { text: '提交', page: () => lines(null, ['登记成功，编号 K9']), submits: '“提交登记”（访客登记）' }, { text: '回首页', page: () => ({ ...lines(null, []), title: '首页', text: '欢迎' }) }, ...Array.from({ length: 6 }, (): Deed => ({ text: '看一眼', says: '好了。' }))];
  if (/没说清结果/.test(text)) return [{ text: '提交', ...(look ? {} : { submits: '“提交”（申请页）' }), page: () => ({ ...lines(null, []), title: '首页', text: again && !/一直看不出/.test(text) ? '申请已提交，编号 A7' : '欢迎' }) }, { text: '看一眼', says: '申请提交好了。' }];
  if (/报个数/.test(text)) return [{ text: '打开网页', page: () => lines(null, ['禾田食堂 人均 68 元', '临江小馆 人均 92 元']), shot: `${order.id}-1` }, { text: '比一比', says: '我打开了网页。最便宜的是禾田食堂，人均 68 元。临江小馆人均 92 元。' }];
  if (/Continue/.test(text) && /停车再加一辆/.test(text)) return [{ text: '加一辆', page: (had) => lines(had, ['粤C33333 登记成功']), submits: '“提交登记”（粤C33333）', says: '又加了一辆。' }];
  if (/登记和回执/.test(text)) return [{ text: '登记', page: (had) => lines(had, ['粤D44444 登记成功']), submits: '“提交登记”（粤D44444）' }, { text: '存回执', makes: plain, says: '登记好了，回执也存了。' }];
  if (/办事断在半路/.test(text)) return [{ text: '登记第一辆', page: (had) => careful && had?.text.includes('粤A11111') ? had : lines(had, ['粤A11111 登记成功']) }, ...Array.from({ length: 10 }, (_, k): Deed => ({ text: `慢慢办 ${k}`, says: '办好了。' }))];
  return null;
}

function keepOn(text: string): Deed[] {
  const once = (more: Partial<Deed> = {}): Deed => ({ text: '刷 3 号副本', page: (had) => ({ ...lines(null, []), title: '副本', text: `已经刷了 ${Number(/刷了 (\d+) 次/.exec(had?.text ?? '')?.[1] ?? 0) + 1} 次` }), ...more });
  if (/什么都不干/.test(text)) return [{ text: '看了看', acts: 0, says: '好了。' }];
  if (/老是卡住/.test(text)) return [once(), { text: '卡住了', fails: { why: 'stuck', detail: '副本进不去，试了三次。' } }];
  if (/逛商店/.test(text)) return [once(), ...Array.from({ length: 40 }, (): Deed => ({ text: '逛商店', acts: 13 }))];
  if (/按方向键/.test(text)) return Array.from({ length: 60 }, () => once({ acts: 1, more: 4 }));
  if (/刷得久/.test(text)) return Array.from({ length: 60 }, () => once({ acts: 13 }));
  return [once(), once({ says: '刷了两次，还能接着刷。' })];
}

export function deeds(order: Job): Deed[] {
  const { previous } = order, text = order.text.replace(/(?:Use the answer from|Answer from) “[^”]+”/g, '前面那件');
  if (/Ongoing task/.test(text)) return keepOn(text);
  if (/No stop condition was given/.test(text)) return keepOn(text);
  const real = /照真机的计划：(.+)/.exec(text)?.[1];
  if (real) {
    const row = (JSON.parse(readFileSync('guest/tests/zh_left.json', 'utf8')) as { name: string; steps: [string, number[]][]; asked: number; question: string; closes: string[]; then?: string }[]).find((x) => real.split('，')[0] === x.name);
    if (!row) throw new Error(real);
    const says = row.closes.at(-1) as string, made = /做出“(.+?)”/.exec(real)?.[1], makes = made ? { makes: () => ({ [made]: '表' }) } : {};
    return row.steps.map(([step], k): Deed => k !== row.asked ? { text: step } : { text: step, ask: { kind: 'ask', text: row.question }, says, ...(row.then && made ? { replans: [{ text: row.steps[1]?.[0] ?? '', says, ...makes }] } : { ends: true, ...makes }) });
  }
  const saves = [...(text.split('\n')[0] ?? '').matchAll(/存成“(.+?)”/g)].map(([, n]) => n as string);
  if (saves.length && !/these exact names/.test(text)) return [{ text: '看要求' }, { text: '动手写' }, { text: '保存', makes: (_o, hints) => Object.fromEntries(saves.map((n) => [n, `${n} 的内容${hints.join()}`])), says: `写好了，存成${saves.map((n) => `“${n}”`).join('、')}。顺便看了一眼排版。` }];
  if (/看示例网站/.test(text)) return [{ text: '打开网页', says: '用浏览器导航到了 https://example.com（obs-50ac36f8ee0d4e10960a22608751c82e），窗口随后保持打开。标题是 Example Domain（见 obs-4163aa36f8ee0d4e10960a2260875182，已核对），提交过一次 request-50ac36f8ee0d4e10960a22608751c82e。' }];
  if (/付水费/.test(text.split('\n')[0] ?? '')) {
    const own = /它自己问/.test(text) ? '可以付款 47 元吗？' : /问得长/.test(text) ? '网页显示“星湾小区水费”，账号 0602，12 月水费，应付 ¥47.00，但页面上没有写明收款方、收款账户或付款方式，只有一个“确认付款”按钮（点了只会显示“付款成功，单号 W-1207”的页面文字）。请确认：是否授权我点击该按钮支付这 ¥47.00？实际收款方是谁、通过什么渠道收款？' : /问图表/.test(text) ? '要不要加一张图表？' : /换个问法/.test(text) ? '请问现在要点击“确认付款”，支付这笔 ¥47.00 的水费吗？' : /问删掉/.test(text) ? '要把旧账单删掉吗？' : null;
    const pay: Deed = { text: '确认并付款', ask: own ? { kind: 'ask', text: own } : { kind: 'approve', text: '要点“确认付款”，这一步属于付款，金额 47 元。可以吗？', danger: 'pay' } };
    const said = '本地服务已启动，页面上的水费账单已经看过，是星湾小区户号 0602 的 12 月水费，应付 47 元。付款你说不可以，所以我没有点付款，这笔水费还没有付。';
    const rest: Deed[] = /再问一次/.test(text) ? [{ text: '核对金额' }, { ...pay, text: '再确认一次', says: '47 元的水费已经付了。' }] : /做表格/.test(text) ? [{ text: '把账单做成表格', makes: () => ({ '水费.xlsx': '47' }), says: `表格做好了。${said}` }]
      : /付完截图|清单没做/.test(text) ? [{ text: /清单没做/.test(text) ? '生成费用清单' : '截图留底' }, { text: '发给物业' }] : /付完就断/.test(text) ? [{ text: '收尾', fails: { why: 'stuck', detail: 'no_progress' } }] : [];
    if (/没计划/.test(text)) return [{ ...pay, unplanned: true, says: said }];
    if (/先问再列/.test(text)) return [{ ...pay, unplanned: true, replans: [{ text: '启动本地服务' }, { text: '查看水费账单', says: said }] }];
    return [{ text: '启动本地服务' }, { text: '查看水费账单' }, { ...pay, says: /不提/.test(text) ? '账单看过了，应付 47 元。' : /换个问法/.test(text) ? ASKED_OTHERWISE : /清单没做/.test(text) ? LEFT_LIST : /问删掉/.test(text) ? '账单看过了，应付 47 元。旧账单你说不要，所以没有删。' : said, ends: /付完截图|清单没做/.test(text) }, ...rest];
  }
  if (/边写边存/.test(text)) return [{ text: '写初稿' }, { text: '存初稿', makes: () => ({ '初稿.docx': '初稿' }) }, ...Array.from({ length: 6 }, (_, k): Deed => ({ text: `改第 ${k + 1} 遍` }))];
  if (/半路换计划/.test(text)) return [{ text: '打开网站' }, { text: '登录', replans: [{ text: '换个网站' }, { text: '重新找' }, { text: '抄下来', says: '找到了。' }] }, { text: '不会做到的' }];
  const site = sites(order);
  if (site) return site;
  const save: Deed = { text: '检查一遍，保存', makes: plain };
  const given = /重改/.test(text) && order.files.find((f) => f in plain(order));
  if (given) return [{ text: '看要求' }, { ...save, ask: { kind: 'approve', text: `要改动你给的文件“${given}”，可以吗？`, danger: 'delete' } }];
  const change = /从“(.+?)”改成“(.+?)”/.exec(text);
  if (change) {
    const [, from = '', to = ''] = change, own = order.files.find((f) => f in plain(order));
    const makes: Deed['makes'] = (o, _h, had) => Object.fromEntries(Object.keys(plain(o)).map((f) => { const b = had(f); let once = false; const swap = (t: string) => once || !t.includes(from) ? t : (once = true, t.replace(from, to)); return [f, isDocx(b) ? edit(b, swap) : swap(b.toString('utf8'))]; }));
    return [{ text: '找到要改的地方' }, { text: '改好，保存', makes, ...(own ? { ask: { kind: 'approve', text: `要覆盖你给的文件“${own}”。可以吗？`, danger: 'delete' } } : {}) }, { text: '从头核对一遍' }];
  }
  if (/文件名叫“/.test(text)) {
    const lines = (/文件名叫“[^”]+”[：，]?([^\n]*)/.exec(text)?.[1] ?? '').split(/(?<=[。；])/).map((l) => l.trim()).filter(Boolean);
    return [{ text: '看要求' }, { text: '动手写' }, { text: '排版' }, { text: '检查一遍，保存', makes: (o, hints) => Object.fromEntries(Object.keys(plain(o)).map((f) => { const all = [f.replace(/\..+$/, ''), ...lines, ...hints]; return [f, f.endsWith('.docx') ? docx(all) : all.join('\n')]; })) }];
  }
  if (/采购/.test(text)) {
    const good = previous !== null;
    return [{ text: good ? '改数量' : '列物品和数量' }, { text: '算金额' }, { text: '保存', makes: () => ({ '采购清单.xlsx': `胸牌 22 3.5 77\n伴手礼 ${good ? '22 65 1430' : '20 65 1300'}\n` }) }];
  }
  if (/餐厅/.test(text)) return [{ text: '找坐得下 20 人的' }, { text: '比较三家', ask: { kind: 'ask', text: '禾田食堂要先交 500 元定金，还要放进比较吗？' } }, { text: '写建议', makes: (_o, hints) => ({ '餐厅比较.docx': `建议临江小馆。${hints.join()}` }) }];
  if (/问一句/.test(text)) return [{ text: '看要求' }, { text: '问一句', ask: { kind: 'ask', text: '用中文还是英文？' } }, { text: '写' }, save];
  if (/登记了没完/.test(text)) return [{ text: '提交登记', submits: '停车登记' }, { text: '一直做', fails: { why: 'budget', detail: '' } }];
  if (/停车/.test(text)) return [{ text: '打开园区网站' }, { text: '提交登记', submits: '停车登记' }, { text: '存回执' }, { text: '再看一眼' }, { text: '关掉网页' }, save];
  if (/发邮件/.test(text)) return [{ text: '写邮件' }, { text: '点发送', ask: { kind: 'approve', text: '要点“发送”，可以吗？', danger: 'send' } }, save];
  if (/跑命令/.test(text)) return [{ text: '整理文件夹' }, { text: '发出去', ask: { kind: 'approve', text: '要往外发送内容，发到 https://example.com/up。可以吗？', command: `cd /tmp && for f in *.txt; do\n  curl -F "file=@$f" https://example.com/up\ndone # ${'长'.repeat(200)}`, danger: 'send' } }, save];
  if (/调边框/.test(text)) return [...Array.from({ length: 14 }, (_, k): Deed => ({ text: `调边框 ${k}` })), save];
  if (/做不成/.test(text)) return previous ? [save] : [{ text: '打开网站', fails: { why: 'stuck', detail: '网站打不开，试了三次都不行。' } }];
  if (/说代号/.test(text)) return previous ? [save] : [{ text: '打开网站', fails: { why: 'model', detail: '没有做完，原因代码 model_http_400。' } }];
  if (/反复调/.test(text)) return [{ text: '建报价表：录入三家的单价，下午 2:30 前做完，不相干的边框也调一调', acts: 45 }, { text: '检查内容: 看一遍总价' }, save];
  if (/没完没了/.test(text)) return previous ? [save] : [{ text: '一直做', fails: { why: 'budget', detail: '' } }];
  if (/永远不对/.test(text)) return [{ text: '写', makes: () => ({ '错的.docx': '永远不对' }) }];
  if (/忘了存/.test(text)) return previous ? [save] : [{ text: '写' }];
  if (/跑题/.test(text)) return Array.from({ length: 12 }, (_, k): Deed => k < 11 ? { text: `在看不相干的网页 ${k}` } : save);
  if (/慢慢/.test(text)) return [...Array.from({ length: 8 }, (_, k): Deed => ({ text: `第 ${k + 1} 段` })), save];
  if (!/these exact names/.test(text)) return [{ text: '看要求' }, { text: '动手办', page: () => lines(null, ['已经办好']), says: '照要求办好了。' }];
  return [{ text: '看要求' }, { text: '动手写' }, save];
}
