import { textIn } from '../../text/index.ts';
import type { Attachment, FileKind, Flag, PickedImage, Settings } from '../../contract/index.ts';

export interface RecipeStep {
  text: string;
  line?: string;
  note?: string;
  secs: number;
  shot: string;
  ask?: { text: string; options: string[] };
  /** Submissions after this point require approval before retrying. */
  sends?: string;
}
export interface Recipe {
  title: string;
  brief: string;
  steps: RecipeStep[];
  uses?: { name: string; kind: FileKind }[];
  makes: { name: string; kind: FileKind } | null;
  answer?: string;
  ends?: string;
  summary: string;
  preview: string;
  look: 'page' | 'flat' | 'stack';
}

export const ASKED = '下周三有 20 位客户来访，名单在附件里，先把重复的人去掉。再写参观安排，做物料采购清单，比较三家坐得下 20 人的餐厅。';
export const DEPOSIT = '禾田食堂要交 500 元订金，还要放进比较吗？';
const SUGGEST = `# 建议订临江小馆

走路十五分钟，包间正好两桌，不收订金。要提前一天跟店里确认人数。

| | 临江小馆 | 拾味楼 |
| --- | --- | --- |
| 人均 | 118 元 | 146 元 |
| 离公司 | 1.2 公里 | 3.5 公里 |
| 坐得下吗 | 大包间，两桌各 12 人 | 独立大厅，最多 30 人 |
| 订金 | 不收 | 不收 |
| 停车 | 门口可临停 | 可停大巴 |

禾田食堂要先交 500 元订金，照你说的没有算进去。`;
export const CHOICES = ['放进来', '不要了'];
export const SPLIT = '我分成四件来做。先把名单去重，再让三台电脑分别写参观安排、列采购清单、比较餐厅。';
export const SAMPLE_FILE: Attachment = { id: 'sample', name: '客户名单.xlsx', kind: 'sheet' };
export const SAMPLE_IMAGE: PickedImage = { id: 'sample-image', name: '公司标准机.qcow2', size: 12.6e9, folder: 'D:\\镜像' };

const NAMES_FILE = { name: '客户名单.xlsx', kind: 'sheet' } as const;

export const RECIPES = {
  names: {
    title: '名单去重', brief: '把客户名单里重复的人去掉。',
    steps: [
      { text: '查看名单里的姓名和电话', secs: 4, shot: 'calc' },
      { text: '找出姓名和电话都相同的记录', secs: 6, shot: 'calc' },
      { text: '删除重复记录，保存名单', secs: 4, shot: 'calc' },
    ],
    makes: NAMES_FILE, summary: '去掉 3 条重复记录，剩 20 人', preview: 'names', look: 'page',
  },
  plan: {
    title: '写参观安排', brief: '把 20 位客户一天的参观行程写在一页纸上。',
    steps: [
      { text: '新建文档，写标题和日期', secs: 6, shot: 'idle' },
      { text: '安排上午的行程', secs: 10, shot: 'writer-half' },
      { text: '安排 13:30 以后的行程', note: '午餐暂定临江小馆，等办公 3 比完餐厅再定', secs: 14, shot: 'writer-half' },
      { text: '加上参观注意事项', secs: 10, shot: 'writer' },
      { text: '通读一遍，保存', secs: 7, shot: 'writer' },
    ],
    uses: [NAMES_FILE], makes: { name: '参观安排.docx', kind: 'doc' },
    summary: '七段行程，时间没有冲突', preview: 'plan', look: 'page',
  },
  buy: {
    title: '物料采购清单', brief: '算出胸牌、资料袋、水、安全帽和伴手礼各要买多少，一共多少钱。',
    steps: [
      { text: '列出物品和数量', secs: 7, shot: 'calc' },
      { text: '查单价，算小计', secs: 9, shot: 'calc' },
      { text: '每样多备 2 份', secs: 4, shot: 'calc' },
      { text: '计算总价', secs: 13, shot: 'calc' },
      { text: '保存采购清单', secs: 6, shot: 'calc' },
    ],
    uses: [{ name: '公司标志.png', kind: 'image' }], makes: { name: '物料采购清单.xlsx', kind: 'sheet' },
    summary: '7 项，合计 2,553 元', preview: 'buy', look: 'page',
  },
  food: {
    title: '比较三家餐厅', brief: '找三家能坐下 20 人的餐厅，比较人均消费、路程和停车条件。',
    steps: [
      { text: '找坐得下 20 人的', secs: 8, shot: 'web' },
      { text: '查人均、距离、停车', secs: 9, shot: 'web' },
      { text: '比较三家', secs: 12, shot: 'web', ask: { text: DEPOSIT, options: ['放进来', '不要了'] } },
      { text: '写建议', secs: 9, shot: 'web' },
    ],
    makes: null, ends: 'web', answer: SUGGEST, summary: '建议订临江小馆，不收订金', preview: 'food', look: 'flat',
  },
  park: {
    title: '登记访客停车', brief: '在园区网站上登记来访车辆，留好回执。',
    steps: [
      { text: '打开园区服务网站', secs: 5, shot: 'park' },
      { text: '填日期和时间', secs: 7, shot: 'park' },
      { text: '填车辆数', secs: 12, shot: 'park' },
      { text: '提交，看到登记编号', secs: 7, shot: 'parked', sends: '停车登记可能已经提交过了。重做会再登记一次，还要做吗？' },
    ],
    makes: null, ends: 'parked', summary: '登记好了，4 个车位', preview: 'park', look: 'flat',
  },
  welcome: {
    title: '写欢迎词', brief: '写一段开场欢迎词，讲两分钟左右。',
    steps: [
      { text: '阅读“参观安排.docx”', secs: 5, shot: 'idle' },
      { text: '写开场白和参观简介', secs: 9, shot: 'welcome' },
      { text: '写结束语，提醒大家戴安全帽', secs: 11, shot: 'welcome' },
      { text: '读一遍，保存', secs: 6, shot: 'welcome' },
    ],
    makes: { name: '欢迎词.docx', kind: 'doc' }, summary: '讲完大约两分钟', preview: 'welcome', look: 'page',
  },
  seats: {
    title: '会议室座位图', brief: '20 位客户围着桌子坐，四位同事坐屏幕两边。',
    steps: [
      { text: '画会议室和桌子', secs: 7, shot: 'seat' },
      { text: '排客户的座位', line: '排到第 17 位', secs: 13, shot: 'seat' },
      { text: '安排同事的座位，保存座位图', secs: 6, shot: 'seat' },
    ],
    makes: { name: '会议室座位图.xlsx', kind: 'sheet' }, summary: '20 位客户，4 位同事', preview: 'seats', look: 'flat',
  },
  split: {
    title: '按供应商拆成三份', brief: '采购清单做完以后，拆成印刷厂、劳保店和超市三份。',
    steps: [
      { text: '按供应商分组', secs: 6, shot: 'calc' },
      { text: '分别算出合计，保存清单', secs: 9, shot: 'calc' },
    ],
    makes: { name: '三份供应商清单', kind: 'sheet' }, summary: '印刷厂、劳保店、超市各一份', preview: 'split', look: 'stack',
  },
  english: {
    title: '参观安排翻成英文', brief: '写完以后，再翻一份英文的。',
    steps: [
      { text: '阅读“参观安排.docx”', secs: 4, shot: 'writer' },
      { text: '逐段翻译', secs: 14, shot: 'writer' },
      { text: '填上时间和人数，保存', secs: 6, shot: 'writer' },
    ],
    makes: { name: '参观安排（英文）.docx', kind: 'doc' }, summary: '七段都翻好了，时间和原文一致', preview: 'plan', look: 'page',
  },
} satisfies Record<string, Recipe>;
export type RecipeName = keyof typeof RECIPES;

export const anything = (title: string, brief: string, en = false): Recipe => ({
  title, brief,
  steps: [
    { text: en ? 'Review the request' : '看要求，准备材料', secs: 6, shot: 'idle' },
    { text: en ? 'Prepare the draft' : '按要求整理内容', secs: 16, shot: 'welcome' },
    { text: en ? 'Edit the draft' : '修改初稿', secs: 7, shot: 'welcome' },
    { text: en ? 'Save' : '保存', secs: 4, shot: 'welcome' },
  ],
  makes: { name: `${title}.docx`, kind: 'doc' }, summary: en ? 'Draft complete' : '按你说的做好了', preview: 'welcome', look: 'page',
});

export function setupFor(name: string, language: Settings['language'] = 'zh'): Recipe {
  const { setup } = textIn(language);
  return {
    title: setup.title(name), brief: setup.preparing,
    steps: Object.values(setup.steps).map((text) => ({ text, secs: text === setup.steps.copy ? 20 : 5, shot: 'idle' })),
    makes: null, summary: '', preview: '', look: 'page',
  };
}

export const FLAGS: Flag[] = ['teal', 'ochre', 'indigo', 'moss', 'plum', 'slate'];
export const DEFAULT_SPEC = { cores: 2, memory: 4, disk: 40, apps: ['LibreOffice', 'Chromium'] };
