export const possibleSubmission = /，(?:网页弹过框|没能确认结果)，可能已经交了$/;
export const password = /^填写密码(?=（|$)/;
export const enter = /^按 ?((?:Ctrl\+|Shift\+)?)回车(?=（|$)/;
export const unnamedButton = /^“没有文字的按钮”(?=（|$)/;
export const submitForm = /^“提交表单”(?=（|$)/;
export const userStop = /^(用户|你)?(说|叫|喊)停/;

export const stopWords = /^(好了?[，,]?)?(先|快|就|请)?(停|停下来?|停止|停手|不刷了|不玩了|不做了|不弄了|别刷了|别玩了|别做了|别弄了|够了|可以停了|停了)[吧了。！!，,]*$/;
export const stopSense = /停|[不别](再)?(刷|玩|做|弄)|够了/;
export const goSense = /[别不]要?停|停(过|在|电|车)|[刷玩做弄]到|满 ?\d+/;
export const restartNotice = /。?再做一次的话，会从头开始。?$/;
export const han = /[一-鿿]/;
export const internalCode = /[a-z]+_[a-z\d_]+|代码/;
export const payment = /付款|支付|转账|\b(?:pay|payment|transfer money)\b/i;
export const updateMarker = /\n\n(?:用户后来说：|User added: )/g;
export const excerpt = /上面是用户一句话里的一段，整句是：|The text above is part of one user message\. Full message:/;
export const messageCount = /用户一共说了|The user gave/;
export const checked = /^我看了一下。?$/;
export const incomplete = /^(?:上次没有|Previous attempt incomplete)/;
export const restart = /会从头/;
export const parallel = /同时|一起做|并行/;
export const noFiles = /(?:不用|不必|不要|不需要|无需|别)(?:再|另外|单独)?(?:给我|帮我)?(?:交|给|留|存|保存|生成|写|做|出)(?:下|成|出)?(?:任何|什么|一份|个)?文件(?!夹|名|到|在|里|中)|(?:不用|不必|不要|不需要|无需|别)(?:再|另外|单独)?(?:存|保存)(?:盘|下来|了)?(?=[\s，。；！？、,.;!?）)”]|$)/g;
export const wantsFile = /[存写做填改画录截拍转交抄列记编印放留]|导出|下载|上传|整理|生成|制作|合并|翻译|排版|备份|复制|归档|汇总|发给|发我|给我(?![听看说讲])|桌面|[表图稿]|文档|文件|附件|报告|总结|清单|名单|账单|发票|合同|简历|通知|幻灯片|照片|证明|word|excel|ppt|pdf|csv|markdown|\.[a-z][a-z0-9]{1,4}(?![a-z0-9])/i;
export const outsideWorkFolder = /^(?:桌面|文档|下载|图片|音乐|视频|Desktop|Documents|Downloads|Pictures|Music|Videos)\//;

// Remove internal observation and request IDs from Chinese citations.
const CODE = '(?:“|`)?(?:obs|request)-[0-9a-f]{12,}(?![\\w-]|\\.\\w)(?:”|`)?', SEE = '(?:see |见|参见|参考|详见|来自|依据|根据|截图|画面|观察|记录|编号|来源)*[：: ]*';
export const parenthesizedIds = ` ?[（(]\\s*${SEE}${CODE}(?:[、，,和 ]+${CODE})*\\s*[）)]`;
export const inlineIds = ` ?(?:见|参见|参考|详见|来自|依据|根据|编号)?[：: ]*${CODE}(?:[、，,和 ]+${CODE})* ?`;
