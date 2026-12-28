downloads=下载
documents=文档
pictures=图片
desktop=桌面
work_label=工作文件夹
desktop_setting='XDG_DESKTOP_DIR="$HOME/桌面"'
expected_dirs='~/桌面 ~/文档 ~/下载 ~/图片 ~'
expected_marks='work=工作文件夹 下载=下载 文档=文档 图片=图片'
edit_music='s#^XDG_MUSIC.*#XDG_MUSIC_DIR="$HOME/歌"#'
updated_dirs='1 ~/桌面 ~/文档 ~/下载 ~/图片 ~/歌 1'
