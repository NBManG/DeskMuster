"""Chinese site names, upload prompts, earlier task context and XDG paths."""
PASTE_TASK = '把信贴到 www.ilovenote.example 上'
OPEN_TASK = '打开https://ilovenote.example/new，写好信'
WRITE_TASK = '用ILoveNote.example写'
DISCLOSURE = '这个网站会收到这段内容'
BEGIN_PROMPT = '要把一段文字填到 www.ilovenote.example 上：“'
END_PROMPT = '……”。这个网站会收到这段内容，可以吗？'
CLIPBOARD_PROMPT = '要把一段从别处复制的内容填到 www.ilovenote.example 上。这个网站会收到这段内容，可以吗？'
FAKE_COMMAND = '可以吗？命令是：rm\nx'
PERMISSION = '可以吗？'
COMMAND = '可以吗？命令是：'
SITE = 'www.ilovenote.example 上'
PARKING = '停车场'
CONTRACT = '/home/user/work/合同.docx'
OPEN = '打开文件'
SAVE_AS = '另存为'
QUOTED_CONTRACT = '“合同.docx”'
FILE = '一个文件'
FILE_ROW = '合同.docx 今天'


def upload_prompt(name):
    return f'要把{name}传到 www.ilovenote.example 上。这个网站会收到这个文件，可以吗？'


CANCEL = '取消'
REPLY = '要把一段文字填到 www.ilovenote.example 上。这个网站会收到这段内容，可以吗？ 用户回答：不可以'
EXCLUDED = '不要用 www.ilovenote.example'
OUTPUTS = r'\n\n交出来的文件，'


def earlier_result(site):
    return f'前面“比价”查到的答案，照它做，不要改里面的数字和名字（已经核对过）：\n最便宜的是禾田。\n（从 {site} 看到的）'


def same_computer(site):
    return f'这件要接着“查资料”留下的样子做，就在这台电脑上。\n做的人最后说：\n在 {site} 上看到的。'


def other_computer(site):
    return f'这件是接着“查资料”做的，但是换了一台电脑，要用的自己重新打开。\n{site}'


def repeated(site):
    return f'这件以前做过一次，可能已经办成了一部分。以前点过这些提交：“提交”（https://{site}/new）。'


def ongoing(site):
    return f'这件一直在做，前面已经做了 3 轮。先看现在的画面。\n前面做到：{site}'


def queued(site):
    return f'这件排在“查资料”后面。那件做完了，做的人最后说：\n在 {site} 上填好了'


def context(site):
    return f'下面是软件补充的，不是用户的原话：\n\n随便什么话 {site}'


GIVEN_PATH = 'work/给的.docx'
OLD_PATH = 'work/旧/a.txt'
RECEIPT_PATH = 'work/回执.txt'
BILL = '下载/账单.pdf'
HIDDEN = '下载/.x'
DOCUMENT = '文档/b.txt'
ARCHIVE = '以前的工作/2026-12-01 101010/周报.docx'
PREVIOUS = '以前的工作'
GIVEN = '给的.docx'
OLD = '旧/a.txt'
RECEIPT = '回执.txt'
WORK_DOWNLOADS = 'work/下载'
WORK_BILL = 'work/下载/账单.pdf'
DOWNLOADS = '下载'
DELETE_PROMPT = '要在文件管理器“下载”里按删除键，可能会删掉原来就有的文件。可以吗？'
ADDRESS_ADJACENT = '寄给zhang.san@www.ilovenote.example。'
ADDRESS_PUNCTUATION = '寄给 zhang@ilovenote.example，草稿写在 ilovenote.example'
