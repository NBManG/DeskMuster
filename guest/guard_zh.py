"""Button labels and payment details in Chinese and English."""
import re

# Match English and Chinese button labels for actions that need approval.
WORDS = dict(
    pay=r'付款|支付|去付|立即购买|立即开通|立即抢购|马上抢|提交订单|确认订单|下单|结算|结账|充值|打赏|转账|汇款|续费|开通会员|购买|'
        r'\b(?:pay(?:now)?|repay|payment|check ?out|buy(?:now)?|purchase|donate|subscribe|transfer|remit|renew|top up|add funds|recharge|'
        r'(?:place|submit|complete|finish|confirm|finalize) (?:(?:an?|my|your|this|the) )?order|order ?now|send money|'
        r'(?:send|leave|add) (?:a )?tip|join premium|upgrade to pro|start membership)\b',
    send=r'发送|发出|发布|发表|群发|投稿|寄出|回复|评论|转发|分享|'
         r'\b(?:send|resend|post|publish|reply|tweet|retweet|repost|share|comment|broadcast|go live|'
         r'submit (?:an? )?(?:message|article|story)|(?:forward|e?mail|deliver|invite|release) (?:it|this|now|message|to|all|the|by))\b',
    login=r'登录|登陆|登入|注册|授权并|'
          r'\b(?:sign ?(?:in|into|up)|log ?(?:in|into|on)|authori[sz]e|(?:allow|grant) (?:account )?access|register|'
          r'create (?:an? )?account|join now|enter account|continue with (?:google|email|apple|facebook|microsoft))\b',
    delete=r'删除|清空|清除全部|抹掉|注销|移到回收站|移至回收站|永久|覆盖|'
           r'\b(?:delete|remove|erase|wipe|overwrite|replace|discard|destroy|clear (?:all|everything)|'
           r'(?:empty|move to) (?:the )?(?:trash|(?:recycle )?bin)|(?:close|deactivate|cancel) (?:(?:my|your|the) )?account)\b')
WORDS = {kind: re.compile(words, re.I) for kind, words in WORDS.items()}

MONEY = re.compile(r'(?:[¥￥$€£]\s?\d[\d,]*(?:\.\d+)?|\d[\d,]*(?:\.\d+)?\s?(?:元|美元|USD|CNY|SGD|EUR|GBP))', re.I)
# Only a complete price range counts as a filter. Ask about any additional action.
PRICE_RANGE = re.compile(
    rf'(?:{MONEY.pattern}\s*(?:以下|以上|以内|及以下|及以上|or (?:less|more))|'
    rf'(?:under|over|up to|below|above|less than|more than|低于|高于|不超过|[<>≤≥])\s*{MONEY.pattern}|'
    rf'(?:{MONEY.pattern}|[\d,.]+)\s*(?:[-–—~至到]|to)\s*(?:{MONEY.pattern}|[\d,.]+))', re.I)

# Some links expand details in place. Match the entire label so a payment cannot slip through.
PRICE_INFO = re.compile(
    rf'(?:(?:查看|显示|查询)?(?:价格|报价|详情)|(?:view|show|see|check) (?:price|details))\s*[:：]?\s*{MONEY.pattern}(?:起)?|'
    rf'{MONEY.pattern}(?:起)?\s*(?:(?:查看|显示)?(?:价格|详情)|(?:view|show|see) details)', re.I)
PAID_ACTION = re.compile(r'开通|抢购|解锁|升级|订阅|\b(?:unlock|upgrade|get access)\b', re.I)


# Strip prices and units before deciding whether the label describes an action or just a product.
PRICE = re.compile(rf'{MONEY.pattern}(?:\s*/\s*(?:月|年|次|份|件|人|mo(?:nth)?|y(?:ea)?r))?起?', re.I)
PAY_LINK = re.compile(
    rf'(?:(?:查看(?:价格|详情)?|确认|同意)(?:并|后)?|(?:view|show|see|check)(?: price| details)? and )?'
    rf'(?:立即|马上|现在|直接|一键|免密|自动|去)?(?:{WORDS["pay"].pattern}|{PAID_ACTION.pattern})'
    r'(?:会员|全文|套餐|订单| (?:now|here|it|for|today|monthly|yearly|it now))?', re.I)

SUMMARY = re.compile(r'合计|总计|应付|实付|小计|总价|\b(?:subtotal|total|amount due|order summary)\b', re.I)
# A keyword in the label of a navigation or cancellation control isn't an instruction to act.
QUIET = re.compile(r'(?:(?:no,? )?(?:do not|don\'t|cancel) (?:delete|send|pay|payment|purchase)|'
                   r'(?:payment|login|log in|purchase) history|post (?:office|it)|reply count|'
                   r'(?:clear|remove) (?:all )?(?:search(?: box| history)?|filters?)|'
                   r'(?:不|取消)(?:删除|发送|付款|支付)|清空(?:搜索框?|筛选条件))', re.I)
# Navigation and local edits remain harmless on a checkout page. Only exact captions qualify.
NAVIGATION = re.compile(
    r'add to (?:the )?(?:cart|bag|basket)|search|(?:apply )?(?:filters?|sorting)|sort(?: by)?|[+−-]|'
    r'(?:increase|decrease) quantity|edit(?: address)?|back(?: to (?:the )?cart)?|close|dismiss|'
    r'(?:show|view) (?:order )?details|(?:apply|use) (?:a )?(?:coupon|promo code)|'
    r'(?:show|hide|forgot) password|(?:change |switch )?language|english|chinese|'
    r'加入购物车|搜索|(?:应用)?筛选|排序|(?:增加|减少)数量|编辑|修改地址|返回(?:购物车)?|关闭|'
    r'查看(?:订单)?详情|使用优惠券|(?:显示|隐藏|忘记)密码|切换语言|中文|简体中文|繁體中文|英文')
# A short label needs another independent clue. Don't treat its own text in the dialog as evidence.
AMBIGUOUS = {
    'pay': (('order', 'tip', 'get it now'), r'\b(?:total|price|amount|billing|checkout)\b|金额|总价'),
    'send': (('mail', 'email', 'forward', 'release', 'invite', 'deliver'), r'\b(?:recipient|message|subject|compose|to:|draft|inbox|email address|invite by email)\b|@|收件人|邮件'),
    'login': (('allow', 'get started'), r'\b(?:account|access|permission|password|oauth)\b|账号|权限'),
    'delete': (('clear', 'empty', 'trash'), r'\b(?:files?|folder|records?|recycle bin|trash bin|all data)\b|回收站|文件'),
}

# Even a plain link needs approval when its entire label names the action.
DEED = re.compile(r'^\W*(?:(?:立即|马上|现在|确认|去|直接)?(?:支付|付款|购买|下单|转账|汇款)|(?:立即|马上|现在|确认|一键)(?:充值|续费|支付|付款)|(?:微信|支付宝|余额|免密)支付|马上抢|立即开通|立即抢购|(?:提交|确认)订单|(?:确认并|同意并)(?:支付|付款)|pay(?: now| here)?|paynow|buy(?: it)?(?: now)|order now|place (?:your |my |the )?order|'
                  r'(?:confirm|complete|make|submit|authori[sz]e) (?:and pay|(?:the |your |a )?(?:payment|order|purchase)))(?:\W*[¥￥$€£]?\s?\d[\d,.]*\s?(?:元|美元|USD|CNY|SGD)?(?: now)?)?\s*(?:[（(][^（）()]{0,20}[）)])?\W*$', re.I)
# A label that says nothing by itself. Its form, dialog and address decide.
PLAIN = re.compile(r'^\W*(确定|确认|提交|继续|同意|好|是|完成|下一步|ok|yes|confirm|submit|continue|agree|next|done|go|enter)?\W*$', re.I)

# Recognize submissions and edits even on pages with no explicit form.
SUBMIT = re.compile(r'(?P<submit>提交|submit)|登记|预订|预约|报名|申请|保存|确认|确定|签到|打卡|投票|领取|兑换|新增|创建|confirm|register|\bbook\b|apply|\bsave\b|\bvote\b|\bcreate\b|check.?in|enrol', re.I)
# When a task may only look, these are asked about as well.
WRITES = re.compile(r'添加|加入|更新|修改|完成|删除|取消(登记|预约|预订|报名|申请|订单)|重试|再(填|交|来)一|\badd\b|\bupdate\b|\bchange\b|\bfinish\b|\bdone\b|\bretry\b', re.I)
CARD = '卡号'
AMOUNT = '金额'
SEARCH = '搜索|搜一下|查找'
CURRENCY = '元|美元'
SAVE = '另存|保存|save'
CANCEL = '取消'
DELETE = '删'
CANCEL_BUTTON = r'取消|\bCancel\b'
SUBMISSION = r'提交|submit'
