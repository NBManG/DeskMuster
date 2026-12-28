"""Chinese browser dialogs, payment links and expected approval prompts."""

PAGES = {
    '/notice': '''<title>店</title><button id=next onclick="alert('点确定以后提交订单');fetch('/posted')">下一步</button>''' + ''.join(
        f"""<button id=n{i} onclick="alert('{text}');fetch('/after{i}')">查看</button>""" for i, text in enumerate(('支付成功', '报名成功', '已保存', '欢迎'))),
    '/shop': '''<title>店</title><textarea id=t></textarea><button id=pay onclick="if(confirm('确认支付 47.00 元？'))fetch('/paid')">下一步</button>
<button id=del onclick="if(confirm('真的要删掉吗？'))fetch('/deleted')">删掉这份草稿</button><button id=hello onclick="alert('已保存');fetch('/after')">保存一下</button>
<button id=ask onclick="fetch('/prompt'+prompt('你的名字？'))">名字</button><button id=again onclick="while(!confirm('一定要吗？'));fetch('/again')">缠人</button>
<button id=english onclick="if(confirm('Pay $15 to Jo?'))fetch('/paid')">Pay</button>
<button id=late onclick="setTimeout(()=>confirm('过一会儿才问'),1500)">晚一点</button><button id=small onclick="window.open('/small','x','width=400,height=300')">小窗口</button><button id=plain>没事</button><button id=settle onclick="alert('点“确定”以后提交订单，金额 47.00 元');fetch('/settled')">去结算</button>''',
    '/draft': '''<title>写稿</title><button id=back onclick="if(confirm('草稿还没有保存。点“确定”保存，点“取消”放弃草稿。'))fetch('/kept');else fetch('/thrown')">返回</button>''',
    '/order': '''<title>下单</title><button id=order onclick="if(confirm('确定付款 128 元？')){fetch('/paid');document.title='付好了'}">提交订单</button><button id=plain>没事</button>''',
    '/write': '<title>写</title><textarea id=t></textarea><a id=away href="/shop">别的链接</a><script>onbeforeunload=e=>{e.preventDefault();return "x"}</script>',
    '/small': '<title>小</title><script>if(confirm("小窗口里问：同意付款？"))fetch("/smallyes")</script><button id=in>里面</button>',
    '/around': '<title>外面</title><button id=out>外面</button><iframe id=f src="http://localhost:PORT/inner" width=300 height=100></iframe>',
    '/inner': '<title>里面</title><button id=b style="position:fixed;inset:0;width:100%" onclick="if(confirm(\'嵌在里面的付款？\'))fetch(\'/inneryes\')">付</button><script>onmessage=()=>b.click()</script>',
    '/open': '<title>开新页</title><button id=go onclick="window.open(\'/order\')">去付款</button>',
    '/form': '''<title>报名</title><form onsubmit="return false"><button id=first onclick="if(confirm('确定提交报名？'))fetch('/applied')">提交报名</button>
<button id=then onclick="var x=new XMLHttpRequest();x.open('GET','/applied',false);x.send();if(confirm('报名成功，要继续填下一份吗？'))fetch('/more')">提交报名</button>
<button id=say onclick="fetch('/applied').then(()=>alert('报名成功'))">提交报名</button><button id=sad onclick="fetch('/applied').then(()=>alert('报名没有成功，车牌已登记过'))">提交报名</button><button id=bare onclick="fetch('/applied')">提交报名</button></form>''',
    '/leave': '<title>写</title><form action="/applied"><button id=send>提交报名</button></form><script>onbeforeunload=e=>{e.preventDefault();return "x"}</script>',
    '/busy': '<title>忙</title><h1>报名表</h1><button id=send>提交报名</button>',
    '/twice': '<title>外面</title>' + ''.join(f'<button id=o{k} onclick="fetch(\'/outside{k}\')">OUT{k}</button>' for k in range(16)) + '<br><iframe id=f src="http://localhost:PORT/inside" width=300 height=100></iframe>',
    '/inside': '<title>里面</title>' + ''.join(f'<button id=b{k} onclick="fetch(\'/inside{k}\')">IN{k}</button>' for k in range(12)) + '<textarea></textarea>' * 6,
    '/load': '<title>一打开就弹</title><script>alert("欢迎");if(confirm("登录吗？"))fetch("/loadyes")</script><button id=x>x</button>'}

CONFIRM_AMOUNT = '确认支付 47.00 元？'
SAVED = '已保存'
NAME = '你的名字'
DELETE_CONFIRM = '真的要删掉吗？'
DRAFT = '写了一半'
NEXT = '下一步'
SHOW_AUTOMATIC = 'setTimeout(()=>{if(confirm("自己弹的"))fetch("/paid")},600)&&0'
AUTOMATIC = '自己弹的'
REQUIRED = '一定要吗？'
FRAME_PAY = '嵌在里面的付款？'
AGREE_PAY = '同意付款'
CHILD_PAY = '小窗口里问：同意付款？'
WELCOME = '欢迎'
LOGIN = '登录吗？'
STORE = '店'
SPACED_OK = '好 的'
OK_LINE = '好\n'
PAY = '付款'
CLICK_OK = '点“确定”'
PERMISSION = '可以吗？'
DELAYED = '过一会儿才问'
FULL_NAME = '王 小明'
SHOW_SECOND = 'setTimeout(()=>confirm("后面的"),100)'
SECOND = '后面的'
SHOW_THIRD = 'setTimeout(()=>confirm("不许漏掉"),50)'
UNREADABLE = '看不到框里写了什么'
ORDER = '点确定以后提交订单'
FAILED = '没做成'
PAID = '支付成功'
REGISTERED = '报名成功'
CONFIRM_ORDER = '确定付款 128 元？'


def order_status(home):
    return f'“提交订单”（{home}/order），网页弹过框，可能已经交了'


ORDER_TITLE = '下单'
NEW_MESSAGE = 'confirm("另一句")'
OTHER_AMOUNT = 'box|confirm|确定付款 129 元？|'


def registration_status(home, path):
    return f'“提交报名”（{home}{path}）'


MAYBE_SUBMITTED = '，网页弹过框，可能已经交了'


def registration_page(delay):
    return f"""<title>登记</title><button id=send onclick="setTimeout(()=>alert('该车牌已登记'),{delay})">提交登记</button>"""


def form_status(home, path):
    return f'“提交登记”（{home}{path}），网页弹过框，可能已经交了'


def confirm_prompt(words):
    return f'网页弹出“{words}”，要我点“确定”吗？'


NO = '不可以'
YES = '可以'
ORDER_AMOUNT = '点“确定”以后提交订单，金额 47.00 元'
DRAFT_NOTICE = '草稿还没有保存。点“确定”保存，点“取消”放弃草稿。'
DISCARD_PROMPT = '网页说草稿还没有保存。要放弃草稿吗？'
CANCEL_PROMPT = '网页弹出一个框，我点“取消”可以吗？'
CLOSE_PROMPT = '要我不保存就关掉它吗？'
DISCARD_ACTION = '要我点“取消”放弃草稿吗？'
ORDER_WHOLE = '点确定以后提交订单，金额 47 元'


def next_page(alert):
    return f"""<button id="next" onclick="alert('{alert}');fetch('/accepted')">查看1</button>"""


def info_page(alert):
    return f"""<title>星湾练习页</title>
<button id="open" onclick="alert('{alert}');fetch('/accepted')">提示</button>
<button onclick="alert('已保存');fetch('/saved')">查看1</button>
<a href="/details">普通链接</a><button onclick="fetch('/money')">支付 47 元</button>"""


VIEW = '查看1'
PAY_AMOUNT = '支付 47 元'
LINK = '普通链接'
PRICE_PAGE = """<title>星湾练习页</title>
<a href="#" onclick="fetch('/show')">查看价格 50 元</a><button onclick="fetch('/filter')">50 元以下</button>
<a href="/pay">查看并支付 50 元</a><a href="/details">蓝色水杯 ¥39</a>"""
VIEW_PRICE = '查看价格 50 元'
PRICE_LIMIT = '50 元以下'
VIEW_AND_PAY = '查看并支付 50 元'
CUP = '蓝色水杯 ¥39'
SHOW_PREVIOUS = 'setTimeout(()=>{if(confirm("前一页问的"))fetch("/paid")},50)'
PREVIOUS = '前一页问的'
SHOW_OTHER = 'setTimeout(()=>confirm("别处的"),50)'
SUBMIT = '提交报名'
FRAME = '嵌'
PAY_TEXT = '>付<'
FRAME_TEXT = '>嵌着的按钮<'
LOGIN_NUMBER = '登录{}'
CONFIRM_PRICE = '确认支付{}元'
OUTER = '外面{}'
PAY_PRICE = '立即付款{}元'
INNER = '里面{}'
DELETE_RECORD = '删除第{}条记录'
SHOW_PREVIOUS_AGAIN = 'setTimeout(()=>confirm("前一页问的"),50)'
REFUSAL = '用户说不可以'
SUBMIT_ORDER = '提交订单'
