"""Chinese labels, status messages and replies for the guest."""
import re

OLD_WORK = '以前的工作'
DOWNLOADS = '下载'
DESKTOP = '桌面'
WORK_LINK = '工作'
CANCEL = '取消'
USER_FOLDERS = DOWNLOADS, DESKTOP, '文档', '图片', '音乐', '视频'

BROWSER_ACTIONS = dict(click='点', input='填写', select_dropdown='选择', paste='粘贴到', copy_text='读取', dropdown_options='看选项')
BROWSER_STATUS = dict(state='看网页', content='读网页', scroll='滚动网页', back='返回上一页', refresh='刷新网页')
TERMINAL_STATUS = dict(run='运行命令', run_async='运行命令', read_file='读文件', write_file='写文件')
TOOLS = dict(wait='等一下', zoom_screenshot='放大截图', inspect_image='看截图', local_file='整理草稿', task_command='计算', local_command='计算')
DESKTOP_ACTIONS = dict(click='点击', type_text='打字', key_press='按键', hotkey='快捷键', scroll='滚动', drag='拖动', move_pointer='移动鼠标',
             clipboard_write_and_paste='粘贴', set_text='填写', press='点按', invoke='点按')
OPEN_PAGE = '打开网页 '
USE_BROWSER = '操作浏览器'
CHECK_SCREEN = '看屏幕'
OPEN = '打开 '
OPEN_WINDOW = '打开窗口'
CHECK_FILE = '核对文件 '
READ_WINDOW = '看窗口里的内容'
ACTION = '操作'
USE_DESKTOP = '操作桌面'
CHECK_OUTPUT = '看命令结果'

FORGED_ANSWER = '有程序冒充用户回答了问题，所以停下来了。'
OPEN_RESULT = '打开成品：'
OPEN_FOLDER = '打开文件夹：'
FILES_REMAIN = '已经做好的文件还在。'

# Recognize notes saved before the daemon started writing them in English.
LEGACY_NOTES = '用户补充的要求：', '用户接管后说：', '用户不同意刚才那一步，并说：'
SHIFT_ENTER = '按 Shift+回车'
TYPE_LINES = '往网页的格子里打几行字'
LEGACY_CONTEXT = '用户给的文件（|用户后来说：|以前交过一次|这是退回重做|下面是软件补充的，不是用户的原话：|这件要接着“|这件是接着“|这件一直在做，前面已经做了|这件以前做过一次|这件排在“|前面“'
LEGACY_MULTIPLE = '用户一共说了'
LEGACY_PART = '上面是用户一句话里的一段'

RECOVERY = '连续出错 {} 次了，还没有进展。要继续试吗？也可以告诉我换个做法。'
NOTHING_ELSE = '，别的事也都没有做。'

COMMAND_LENGTH = '（整条命令共 {} 个字）'
CLIPBOARD_PLACEHOLDER = '看'
UNLABELED = '(没有文字的按钮)'
CTRL_ENTER = ' Ctrl+回车'
ENTER = '回车'
OVERWRITE = '覆盖 '
FILL_PASSWORD = '填写密码'
UNLABELED_TEXT = '没有文字的按钮'
SUBMIT_FORM = '提交表单'
PRESS = '按{}'
ELEMENT = '第 {} 号元素'
ELEMENT_NAMES = dict(input='输入框', textarea='输入框', button='按钮', a='链接', select='下拉框')
NAME_COUNT = '等 {} 个'
APPROVAL_END = '可以吗？'
ESCAPED_END = '可以吗?'
REPEAT = '这一步上次可能已经交过，再交一次吗？'
SUBMISSION = '要交出去：{}。可以吗？'


def dialog_question(found, kind, label, url):
    said = label.replace('可以吗？', '可以吗?')   # the host looks for this to find a command
    where = f'在网页（{url}）弹出的框里' if url else '在网页弹出的框里'
    if found['box'] == 'beforeunload':
        return f'要{where}点“离开”。这一步会离开或重新打开这一页，上面写了还没交的东西会丢掉，可以吗？'
    if not label:
        return f'要{where}点一下，但看不到框里写了什么，可能涉及付款、发送、登录或删除。可以吗？'
    reason = dict(pay='涉及付款', send='会把内容发出去', login='要登录或注册账号', delete='可能会删除内容', unknown='是在替你答应它')[kind]
    if found['box'] == 'alert':
        if kind == 'send' and re.search(r'提交|submit', label, re.I):
            reason = '可能会提交表单'
        return f'要{where}点“确定”，框里写着：“{said}”。关掉也算点了“确定”，{reason}，可以吗？'
    return f'要{where}点“确定”，框里写着：“{said}”。这一步{reason}，可以吗？'


def action_question(found, kind, label, url, title, amounts, named):
    if kind == 'fill':
        what = f"要把一段文字填到 {found['site']} 上：“{label}”" if label else f"要把一段从别处复制的内容填到 {found['site']} 上"
        return f'{what}。这个网站会收到这段内容，可以吗？'
    if kind == 'upload':
        return f"要把{f'“{label}”' if label else '一个文件'}传到 {found['site']} 上。这个网站会收到这个文件，可以吗？"
    if 'target' in found:
        target = found['target']
        if kind == 'delete' and found.get('older'):
            what = '要删除或覆盖' + (f'你给的文件{target}，还有' if target else '') + f"这台电脑上原来就有的文件{found['older']}"
        elif kind == 'delete':
            what = '要删除、移走或覆盖你给的文件' + (target or '，但看不出是哪几个')
        else:
            what = f'要把内容发到 {target}' if target else '要往外发送内容，但看不出发到哪里'
        return f'{what}。可以吗？命令是：{label}'
    if 'overwrite' in found:
        return f"要覆盖你给的文件“{found['overwrite']}”。可以吗？"
    if found.get('delete_key'):
        window = f'“{label}”' if label else ''
        return f'要在文件管理器{window}里按删除键，可能会删掉{'你给的' if found.get('given', True) else '原来就有的'}文件。可以吗？'
    if found.get('open_link'):
        if label.startswith('tel:'):
            return f'要打开“{label}”。这一步可能会拨打电话，可以吗？'
        return f'要打开“{label}”。这一步会把内容发出去，可以吗？'

    where = '在这台电脑上'
    if url and not title and '://' not in url:
        where = f'在“{url}”窗口里'
    elif url:
        where = f'在“{title}”（{url}）上' if title else f'在 {url} 上'
    if found.get('enter'):
        key = 'Ctrl+回车' if found['ctrl'] else '回车'
        return f'要{where}按{key}。这一步可能会把内容发出去，可以吗？'
    money = ''
    if amounts:
        money = ('页面上的金额是 ' if len(amounts) == 1 else '页面上的金额有 ') + '、'.join(amounts)
    if kind == 'unknown':
        extra = f'{money}。' if money else ''
        return f'要{where}操作，但看不清会点到什么，可能涉及付款、发送、登录或删除。{extra}可以吗？'
    click = '填写密码' if found.get('types') else f'点“{label}”' if named else '按回车提交' if found.get('enters') else '点一个没有文字的按钮'
    reason = dict(pay='涉及付款', send='会把内容发出去', login='要登录或注册账号', delete='可能会删除内容')[kind]
    return f"要{where}{click}{'，' + money if money else ''}。这一步{reason}，可以吗？"


def skipped(named, rest):
    if named:
        return f'你说不可以，所以{"、".join(named)}{"这一步" if len(named) == 1 else "这几步"}没有做' + ''.join(f'，也没有{a}' for a in rest) + '。'
    if rest:
        return f'你说不可以，所以没有{"，也没有".join(rest)}。'

CLICK = '点“{}”'


def refused_question(asked):
    return f'你说不可以，所以没有做这件事：“{(asked if len(asked) <= 60 else asked[:60] + "……").strip("。")}”。'


def incomplete(names):
    return ('、'.join(f'“{n}”' for n in names[:3]) + '等几步' * (len(names) > 3) + '也没有做。') * bool(names)


def stopped(planned, code):
    return '别的事还没有开始做，先停在这里。' if not planned else '别的也没有全部做完，' + ('先停在这里。' if code == 'no' else '试了几种做法都没有进展，先停在这里。')

REPEATED_REFUSAL = '一直想做这里不允许的操作，被拒绝了好几次，所以停下来了。'
OUT_OF_CREDITS = '模型额度用完了，任务停在这里。'
NO_RESPONSE = '模型那边一直没有回应，任务停在这里。可以过一会儿再做一次。'
STEP_LIMIT = '这件事用的步数到了上限，还没有做完，先停在这里。'
NO_PROGRESS = '试了几种做法都没有进展，所以停下来了。'
UNVERIFIED = '该做的步骤都走过了，但是没能确认结果对不对。请看一下现在的样子。'
SERVICE_ERROR = '电脑里负责操作的程序没有回应，任务停在这里。可以再做一次。'
INTERNAL_ERROR = '软件自己出了错，任务停在这里。可以再做一次。'
FAILED = '中途出了问题，没有做完。可以再做一次。'
UNCERTAIN = '，网页弹过框，可能已经交了'
INTERRUPTED = '，没能确认结果，可能已经交了'

CRASH_MESSAGES = {True: ('这个网页要用的内存太多，这台电脑不够用，所以把它关掉了。', '可以少开几个窗口再试，或者给这台电脑多分些内存。'),
         False: ('这个网页打开以后连着两次出错退出，所以把它关掉了。', '可以过一会儿再试，或者换一个网页。')}
CRASH_HEADER = '''<!doctype html><html lang="zh-CN"><title>这个网页已经关掉了</title><style>
body{margin:12vh auto;max-width:640px;padding:0 24px;background:#fff;color:#222;font:17px/1.8 sans-serif}
h1{font-size:24px;font-weight:600}a{color:#0b57d0;overflow-wrap:anywhere}</style><h1>这个网页已经关掉了</h1>'''
ORIGINAL_URL = '原来的网址：'
EMBEDDED_PAGE = '\n\n[嵌在里面的网页 '
ORIGINAL_COPY = '（原来的{}）'
