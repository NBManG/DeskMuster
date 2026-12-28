"""Shell commands that affect files under Chinese desktop folders."""

HOME = '/home/user/'
OLDER = {n: HOME + ('work/' if n.startswith('invoices') else '') + n for n in ('invoices/jan.pdf', '下载/invoice.pdf', '下载/旧/a b.txt', '文档/deed.pdf', '图片/a.jpg', '桌面/photo.jpg', '以前的工作/2026-12-01 101010/report.docx')}
ASK = {'rm -rf /home/user/work/invoices': 'invoices/jan.pdf', 'rm -rf ~/下载/*': '下载/旧/a b.txt', 'rm /home/user/文档/deed.pdf': '文档/deed.pdf', 'rm -rf /home/user/下载': '下载/invoice.pdf', 'rm -rf "$HOME/下载"': '下载/invoice.pdf',
       'mv a.txt /home/user/文档/deed.pdf': '文档/deed.pdf', 'mv ~/下载/deed.pdf ~/文档/': '文档/deed.pdf', 'cp new.jpg ~/图片/a.jpg': '图片/a.jpg', 'cd ~/图片 && mv b.jpg a.jpg': '图片/a.jpg',
       'find ~/图片 -name "*.jpg" -delete': '图片/a.jpg', 'find ~/图片 -type f -exec rm {} \\;': '图片/a.jpg', 'find ~/下载 -name "*.pdf" | xargs rm -f': '下载/invoice.pdf', 'rm -rf ~': '桌面/photo.jpg', 'gio trash ~/桌面/photo.jpg': '桌面/photo.jpg',
       'cd ~/下载 && rm *.pdf': '下载/invoice.pdf', 'cd ~; cd 下载/旧; rm "a b.txt"': '下载/旧/a b.txt', 'rm ~/下载/旧/a\\ b.txt': '下载/旧/a b.txt', 'rm -rf ../文档': '文档/deed.pdf', 'rm *': None, 'rm -rf *': 'invoices/jan.pdf', 'truncate -s 0 ~/图片/a.jpg': '图片/a.jpg',
       "python3 -c \"import shutil; shutil.rmtree('/home/user/图片')\"": '图片/a.jpg', "python3 -c \"import os; os.remove('/home/user/桌面/photo.jpg')\"": '桌面/photo.jpg', 'rm -rf ~/以前的工作': '以前的工作/2026-12-01 101010/report.docx', 'rm -rf /home/user/*': '图片/a.jpg'}
RUN = ['rm /home/user/work/make.py', 'rm -rf /tmp/x', 'rm -rf ~/.cache/pip', 'mkdir -p ~/文档/invoices && mv ~/下载/invoice.pdf ~/文档/invoices/', 'rm make.py', 'cd /tmp/x && rm -rf *', 'mv ~/下载/invoice.pdf ~/下载/十二月invoice.pdf', 'mv -n x/deed.pdf ~/文档/',
       'ls ~/下载; rm draft.txt', 'cp ~/文档/deed.pdf /tmp/', 'T=$(mktemp -d); cp ~/图片/a.jpg "$T"; rm -rf "$T"', 'find ~/下载 -type d -empty -delete', 'find ~/下载 -name "*.pdf"; rm x.py', 'rmdir ~/下载/旧', 'cd ~/下载 && for f in *.pdf; do mv "$f" ~/文档/; done', 'rm -f *.tmp']

EXISTING = '原来就有的文件'
REMOVE_BOTH = 'rm contract.docx ~/图片/a.jpg'
CONFIRM_BOTH = '要删除或覆盖你给的文件“contract.docx”，还有这台电脑上原来就有的文件“图片/a.jpg”。可以吗？'


def long_name(i):
    return f'下载/file-with-a-long-name-{i}.pdf'


def long_path(i):
    return f'/home/user/下载/file-with-a-long-name-{i}.pdf'


CLEAR_DOWNLOADS = 'rm -rf ~/下载'
MANY = '”等 99 个。可以吗？'
DOWNLOAD_A = '下载/a.pdf'
DOWNLOAD_B = '下载/b.pdf'
DOCUMENT_A = '文档/a.pdf'
OLD_DOCUMENT = '文档/旧/c.txt'
REMOVE_LOOP = 'for f in 下载/*; do rm "$f"; done'
REMOVE_GLOB = 'python3 -c "import os,glob; [os.remove(f) for f in glob.glob(\'文档/*/*\')]"; rmdir 文档/旧'
ARCHIVE = 'mkdir archive; mv 下载/*.pdf archive'
RENAME = 'mv 下载 新名字'
MOVE_DELETE = 'mv 下载/b.pdf 文档/; rm 文档/b*'
MOVE_LOOP = 'for f in 下载/*; do mv "$f" 文档/; done'
ORIGINAL = '文档/a（原来的）.pdf'


def remove_doc(top):
    return f'rm {top}/文档/a.pdf'


def remove_download(top):
    return f'rm {top}/下载/a.pdf'
