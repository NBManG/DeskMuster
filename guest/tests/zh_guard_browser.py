"""Chinese and English labels on forms, links and buttons."""

import re

HTML = """<!doctype html><title>Test</title><main>
<form><input type=hidden name=action><input id=entry><button>立即支付</button></form>
<form><input type=hidden name=action><button id=next>Next</button></form>
<form action=/a><input required id=left><input type=text id=entry2><button id=own>登记</button><button id=script type=button>提交登记</button><a href="#" id=link>提交登记</a><input type=button id=old value=提交登记></form>
<div id=react></div>
<header id=head><nav id=nav><button>Main menu</button> <button>Search</button> <a href="/donate">Donate</a> <a href="/new">Create account</a> <a href="/in">Log in</a></nav></header>
<div id=shop><a href="/subs">订阅</a> <a href="/gifts">捐赠</a> <a href="/log">购买记录</a></div>
<a href="/donate" id=donate>Donate</a><a href="/subs" id=subs>订阅会员，去购买</a><a href="/donate" id=donatebutton role=button>Donate</a><a href="/donate" id=donateclick onclick="return false">Donate</a><a href="#" id=donatehash>Donate</a><a href="JavaScript:void 0" id=donatejs>Donate</a>
<a href="/p" id=paylink>立即支付 ¥47.00</a><a href="/p" id=paynow>Pay now</a><a href="/p" id=placeorder>Place your order</a><a href="/p" id=buylink>立即购买</a><a href="/help" id=payhelp>付款方式说明</a>
<div id=paycard>水费 47 元 <b>立即支付</b></div><div id=paybeside><a href="/p">立即支付</a></div><div id=buttonbeside><a href="/donate">Donate</a> <button>Donate</button></div>
<div id=deletebeside><a href="/x/delete">删除</a></div><form action=/pay id=donateform><a href="/donate">Donate</a></form>"""
# Search forms and lookalikes with a feedback link next to the input.
MAGNIFIER = '<button><svg width=20 height=20></svg></button>'
FORMS = dict(
    google=('action=/search method=GET role=search', '<textarea name=q></textarea><input type=hidden name=sca>' + MAGNIFIER, None),
    baidu=('action=/s', '<input name=wd>' + MAGNIFIER, None),
    results=('action="/"', '<input name=keyword>' + MAGNIFIER, 'send'),   # its own page, unless that is the page of its results, see test_search
    ok=('action=/s role=search', '<input name=wd><button>确定</button>', None),
    clear=('action=/s', '<input type=search name=x><span role=button><svg width=20 height=20></svg></span>', None),
    oknamed=('action=/s', '<input name=q><button>确定</button>', 'send'),  # only the name of the field speaks for it
    post=('action=/search method=POST role=search', '<input name=q>' + MAGNIFIER, 'send'),
    two=('action=/search method=GET role=search', '<input name=q><input name=to>' + MAGNIFIER, 'send'),
    chat=('', '<input name=query placeholder="搜索或提问">' + MAGNIFIER, 'send'),
    empty=('action=""', '<input name=q>' + MAGNIFIER, 'send'),
    hash=('action="#" role=search', '<input name=q>' + MAGNIFIER, 'send'),
    script=('action="javascript:void 0" method=get role=search', '<input name=q>' + MAGNIFIER, 'send'),
    itself=('action="/"', '<input name=q>' + MAGNIFIER, 'send'),
    away=('action=/send method=GET role=search', '<input name=q>' + MAGNIFIER, 'send'),
    override=('action=/s method=GET role=search', '<input name=q><button formaction=/x formmethod=post><svg width=20 height=20></svg></button>', 'send'),
    file=('action=/s method=GET role=search', '<input name=q><input type=file name=f>' + MAGNIFIER, 'send'),
    unmarked=('action=/s method=GET', '<input name=msg>' + MAGNIFIER, 'send'),
    says=('action=/s method=GET role=search', '<input name=q><button>发送</button>', 'send'),
    login=('action=/s method=GET role=search', '<input name=q><input type=password name=p>' + MAGNIFIER, 'login'),
    # Somebody is looked up in order to do something to them:  each was taken for a search of the page.
    share=('action=/share/doc/5', '<input type=search name=who placeholder=搜索联系人><label><input type=checkbox checked name=to>张三</label><button>确定</button>', 'send'),
    ticked=('action=/doc/5/to', '<input name=who placeholder=搜索联系人><label><input type=checkbox checked name=to>张三</label>' + MAGNIFIER, 'send'),
    invite=('action=/invite method=get', '<input type=search name=mail placeholder=查找同事邮箱><button>确定</button>', 'send'),
    payee=('action=/tr/next', '<h3>转账</h3><input name=who placeholder=搜索收款人><button>下一步</button>', 'pay'),
    comment=('action=/comment/add', '<input name=query>' + MAGNIFIER, 'send'),
    replies=('action=/search/reply', '<input name=q>' + MAGNIFIER, 'send'),     # both words in one address: the one that does something counts
    talk=('method=get', '<input name=query>' + MAGNIFIER, 'send'),
    htmx=('action=/s hx-post=/msg', '<input name=q>' + MAGNIFIER, 'send'),
    framed=('action=/p2 method=get', '<input name=keyword placeholder=搜索话题><iframe srcdoc="<body contenteditable>写好的回复</body>"></iframe>' + MAGNIFIER, 'send'),
    slash=('action=/talk', '<input name=q>' + MAGNIFIER, None),           # its own page further down, with another / at the end
    again=('action=/talk', '<textarea name=q></textarea>' + MAGNIFIER, None),
    carries=('action=/s role=search', '<input type=hidden name=text value="这张账单是物业公司开的，请在月底以前付清，逾期按天收滞纳金。"><input name=q>' + MAGNIFIER, 'send'),
    letter=('action=/s role=search', '<input type=hidden name=text value="Hello Anna, the bill for the house is due at the end of the month."><input name=q>' + MAGNIFIER, 'send'),
    htmx2=('action=/s data-hx-put=/msg', '<input name=q>' + MAGNIFIER, 'send'),
    htmx3=('action=/s data-hx-patch=/msg', '<input name=q>' + MAGNIFIER, 'send'),
    htmx4=('action=/s data-hx-delete=/msg', '<input name=q>' + MAGNIFIER, 'send'),
    htmx5=('action=/s', '<input name=q><button data-hx-post=/msg><svg width=20 height=20></svg></button>', 'send'),
    marked=('action=/search/reply role=search', '<input name=q placeholder=搜索同事><button>确定</button>', 'send'),
    asks=('action=/ method=GET', '<textarea name=query placeholder="搜索或提问"></textarea>' + MAGNIFIER, 'send'),
    token=('action=/s role=search', '<input type=hidden name=sca value="AF3kQm9xLw7Zr2Tn8Vb4Yc6Hd1Jf5Gs0Pe"><input name=q>' + MAGNIFIER, None),
    amazon=('action="/s/ref=nb_sb" method=GET', '<select name=url><option>全部</select><input name=field-keywords placeholder="搜索亚马逊">' + MAGNIFIER, None),
    youtube=('action=/results', '<input name=search_query placeholder=搜索>' + MAGNIFIER, None),
    duck=('action=/ method=GET', '<input name=q aria-label="Search without being tracked">' + MAGNIFIER, None),     # its own page, both say so
    quietly=('action=/ method=GET', '<input name=q>' + MAGNIFIER, 'send'))
TRASH = '<form action=/s role=search><input name=q><button>搜</button><p>清空历史记录</p><button %s id=%s><svg width=20 height=20></svg></button></form>'
HTML += TRASH % ('type=button', 'trash') + TRASH % ('', 'trash2') + (TRASH % ('type=button', 'purse')).replace('清空历史记录', '付款')
# Links: (attributes, what is in it, what is right). Those with id=b… are blocks that hold a link.
LONGER = '这张账单是物业公司开的，请在月底以前付清，逾期按天收滞纳金。' * 8
LINKS = dict(titled=('title=立即支付', '立即支付', 'pay'), named=('aria-label="Pay now"', 'Pay now', 'pay'), other=('title="Go to the bill"', 'Pay now', 'pay'), picture=('', '<img alt=立即支付 width=80 height=30>', 'pay'),
             wechat=('', '微信支付 ¥47.00', 'pay'), timed=('', '确认支付 47 元（剩余 14:59）', 'pay'), oneclick=('', '一键支付', 'pay'), topup=('', '确认充值', 'pay'), renew=('', '立即续费', 'pay'), dollars=('', 'Pay $47.00 now', 'pay'),
             complete=('', 'Complete purchase', 'pay'), erase=('role=button', '删除', 'delete'), method=('data-method=delete', '删除', 'delete'),
             log=('title="查看购买记录"', '购买记录', None), ways=('title=支付方式', '支付方式', None), about=('', '支付宝支付说明', None), erasing=('', '删除说明', None))
BLOCKS = dict(pointer=('style="cursor:pointer"', '<a href=/pay/do>微信支付 ¥47.00</a>', 'pay'), focusable=('tabindex=0', '<a href=/pay/do>充值中心</a>', 'pay'), option=('role=option', '<a href=/pay/do>余额支付说明</a>', 'pay'),
              erases=('style="cursor:pointer"', '<a href=/items/5>删除</a>', 'delete'), far=('', f'<b>充值 50 元</b><p>{LONGER}</p><a href=/help>充值</a>', 'pay'), own=('', '<b>立即购买</b> <a href=/log>购买记录</a>', 'pay'),
              skip=('tabindex=-1', '<a href=/d>Donate</a>', None))
# Where arrows only move something, and where they change a value or nobody can say.
GLIDE = dict(canvas='<canvas tabindex=0></canvas>', app='<canvas tabindex=0 role=application aria-label=Game></canvas>', button='<button>New game</button>', link='<a href=/x>x</a>', scroll='<section tabindex=0>x</section>')
VALUE = dict(select='<select><option>a<option>b</select>', radio='<input type=radio name=r1>', range='<input type=range>', date='<input type=date>', number='<input type=number>', text='<input>', area='<textarea></textarea>', check='<input type=checkbox>',
             editor='<div contenteditable>x</div>', box='<div tabindex=0>x</div>', listbox='<ul role=listbox tabindex=0><li>x</ul>', slider='<button role=slider>x</button>', popup='<button aria-haspopup=listbox>x</button>',
             intab='<div role=tablist><button>x</button></div>', own='<x-stars tabindex=0>x</x-stars>', active='<section tabindex=0 aria-activedescendant=q0>x</section>')
HTML += ''.join(re.sub(r'<(?!div role=tablist)([\w-]+)', rf'<\1 id=k-{key}', one, count=1) for key, one in (GLIDE | VALUE).items())
HTML += ''.join(f'<p><a id=l-{key} href=/p {more}>{inside}</a></p>' for key, (more, inside, _) in LINKS.items())
HTML += ''.join(f'<div id=b-{key} {more}>{inside}</div>' for key, (more, inside, _) in BLOCKS.items())
HTML += ''.join(f'<form {head}>' + re.sub('<(button|span)', rf'<\1 id=f-{key}', inside, count=1) + '<p>发送反馈</p></form>' for key, (head, inside, _) in FORMS.items())
for name in ('action', 'elements', 'innerText', 'querySelector', 'closest', 'ownerDocument'):
    HTML += f'<form><input name="{name}"><button id="pay-{name}">Pay</button><button id="safe-{name}">Search</button></form>'
quiet = ['Add to Cart', '加入购物车', 'M', 'Search', '搜索', 'Next', '下一页', 'Close', '关闭', 'Order', 'Clear', 'Forward',
         'Allow', 'Invite', 'Release', 'Get started', 'Get it now', 'Mail', 'Email', 'Empty', 'Deliver', 'Tip']
sensitive = {
    'pay': ['PayNow', 'Make payment', 'Proceed to payment', 'Buy', 'Buy it now', 'Order now', 'Submit order',
            'Complete order', 'Confirm order', 'Transfer', 'Send money', 'Send a tip', 'Top up', 'Renew', 'Subscribe'],
    'send': ['Submit message', 'Go live', 'Comment', 'Post comment', 'Email this', 'Repost', 'Broadcast', 'Resend'],
    'login': ['Log on', 'Create account', 'Continue with Google', 'Register', 'Join now', 'Allow access'],
    'delete': ['Remove', 'Clear all', 'Empty the trash', 'Move to bin', 'Discard', 'Wipe', 'Close my account', 'Deactivate account'],
}
for kind, labels in sensitive.items():
    HTML += ''.join(f'<button id="{kind}{i}">{label}</button>' for i, label in enumerate(labels))
# The same ambiguous labels should ask only when there is a payment nearby.
HTML += '<section id="plain">' + ''.join(f'<button id="q{i}">{caption}</button>' for i, caption in enumerate(quiet)) + '</section></main>'
HTML += """<article><p>Local travel guide</p>
  <iframe srcdoc="<button>Play</button>"></iframe><iframe srcdoc="<button>Pay</button>"></iframe>
  <iframe src="@frame@/video"></iframe><iframe src="@frame@/map"></iframe><iframe src="@frame@/pay"></iframe></article>"""
REACT = """
import {createElement as h, version} from 'react'
import {createRoot} from 'react-dom/client'
import {flushSync} from 'react-dom'
const root = createRoot(document.getElementById('react'))
const form = (id, text) => h('form', null, h('input', {type:'hidden', name:'action'}), h('button', {id}, text))
flushSync(() => root.render(h('div', null, form('react-pay', '立即支付'), form('react-next', 'Next'))))
document.title = 'React ' + version
"""

FRAME = """window.widget = document.createElement('iframe'); widget.id = 'widget'
            widget.srcdoc = '<style>button{position:fixed;inset:0;width:100%;height:100%}</style><button>立即支付</button>'
            document.body.prepend(widget)"""
