// Sample common Chinese characters without replacement to check IME input.
export const COMMON = '的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处世车价格议安排附永';
export const sample = (many: number) => { const left = [...new Set(COMMON)]; return Array.from({ length: many }, () => left.splice(Math.floor(Math.random() * left.length), 1)[0]).join(''); };

export const imeText = '输入法的字，';
export const mixedText = '你好, IME abc';
export const userFolder = '中文用户名';
export const diskName = '我的工作电脑.qcow2';
export const subfolder = '中文文件夹/english.qcow2';
export const temporary = '临时文件';
export const greeting = '你好，今天开会。';
export const LONG = ['各位家长，本周五下午两点半在三楼阶梯教室召开期末家长会，请提前十分钟签到入座，并带好孩子的成绩单和笔记本。',
    '为了让新来的同事尽快熟悉业务流程，我们准备从下个月起每周安排两次内部培训，内容包括合同审核、发票报销以及客户回访。',
    '昨晚突降暴雨，南边仓库屋顶漏水，幸亏值班员及时发现并转移了贵重器材，损失不大，但照明线路仍需请专业电工重新检修。'];
export const ROWS = [['品名', 'Qty', '单价'], ['笔记本', '12', '3.5'], ['钢笔（黑）', '7', '19.9']];
export const endMarker = '完';
export const punctuation = '中文，标点：“引号”（括号）——破折号……￥100，《书名》、①②③';
export const endWord = '结束';
export const subject = '会议通知';
export const time = '时间：';
export const month = '月';
export const morning = '日上午';
export const location = '点，地点：三楼会议室（靠窗）。';
export const reminder = '请大家准时到。';
export const letter = '会议通知\n时间：11月21日上午9点，地点：三楼会议室（靠窗）。\n请大家准时到。';
export const terminal = '你好，终端';
export const pasteCommand = 'echo 粘贴进来的命令 $((40+2))';
export const installed = '三、', interrupted = '不会丢';

export const scriptedQuestion = /有个问题要你决?定/;
export const directQuestion = /？|告诉我/;
