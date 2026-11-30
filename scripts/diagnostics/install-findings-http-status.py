#!/usr/bin/python3 -I
"""Idempotent fixed installation; root-controlled staging required."""
import hashlib
import os
from pathlib import Path
import stat
import subprocess
import sys

STAGE = Path('/root/beaaa-47224-reviewed')
READER_HASH = '7d74c53666e9f9680cf52a8e3e5260c74a25e8506ee9445d5b228b7c10f18bf3'
READER = Path('/usr/local/libexec/backbond-findings-http-status.py')
WRAPPER = Path('/usr/local/sbin/backbond-diagnose-findings-http-status')
GRANT = Path('/etc/sudoers.d/backbond-findings-http-status')


def trusted(path, directory=False):
    for item in [*reversed(path.parents), path]:
        info = item.lstat()
        if info.st_uid != 0 or info.st_mode & 0o022 or stat.S_ISLNK(info.st_mode):
            raise ValueError('unsafe owner or mode')
        if item != path and not stat.S_ISDIR(info.st_mode):
            raise ValueError('unsafe ancestor')
    info = path.lstat()
    if directory:
        if not stat.S_ISDIR(info.st_mode): raise ValueError('not directory')
    elif not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError('not regular single-link file')


def main():
    if os.geteuid() != 0 or sys.argv[1:] not in (['install'], ['rollback']):
        raise ValueError('root install or rollback required')
    trusted(STAGE, True)
    source = STAGE / 'findings-http-status.py'
    trusted(source)
    data = source.read_bytes()
    if hashlib.sha256(data).hexdigest() != READER_HASH: raise ValueError('identity mismatch')
    wrapper = b'#!/bin/sh\n[ "$#" -eq 0 ] || exit 2\nexec /usr/bin/python3 -I /usr/local/libexec/backbond-findings-http-status.py\n'
    grant = b'beai-agent ALL=(root) NOPASSWD: /usr/local/sbin/backbond-diagnose-findings-http-status ""\n'
    targets = [(READER, data, 0o644), (WRAPPER, wrapper, 0o755), (GRANT, grant, 0o440)]
    for path, expected, mode in targets:
        trusted(path.parent, True)
        if os.path.lexists(path):
            trusted(path)
            if path.read_bytes() != expected or stat.S_IMODE(path.stat().st_mode) != mode:
                raise ValueError('existing target differs')
    subprocess.run(['/usr/sbin/visudo', '-c'], check=True)
    if sys.argv[1] == 'rollback':
        for path, _, _ in reversed(targets):
            if path.exists(): path.unlink()
        return
    subprocess.run(['/usr/sbin/visudo', '-cf', '/dev/stdin'], input=grant, check=True)
    made = []
    try:
        for path, expected, mode in targets:
            if path.exists(): continue
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
            made.append(path)
            with os.fdopen(fd, 'wb') as stream:
                os.fchmod(stream.fileno(), mode)
                stream.write(expected)
                stream.flush()
                os.fsync(stream.fileno())
        subprocess.run(['/usr/sbin/visudo', '-c'], check=True)
    except BaseException:
        for path in reversed(made): path.unlink()
        raise

if __name__ == '__main__': main()
