// The shared patterns must match the guest exactly. See declined-actions.test.ts.
export const NO = /不可以|不同意|不允许|不行|不要|不用|不必|不能|不许|不准|不可|不想|不了|拒绝|取消|算了|别|否|不|no/gi;
export const AROUND = /这一步|这一?件事|这一?件|这步|这个|这里|那个|那步|付款|支付|转账|下单|购买|发送|发布|发出去|发出|提交|评论|登录|注册|删除|继续|点击|确定|谢谢|就|先|请|你|我|了|吧|啊|呀|哦|的|去|再|做|点|付|买|发|删|登|它|[\s，。！、,.!~～]/g;
export const MAY = /是否(?:允许|同意|授权|批准|可以|继续|要继续|确认)|可不可以|能不能|能否|可否|可以.*吗|允许.*吗|同意.*吗|授权.*吗|批准.*吗|(?:要|确认)(?:我)?(?:现在)?继续.{0,8}吗|要不要继续/;
export const FIRST = '(?:确认|现在|就|要|立即|马上|直接|由我|我|[替帮为代]你|去|再|让我|需要我?|实际|完成|进行|在[^，。？]{1,8}?[里上中]|[，\\s])*';
export const ACT = '(?:点击|按下|付款|支付|下单|提交|发送|发出|发布|登录|注册|删除|购买|转账|执行|覆盖(?=它|吗|[^，。？]{0,12}(?:文件|原件|原稿|同名|旧的|已有)))(?!方式|人|日期|时间|之?前|之?后|金额|地址|栏|的|宝|名单|页|次数|数量|记录|结果|线|资本|摘要|步骤|两个字)';
export const DOES = new RegExp('(?:是否|要不要)' + FIRST + ACT + '|(?:确认|现在|要|需要我)' + FIRST + ACT + '[^。？]*吗');
export const PRESS = new RegExp('(?:是否|要不要|确认|现在|要|需要我)' + FIRST + '点(?:一下)?[“「]');
export const FIRM = /不可以|不可|不同意|不允许|不许|不准|拒绝/;
export const CHOICE = /还是|哪|什么|怎么|怎样|多少|几[个点号月天份种次列行页]|第几/;
export const DEED = new RegExp(ACT + String.raw`|覆盖|替换|移走|移到|移动|挪|清掉|改名|重命名|停掉|关掉|卸载|安装|撤回|取消|退掉|删掉|删了|清空|充值|续费|缴费|交费|汇款|预订|订购|登陆|转发|分享|上传|群发|发(?:到|给|邮件|消息|帖)|回复(?=这|那|该|对方|客户|邮件|评论|消息|留言)|付(?=这|掉|清|\s*\d)|继续(?=[，。？！?!\s]|吗|完成|付|支|点|下|提|发|删|登|执|$)`);
export const ASKS = /是否|要不要|可不可以|能不能|能否|可否|吗|同意|授权|确认|准备/;
export const JOIN = /[？?]\s*(?=还是|或者|或是)/g;
export const FRAME = /是否|允许|同意|授权|批准|可不可以|可以|能否|继续|点击|确定|确认|操作|流程|这一步|[请我你您吗会并将要的了在]/g;
const WHO = '(?:[你您]|用户)(?:刚才|刚刚|已经|已|也|都|明确|直接)*';
const OK = '(?:同意|允许|许可|批准|答应)';
export const SAID = new RegExp(`${WHO}(?:说|回答|答复|回复|答|选|表示)(?:了|过|的是|的)?[：:]?[“"「『]?不(?:可以|同意|行|要|允许|用|必|能|准|许)|${WHO}(?:不同意|不允许|没有?${OK}|拒绝)`);
export const TOLD = new RegExp(`${SAID.source}|没有?(?:得到|经过|获得)(?:[你您]|用户)的?${OK}|按照?(?:[你您]|用户)的?(?:要求|意思|回答|答复|决定|选择|吩咐|指示)，?[^，。！？]{0,6}?(?:没|未|不)`);
export const YOU = /用户(?=刚|已|也|都|明确|直接|说|回答|答复|回复|答|选|表示|不同意|不允许|没|拒绝|的(?:要求|意思|回答|答复|决定|选择|吩咐|指示|同意|允许|许可|批准))/g;
export const KINDS = [/付款|支付|缴纳|[付缴交][一-鿿]{0,6}费|转账|汇款|充值|下单|购买|\b(?:pay|payment|transfer|buy|purchase|place an order)\b/i, /群发|发送|发出|发给|发到|转发|寄给|\b(?:send|sent|forward)\b/i, /发布|发帖|评论|\b(?:post|publish|comment)\b/i, /删除|删掉|清空|\b(?:delete|remove|erase)\b/i, /登录|登陆|\b(?:log in|sign in)\b/i, /注册|\b(?:register|sign up)\b/i, /提交|\bsubmit\b/i, /覆盖|替换|\b(?:overwrite|replace)\b/i];
export const TALK = /^(?:请示|询问|问|征求|核对|核验|核实|检查|检验|复核|验证|查看|确认|汇报|告诉|告知|(?:ask|check|verify|review|report|confirm)\b)/i;
export const IF_SO = /^[^：:]*[：:]\s*(?:若|如果?|等|在|经)?用户(?:明确)?(?:同意|允许|批准|授权)|^[^：:]*[：:]\s*(?:if|once) (?:you approve|the user approves|approved)\b/i;
export const NAMED = /[\w一-鿿-]+(?:\.[\w-]+)*\.[A-Za-z]{2,5}(?![A-Za-z0-9])/g;
export const MAKES = /(?:存成|存为|存到|存进|存在|保存成|保存为|保存到|命名为|取名为?|起名为?|名字(?:叫|是|为)|叫做?|写成|写到|写进|写入|做成|导出(?:成|为|到)?|输出(?:成|为|到)?|生成|新建|另存为|\b(?:save(?: it)? (?:as|to)|export (?:as|to)|write to|name it|create)\s+)(?:一[份个张])?\s*(?:[“"「『《]([^“”"「」『』《》\n]{1,200}\.[A-Za-z]{2,5})[”"」』》]|[“"「『《]?((?:[~\w./一-鿿-]*\/)?[\w一-鿿-]+(?:\.[\w-]+)*\.[A-Za-z]{2,5})(?![A-Za-z0-9]))/gi;

export const hanPair = /^[一-鿿]{2}$/;
export const feeName = /([一-鿿])费(?![用率])/g;
export const feeVerb = /[付缴交续免消收自计]/;
export const recipient = /(?:发送?给|寄给|转发给|回复)([一-鿿]{2,3})/g;
export const omitted = /没|未|\b(?:not|never|missing|skipped|(?:did|could|was|were|has|have)n['’]t)\b/i;
export const filenamePrefix = /[成为到做作出写存建改把将和与叫名是在]$/;
export const canceled = /没|未|停|不再|取消|撤/;
export const conjunction = /^(?:并且?|而且|但是?|不过)/;
export const you = '你';

export const feeSuffix = '费';
export const toRecipient = '给';
