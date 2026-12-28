import { pad } from '../../text/format.ts';

export const DIGITS = ['零', '一', '两', '三', '四', '五', '六', '七', '八', '九', '十'];

export function inChinese(n: number): string {
  if (n <= 10) return DIGITS[n] ?? String(n);
  if (n < 20) return `十${n === 12 ? '二' : DIGITS[n - 10]}`;
  return String(n);
}

export const sceneZh = {
  foodQuestion: '“比较三家餐厅”有个问题要你决定。',
  company: '公司标准机',
  extraRequest: '还有三件事，帮我登记访客停车，写一段欢迎词，再排一下座谈会的座位。',
  extraReply: '哪台电脑先空下来就先做。座位图要等“写参观安排”做完，确定了会议室再画。',
  splitRequest: '清单做好了再按供应商分成三份。',
  splitReply: '好，办公 2 做完“物料采购清单”就分。',
  advice: '比了两家，建议订临江小馆',
  translate: '翻成英文',
  queued: ['做胸牌名单', '做签到表', '整理产品照片', '写媒体简介', '排接站名单', '订会议室', '做桌牌', '核对酒店房间', '写天气提醒', '列车间路线', '做反馈问卷', '整理历年合影', '写感谢信', '统计忌口'],
  old: ['会议纪要', '找会议室', '查路线', '整理通讯录', '写邀请函', '核对日程', '做预算表', '查停车规定'],
  queuedAll: '16 件任务都排好了，要等前面出结果的放在最后。',
  numberContracts: '给合同台账补编号',
  numberRequest: '合同台账里没有编号的都补上。',
  failed: '试了三次，还是打不开园区网站。再做一次的话，会从头开始。',
  ready: '办公 4 开好了，先做“登记访客停车”。',
  stopped: '“登记访客停车”停下来了，园区网站打不开。',
};

export const demoZh = {
  retry: (title: string) => `好，${title}从头再做一次。`,
  compareAll: '比较三家餐厅，注明订金',
  compareTwo: '只比临江小馆和拾味楼',
  follow: (text: string) => `按你说的：${text}`,
  include: '好，三家都比。我会注明禾田食堂要收 500 元订金。',
  exclude: '好，去掉禾田食堂，只比另外两家。',
  agreed: '好，按你说的做。',
  create: (n: number) => `好，我来建${inChinese(n)}台办公电脑，开机后就能派任务。`,
  limit: (n: number, room: number) => `${inChinese(n)}台开不下，现在还能再开 ${room} 台。要建几台？`,
  memory: '内存不够了，先关掉一台再建。',
  split: (n: number) => `我分成了${inChinese(n)}件，哪台电脑先空下来就先做。`,
  ready: (name: string, title: string) => `${pad(name)}开好了，先做“${title}”。`,
};

export const computerCount = /([一二两三四五六1-6])\s*台/;
export const two = '二';
export const requestPrefix = /^(请|麻烦|帮我|帮忙|给我|再|然后|另外|还有|顺便|把)+/;

export const createComputer = /(建|开|新建|要).{0,6}台|\b(?:create|add|start|make|set up)\b.{0,30}\bcomputers?\b/i;
export const followUp = /以后|之后|然后|另外|再做|再写|\b(?:after|when|then|next|also)\b/i;
export const visitorRequest = /客户来访/;
export const english = /英文|english/i;
export const parking = /停车|parking/i;
export const welcome = /欢迎词|welcome/i;
export const seating = /座位|座谈|seating/i;
export const split = /拆成|split/i;
