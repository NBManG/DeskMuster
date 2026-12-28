"""English and Chinese approval rules shared with the backend, plus Chinese desktop labels."""
import re

EN_NO = re.compile(r'^\s*(?:no(?:,? thanks)?|cancel|decline|do not allow|don[\x27’]t allow)[.!\s]*$', re.I)
EN_ASK = re.compile(r'(?:\b(?:(?:can|may|should|shall|could) (?:i|we)|do you want me to|would you like me to|ok to) (?:go ahead and )?|(?:^|[.])\s*)(?:click|press|pay|transfer|purchase|buy|place (?:an?|the|this) order|send|submit|publish|sign in|log in|register|delete|overwrite|discard|cancel|leave this page|proceed|continue)\b[^?]*\?', re.I)
EN_CHOICE = re.compile(r'\b(?:which|what|how|or)\b', re.I)

# Match Chinese refusals and the filler words that may surround them.
NO = re.compile(r'不可以|不同意|不允许|不行|不要|不用|不必|不能|不许|不准|不可|不想|不了|拒绝|取消|算了|别|否|不|no', re.I)
AROUND = re.compile(r'这一步|这一?件事|这一?件|这步|这个|这里|那个|那步|付款|支付|转账|下单|购买|发送|发布|发出去|发出|提交|评论|登录|注册|删除|继续|点击|确定|谢谢|就|先|请|你|我|了|吧|啊|呀|哦|的|去|再|做|点|付|买|发|删|登|它|[\s，。！、,.!~～]')

# The guest parses these Chinese markers even when the task is in English.
END = '结束：'
ENDS = re.compile(r'结束\s*[：:]\s*(.*\S)', re.S)     # Require a colon to distinguish a closing statement from a question about time.
WITHDRAWN = '用户说不可以'
REFUSED = re.compile(r'(?:用户|你|您)[^。；;]{0,16}(?:不可|不同意|不允许|不许|不准|拒绝)')     # Match a refusal in the assessment, including common typos.

MAY = re.compile(r'是否(?:允许|同意|授权|批准|可以|继续|要继续|确认)|可不可以|能不能|能否|可否|可以.*吗|允许.*吗|同意.*吗|授权.*吗|批准.*吗|(?:要|确认)(?:我)?(?:现在)?继续.{0,8}吗|要不要继续')
# Match a request for permission immediately before an action, excluding nouns like payment method.
# The backend checks these Chinese patterns against its own copy.
FIRST = '(?:确认|现在|就|要|立即|马上|直接|由我|我|[替帮为代]你|去|再|让我|需要我?|实际|完成|进行|在[^，。？]{1,8}?[里上中]|[，\\s])*'
ACT = ('(?:点击|按下|付款|支付|下单|提交|发送|发出|发布|登录|注册|删除|购买|转账|执行|覆盖(?=它|吗|[^，。？]{0,12}(?:文件|原件|原稿|同名|旧的|已有)))'
       '(?!方式|人|日期|时间|之?前|之?后|金额|地址|栏|的|宝|名单|页|次数|数量|记录|结果|线|资本|摘要|步骤|两个字)')
DOES = re.compile('(?:是否|要不要)' + FIRST + ACT + '|(?:确认|现在|要|需要我)' + FIRST + ACT + '[^。？]*吗')
PRESS = re.compile('(?:是否|要不要|确认|现在|要|需要我)' + FIRST + '点(?:一下)?[“「]')     # in the text with its quotes
FIRM = re.compile(r'不可以|不可|不同意|不允许|不许|不准|拒绝')     # A firm refusal still counts if the question is ambiguous.
CHOICE = re.compile(r'还是|哪|什么|怎么|怎样|多少|几[个点号月天份种次列行页]|第几')
DEED = re.compile(ACT + r'|覆盖|替换|移走|移到|移动|挪|清掉|改名|重命名|停掉|关掉|卸载|安装|撤回|取消|退掉|删掉|删了|清空|充值|续费|缴费|交费|汇款|预订|订购|登陆|转发|分享|上传|群发|发(?:到|给|邮件|消息|帖)|回复(?=这|那|该|对方|客户|邮件|评论|消息|留言)|付(?=这|掉|清|\s*\d)|继续(?=[，。？！?!\s]|吗|完成|付|支|点|下|提|发|删|登|执|$)')     # Distinguish permission to act from a choice between options.


# A follow-up question about details does not cancel an earlier request for permission.
SENTENCE = re.compile(r'(?:“[^”]*”|「[^」]*」|https?:[/]{2}[^\s“”，。；？（）()]+|[.](?!\s)|[^.。？！?!\n])+[。？！?!]*')

# Strip verbs attached to Chinese filenames before comparing the names.
LEAD = re.compile('^(?:(?:是否|可以|允许|同意|需要|现在|确认|要|我|你|您|请|就|再|先|把|将|从|给|用|往|的|和|与|这份|那份|这个|那个|旧的|原来|文件|表格|文档|另存为|保存为|保存成|保存到|存成|存为|存到|写成|写入|写到|改成|改为|叫做|名为|'
                  '删除|删掉|覆盖|替换|打开|关闭|查看|读取|生成|制作|新建|创建|整理|发送|上传|提交|重命名)(?=[^.]))+')

ASKS = re.compile('是否|要不要|可不可以|能不能|能否|可否|吗|同意|授权|确认|准备')
JOIN = re.compile('[？?]\\s*(?=还是|或者|或是)')     # Two alternatives can span a question mark.

# Separate requests for information from requests to authorize an action.
TELLS = re.compile('确认(?:一下|下)?(?!一下|下|后|以后|之后|是否|现在|就|要|我|可以|允许|同意|[^，。？！?!：:]*(?:吗|金额|收款|价格|订单|账单|费用|' + ACT + '))[^，。？！?!：:\\s]{2,}(?=[，。？！?!]|$)')

TALK = re.compile('核对|检查|复核|汇报|说明|告诉|总结|报告|回复|回答')     # steps that may well be done without touching the computer
ASKS_PERMISSION = '是否|允许|同意|确认|可以|要不要|吗'
REQUEST = '是否|允许|同意|可以|要不要|吗'
CANCEL_ACTION = '取消|放弃|丢弃|丢掉|舍弃|不(?:要|用)?保存|关掉|关闭|关了'
PRESS_CANCEL = '[点按选](?:击|择|一下|下)?[“「"]?取消'
DECLINED = r'(?:已|刚才|刚刚|之前|您|你)[^，。？]{0,8}(?:拒绝|不可以|不同意|不允许|不要)|拒绝的'
RETRY = r'停止|结束|放弃|到此为止|(?:其他|别的)的?[^，。？]{0,8}(?:方式|办法|方法)|换一?[种个]?(?:方式|办法|方法|做法)|(?:仍|还是|重新|再次)[^，。？]{0,6}(?:允许|同意|继续|执行|点击)'
ALTERNATIVE = '还是|或者|或是'
FILLER = r'是否|允许|同意|授权|批准|可不可以|可以|能否|继续|点击|确定|确认|操作|流程|这一步|[请我你您吗会并将要的了在]'
PAIR = '[\u4e00-\u9fff]{2}'
ACKNOWLEDGED = '不可以|不同意|不允许|不让|拒绝|没有?(?:同意|允许)|取消|按.{0,6}(?:要求|意思)'
COMPLETED = r'已经?[^，。？]{0,4}?(?:付款|支付|转账|发送|发布|删除|登录|注册|下单|提交)(?:成功|完成)?|(?:付款|支付|转账|发送|发布|删除|登录|注册|下单|提交)(?:已经?)?(?:成功|完成|记录|页面)'
NEGATED = r'(?:不会|不用|不必|不|未|没有|无需)(?:再|涉及|进行)?(?:立即|直接)?(?:付款|支付|转账|发送|发布|删除|登录|注册|下单|提交)|(?:付款|支付|转账|提交|下单)(?:方式|日期|时间|金额|之?前|之?后)'
PAYMENT = '支付|付款|转账'
PAY = '付款'
ACTION = '发送|发布|删除|删掉|登录|注册|下单|提交|(替换|覆盖)(?!全|率|面|范围)'
FILE_PREFIX = '^.*(?:替换|覆盖|旧的|已有的?|把)'
REMOVE = '删掉'
DELETE = '删除'

NUMBER = r'\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?'
# Match supported currencies, excluding Chinese large-number suffixes.
MONEY = re.compile(rf'(?:[¥$€£]|\b(?:RMB|CNY|USD|EUR|HKD))\s*({NUMBER})(?![\d.,]*\s*[万亿])|({NUMBER})\s*(?:元|块|美元|欧元|港元|港币|人民币|RMB|CNY|USD|EUR|HKD)', re.I)
APPROVAL = '确认|同意|授权|允许'
ORDER = '下单'
PURCHASE = r'购买|提交[^，。？]{0,8}订单|\b(?:pay|payment|purchase|buy|transfer|place (?:an?|the|this) order)\b'

# A step may inspect the screen without interacting with it.
ONLY_LOOKS = re.compile('先?(?:查看|看看|看一?下|看一眼|看|观察|检查|确认|了解|截图|截屏)(?:一下)?(?:(?:当前|现在|目前|此刻|的|整个|电脑|桌面|屏幕|画面|窗口|界面|环境|状态|状况|情况|现状|局面|内容|截图|和|与|、))*')

BEFORE_NAME = re.compile('[成为叫到名是把将给在存写建改删开打用看读和与及或的译理查对核据照印出入传载换较从去份个张篇下览文件]')   # A Chinese instruction can run straight into a filename without a space.

# Match the entire alert. A previous registration or a sent verification code proves nothing here.
DONE = re.compile(r'(?:报名|预约)(?:成功|完成)'   # These Chinese labels can also indicate that registration has closed.
                  r'|(?:保存|提交|登记|支付|付款|缴费|发送|发布|下单|预订|申请|修改|更新|添加|操作)(?:成功|完成|完毕)'
                  r'|已经?(?:保存|提交|发送|发布)了?|success|(?:saved|submitted|sent)(?:\s+successfully)?'
                  r'|successfully\s+(?:saved|submitted|sent)|(?:payment|submission)\s+(?:successful|complete)', re.I)
WELCOME = r'欢迎|welcome'

# Match application names in English and Chinese.
NAMES = {w: name for name, words in dict(
    writer='writer libreofficewriter word lowriter 文字处理 文档', calc='calc libreofficecalc excel localc 表格 电子表格', editor='editor mousepad texteditor notepad 文本编辑器 记事本',
    files='files thunar filemanager explorer 文件管理器', browser='browser chromium chrome 浏览器', settings='settings xfce4settingsmanager 设置').items() for w in words.split()}

READ_ONLY = '只读|唯讀|read-only'
