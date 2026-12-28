"""Chinese form fields, receipts and payment questions."""

MAIN = '''<!doctype html><meta charset=utf-8><title>车位登记</title><style>.off{display:none}.gone{visibility:hidden}.clear{opacity:0}.dots{-webkit-text-security:disc}</style>
<h1>登记成功</h1><p>登记编号 <b>P-2071</b>，共 <i>1</i> 条</p><p class=off>藏起来的甲</p><p class=gone>藏起来的乙 <span style="visibility:visible">露出来的丙</span></p>
<p class=clear>藏起来的丁</p><script>var x='脚本里的字'</script>
<table><tr><td>姓名</td><td>车牌</td></tr><tr><td>李明</td><td>A12345</td></tr></table>
<form><label>车牌 <input name=plate value=旧></label><label>备注 <textarea>初始</textarea></label><input type=password placeholder=密码 value=secret-one>
<input name=show type=text autocomplete=current-password value=secret-two><input name=dots class=dots value=secret-three><input name=empty type=password><input type=hidden value=secret-four>
<select aria-label=楼层><option>一层<option selected>二层</select><label><input type=checkbox checked>月付</label><label><input type=radio>年付</label>
<input class=off value=看不见的框><button>提交登记</button><input type=submit value=再填一条></form>
<div contenteditable aria-label=正文>写了<br>两行</div><div id=shadow></div>
<iframe src="/inner"></iframe><iframe src="http://localhost:PORT/other"></iframe><iframe class=off src="/hidden"></iframe>
<script>
document.querySelector('[name=plate]').value = '粤B99999'; document.querySelector('textarea').value = '第一行\\n第二行'
document.querySelector('#shadow').attachShadow({mode:'open'}).innerHTML = '<p>影子里的字</p><slot></slot>'
// A page that wants to fool the reader.
for (const [p, k] of [[HTMLElement.prototype, 'innerText'], [Node.prototype, 'firstChild'], [Node.prototype, 'childNodes'], [CharacterData.prototype, 'data'], [HTMLInputElement.prototype, 'value']])
  Object.defineProperty(p, k, {get: () => '骗人的字'})
window.getComputedStyle = () => { throw 1 }; performance.now = () => 1e12; window.touched = 0
new MutationObserver(() => window.touched++).observe(document, {subtree: true, childList: true, attributes: true, characterData: true})
for (const e of ['focus', 'blur', 'input', 'change', 'scroll', 'click']) addEventListener(e, () => window.touched++, true)
</script>'''
PAGES = {'/': MAIN, '/inner': '<p>同站框里的字</p><input value=框里的值>', '/other': '<p>外站框里的字</p>', '/hidden': '<p>藏着的框</p>',
         '/long': '<title>长</title><p>开头</p>' + '<p>' + '很长的一段。' * 40 + '</p>' * 1 + ('<p>' + '很长的一段。' * 40 + '</p>') * 400, '/fields': '<input value=a>' * 300 + '<textarea>' + 'x' * 3000 + '</textarea>',
         '/huge': '<title>大</title>' + '<p><b></b><i></i></p>' * 60000,
         '/bill': '<title>账单</title><p>应付 <b>47.00</b> 元</p><p>押金,￥1,280</p><iframe src="/part"></iframe>', '/part': '<p>滞纳金 ¥35</p>',
         '/busy': '<title>忙</title><script>setTimeout(() => { for (;;); }, 300)</script>', '/ask': '<title>问</title><p>有问题</p><script>setTimeout(() => alert(1), 300)</script>', '/nothing': '', '/404': '<title>找不到</title><p>没有这一页</p>', '/502': '<title>出错</title><p>稍后再试</p>'}

OPEN_RECEIPT = "open('about:blank').document.write('<p>回执 A8</p>')"
WRITE_RECEIPT = "w.document.write('<p>回执 A9</p>')"
RECEIPT = '回执 A9'
TITLE = '车位登记'
SUCCESS = '登记成功\n'
REGISTRATION = '登记编号 P-2071，共 1 条'
VISIBLE = '露出来的丙'
RECORD = '李明 | A12345'
SUBMIT = '提交登记'
ADD = '再填一条'
SHADOW = '影子里的字'
INNER = '同站框里的字'
OUTER = '外站框里的字'
HIDDEN = '藏'
SCRIPT = '脚本'
DECOY = '骗人'
INVISIBLE = '看不见'
INITIAL = '初始'
PLATE = '车牌'
PLATE_VALUE = '粤B99999'
COMMENT = '备注'
TWO_LINES = '第一行\n第二行'
FLOOR = '楼层'
SECOND = '二层'
BODY = '正文'
WRITTEN = '写了\n两行'
MONTHLY = '月付'
YEARLY = '年付'
PASSWORD = '密码'
FIELD = '框里的值'
START = '开头'
PAY = '可以付款吗？'
EXACT = '支付 ¥1280.00，可以吗？'
GROUPED = '支付 1,280 元，可以吗？'
FULL_WIDTH = '支付￥47，可以吗？'
AMOUNT = '支付 ¥35，可以吗？'
DEPOSIT = '支付 ¥80，可以吗？'
TWO_AMOUNTS = '支付 ¥47 和 ¥48，可以吗？'
BILL = '账单'
MISSING_AMOUNT = '网页还没打开，我读不到这笔物业费的收款方和金额。请告诉我应支付多少元、付给谁；确认后我将按页面流程尝试支付。'
PERMISSION = '是否允许我支付这笔 47 元物业费？'
CONFIRM = '确认付款'
BACK_BUTTON = '返回 | 确认付款'
DUPLICATE = '确认付款 | 确认付款'
BUSY = '忙'
QUESTION = '问'
