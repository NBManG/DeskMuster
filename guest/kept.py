"""Copies of the files the user gave, so that a command nobody can read in advance may run: if such a file is gone afterwards,
it is put back. The copies have no name on the disk, only this program holds them open; no command can delete them.
Not covered: a file that is changed on purpose or overwritten in a way the text of the command does not show."""
import os
import resource
import shutil
import tempfile
import time
from pathlib import Path

import text_zh as zh
import dm_machine

HOME = dm_machine.WORK.parent
MOST = 300 << 20   # together. Above this nothing is copied and unclear commands are asked about, as before


class Kept:
    def __init__(self, folder, names):
        self.folder, self.names = folder, sorted(names)
        self.copies = {}     # name -> (open copy, what the file was like then)
        self.active = False  # whether the copies are complete; nothing is copied yet

    def _like(self, name):
        try:
            found = os.stat(self.folder / name)
            return found.st_ino, found.st_mtime_ns, found.st_size
        except (FileNotFoundError, NotADirectoryError):
            return None

    def take(self):
        """Before a command: keeps what is new or changed since the last copy."""
        now = {n: self._like(n) for n in self.names}
        try:
            if sum(like[2] for like in now.values() if like) > MOST:
                raise OSError('too large')
            for name, like in now.items():
                if like and (name not in self.copies or self.copies[name][1] != like):
                    copy = tempfile.TemporaryFile()
                    with open(self.folder / name, 'rb') as file:
                        shutil.copyfileobj(file, copy)
                    copy.flush()
                    self.copies[name] = copy, like
            self.active = True
        except OSError:      # too large, no space, not readable
            self.active = False

    def ready(self):
        """Whether everything could be put back now. Asked before a command is judged, so it must be true of this moment."""
        self.take()
        return self.active

    def accept(self):
        """What is gone now is gone rightly: the person had the computer."""
        self.copies = {n: c for n, c in self.copies.items() if self._like(n)}

    def put_back(self, allowed=()):
        """Names of the files that were gone and are there again. The ones a person allowed to delete stay away."""
        gone = [n for n in self.copies if not self._like(n)]
        if gone:
            time.sleep(.3)   # a program that is saving replaces its file and may be between the two steps
        back = []
        for name in gone:
            if self._like(name):
                continue
            if name in allowed:
                del self.copies[name]
                continue
            target, (copy, like) = self.folder / name, self.copies[name]
            target.parent.mkdir(parents=True, exist_ok=True)
            copy.seek(0)
            try:
                with open(target, 'xb') as file:   # never over something that has just appeared
                    shutil.copyfileobj(copy, file)
            except FileExistsError:
                continue
            os.utime(target, ns=(like[1], like[1]))
            self.copies[name] = copy, self._like(name)
            back.append(name)
        return back


class There:
    """Files that lay on this computer before the task. They may be moved and renamed, not deleted. Each is held open: its
    contents last as long as this program holds them, and the number of its names tells a file that was moved from one that is gone."""
    def __init__(self, files=()):
        self.files, self.held = {n: Path(p) for n, p in dict(files).items()}, {}
        soft, hard = resource.getrlimit(resource.RLIMIT_NOFILE)
        if self.files and 0 <= soft < 16384:
            soft = 16384 if hard == resource.RLIM_INFINITY else min(16384, hard)
            resource.setrlimit(resource.RLIMIT_NOFILE, (soft, hard))
        self.most = soft // 2 if soft > 0 else 8192   # the rest is for this program itself
        self.take()

    def take(self):
        """Before a command. A program that saves puts a new file in place of the old one: hold that one then."""
        for name, path in self.files.items():
            try:
                now = os.stat(path)
                if name in self.held and os.path.samestat(now, os.fstat(self.held[name].fileno())):
                    continue
                if name in self.held or len(self.held) < self.most:
                    self.held[name] = open(path, 'rb')
            except OSError:   # not there, or not ours to read
                continue

    def moved(self, name):
        return name in self.held and not self.files[name].exists()

    def accept(self):
        """The person had the computer: what is gone now is gone rightly."""
        self.held = {n: f for n, f in self.held.items() if os.fstat(f.fileno()).st_nlink and self.files[n].exists()}

    def _lost(self):
        """name -> where its contents belong. Another old file in its place means that one was moved over it."""
        lost, all_held = {}, {}
        for name, file in self.held.items():
            info = os.fstat(file.fileno())
            all_held[info.st_dev, info.st_ino] = name
            if not info.st_nlink:
                lost[name] = self.files[name]
        for name, path in list(lost.items()):
            if path.exists():
                info = path.stat()
                if (info.st_dev, info.st_ino) not in all_held:
                    del lost[name]   # saved anew
                    continue
                n = 1
                while path.exists():
                    path = self.files[name].with_name(f"{self.files[name].stem}{zh.ORIGINAL_COPY.format(n if n > 1 else '')}{self.files[name].suffix}")
                    n += 1
                lost[name] = path
        return lost

    def put_back(self, allowed=()):
        if self._lost():
            time.sleep(.3)   # see Kept
        back = []
        for name, path in self._lost().items():
            file = self.held.pop(name)
            if name in allowed:
                continue
            path.parent.mkdir(parents=True, exist_ok=True)
            like = os.fstat(file.fileno())
            file.seek(0)
            try:
                with open(path, 'xb') as new:
                    shutil.copyfileobj(file, new)
            except FileExistsError:
                continue
            os.utime(path, ns=(like.st_mtime_ns, like.st_mtime_ns))
            if path != self.files[name]:
                name = str(path)
                self.files[name] = path
            self.held[name] = open(path, 'rb')
            back.append(name)
        return back
