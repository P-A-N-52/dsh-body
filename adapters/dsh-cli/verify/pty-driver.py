#!/usr/bin/env python3
"""dsh body 端到端验收的容器内驱动器（仅测试工具，非产品依赖，零第三方依赖）。

在隔离容器内以真实 PTY 字节流驱动真实 `dsh body`：pty.fork/openpty 起进程、
按输出帧同步（expect 正则轮询，禁止僵硬 sleep）、发送按键字节、测量最后按键
到真实退出的耗时、检查终端 termios 恢复。非交互命令用 subprocess 管道执行。

用法：python3 pty-driver.py --workdir /tmp/e2e --results <结果.json>
环境：HOME/DSH_HOME 由编排 shell 预先设为全新临时目录；PATH 上有真实 dsh。
产出：results JSON——每项检查 {id, title, status(pass/fail/blocked), detail, evidence}，
证据只含退出码、合成数据对照、状态与必要时长，不含真实凭据/存档/Web 日志。
"""

import argparse
import errno
import fcntl
import hashlib
import json
import os
import re
import select
import shutil
import signal
import stat
import struct
import subprocess
import sys
import termios
import threading
import time

CSI_OSC = re.compile(r'\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)')
CSI = re.compile(r'\x1b\[[0-9;?]*[ -/]*[@-~]')
FRAME_MARK = '\x1b[H\x1b[2J'


def clean_text(data):
    """剥离终端控制序列后的可读文本（帧内容本身已过滤，这里处理帧管理序列）。"""
    text = data.decode('utf-8', 'replace') if isinstance(data, bytes) else data
    text = CSI_OSC.sub('', text)
    text = CSI.sub('\n', text)
    return text


class PtySession:
    """真实 PTY 会话：openpty 起子进程，保留 slave 检查 fd 供退出后读 termios。"""

    def __init__(self, argv, env, cols=100, rows=30, split_stdin=False):
        master, slave = os.openpty()
        fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
        self.stdin_master = None
        if split_stdin:
            # stdin 与 stdout 分属两个 PTY：可单独关闭 stdin 制造纯净 EOF（输出侧仍存活），
            # 与整终端断开（输出一并死亡）区分开。
            in_master, in_slave = os.openpty()
            fcntl.ioctl(in_master, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
            self.inspect_fd = os.dup(in_slave)
            self.stdin_master = in_master
            stdin_fd = in_slave
        else:
            self.inspect_fd = os.dup(slave)
            stdin_fd = slave
        self.proc = subprocess.Popen(
            argv, stdin=stdin_fd, stdout=slave, stderr=slave, env=env, close_fds=True)
        os.close(slave)
        if split_stdin:
            os.close(stdin_fd)
        self.fd = master
        self.buf = b''
        os.set_blocking(self.fd, False)

    def read_more(self, timeout=0.15):
        r, _, _ = select.select([self.fd], [], [], timeout)
        if self.fd in r:
            try:
                chunk = os.read(self.fd, 65536)
                if chunk:
                    self.buf += chunk
            except OSError as exc:
                if exc.errno != errno.EIO:
                    raise

    def text(self):
        return clean_text(self.buf)

    def frames(self):
        """按终端帧管理序列分割原始字节流，返回清理后的帧文本列表（末项为最新帧）。"""
        parts = self.buf.split(FRAME_MARK.encode('utf-8'))
        return [clean_text(part) for part in parts]

    def last_frame(self):
        return self.frames()[-1]

    def expect(self, pattern, timeout=10, since=0):
        """按输出帧同步：在全部已捕获输出中匹配正则（含历史帧，帧内容幂等重绘）。
        since: 只匹配该字节偏移之后的输出，用于「动作后等待新证据」。"""
        rx = re.compile(pattern)
        if since < 0:
            since = 0
        start = time.monotonic()
        while time.monotonic() - start < timeout:
            text = clean_text(self.buf[since:])
            if rx.search(text):
                return text
            self.read_more()
        tail = clean_text(self.buf[since:])[-600:]
        raise TimeoutError(f'expect {pattern!r} 超时（{timeout}s）；尾部输出：{tail!r}')

    def mark(self):
        return len(self.buf)

    def send(self, data):
        target = self.stdin_master if self.stdin_master is not None else self.fd
        os.write(target, data if isinstance(data, bytes) else data.encode('utf-8'))

    def close_stdin(self):
        """纯净 stdin EOF：只关闭输入侧 master，输出侧保持存活可读。"""
        if self.stdin_master is not None:
            try:
                os.close(self.stdin_master)
            except OSError:
                pass
            self.stdin_master = None

    def send_keys(self, keys):
        """keys: 字符串逐字符或特殊键标记列表；UP/DOWN/ENTER/ESC/CTRL_C/CTRL_S/CTRL_D。"""
        table = {
            'UP': b'\x1b[A', 'DOWN': b'\x1b[B', 'LEFT': b'\x1b[D', 'RIGHT': b'\x1b[C',
            'ENTER': b'\r', 'ESC': b'\x1b', 'CTRL_C': b'\x03', 'CTRL_S': b'\x13',
            'CTRL_D': b'\x04', 'TAB': b'\x09', 'BACKSPACE': b'\x7f',
        }
        for key in keys:
            self.send(table[key] if key in table else key)
            self.read_more(0.05)

    def wait_exit(self, timeout=15):
        start = time.monotonic()
        try:
            rc = self.proc.wait(timeout)
            # 尾帧尽量收尽
            end = time.monotonic() + 0.5
            while time.monotonic() < end:
                self.read_more(0.1)
            return rc, time.monotonic() - start
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()
            return None, time.monotonic() - start

    def termios_attrs(self):
        try:
            return termios.tcgetattr(self.inspect_fd)
        except OSError as exc:
            return {'error': str(exc)}

    def close(self):
        for fd in (self.fd, self.inspect_fd, self.stdin_master):
            if fd is None:
                continue
            try:
                os.close(fd)
            except OSError:
                pass
        if self.proc.poll() is None:
            self.proc.kill()
            self.proc.wait()


def lflag_echo_icrnl(attrs):
    if isinstance(attrs, dict):
        return {'error': attrs.get('error', 'unknown')}
    lflag = attrs[3]
    iflag = attrs[0]
    return {
        'echo': bool(lflag & termios.ECHO),
        'icanon': bool(lflag & termios.ICANON),
        'icrnl': bool(iflag & termios.ICRNL),
    }


class Runner:
    def __init__(self, workdir, env):
        self.workdir = workdir
        self.env = env
        self.results = []
        self.critical_failed = False

    def run_cli(self, args, timeout=20):
        """非交互执行真实 dsh body，返回 (rc, stdout_bytes, stderr_bytes, duration)。"""
        start = time.monotonic()
        proc = subprocess.run(
            args, env=self.env, stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
        return proc.returncode, proc.stdout, proc.stderr, time.monotonic() - start

    def check(self, cid, title, fn, critical=False):
        if self.critical_failed:
            self.results.append({
                'id': cid, 'title': title, 'status': 'blocked',
                'detail': '关键宿主能力证伪，后续检查按规程不再执行', 'evidence': {},
            })
            return None
        start = time.monotonic()
        try:
            evidence = fn() or {}
            status = 'pass'
            detail = evidence.pop('detail', '')
        except Exception as exc:  # noqa: BLE001 测试驱动汇总失败而非中断
            evidence = {'error': f'{type(exc).__name__}: {exc}'}
            status = 'fail'
            detail = str(exc)
        evidence['durationSec'] = round(time.monotonic() - start, 2)
        self.results.append({
            'id': cid, 'title': title, 'status': status,
            'detail': detail, 'evidence': evidence,
        })
        print(f'[{status}] {cid} {title}: {detail}', flush=True)
        if status == 'fail' and critical:
            self.critical_failed = True
        return status == 'pass'


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def tree_checksums(root):
    """目录树相对路径 → (sha256, size, mtime_ns)，用于存档零改动对照。"""
    out = {}
    for base, dirs, files in os.walk(root):
        dirs.sort()
        for name in sorted(files):
            path = os.path.join(base, name)
            rel = os.path.relpath(path, root)
            st = os.lstat(path)
            if stat.S_ISLNK(st.st_mode):
                out[rel] = {'symlink': os.readlink(path)}
                continue
            if not os.access(path, os.R_OK):
                # 权限夹具（chmod 000）属主可读性被拒：只读边界核对元数据，内容本就该读不出
                out[rel] = {'unreadable': True, 'size': st.st_size, 'mtimeNs': st.st_mtime_ns,
                            'mode': oct(st.st_mode & 0o777)}
                continue
            with open(path, 'rb') as fh:
                data = fh.read()
            out[rel] = {'sha256': sha256_bytes(data), 'size': len(data), 'mtimeNs': st.st_mtime_ns}
    return out


def write_json_file(path, obj, mode=0o600):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as fh:
        fh.write(json.dumps(obj, ensure_ascii=False, indent=1) + '\n')
    os.chmod(path, mode)


def atomic_replace(path, obj, mtime_ns=None):
    """与写侧同型的临时文件 + rename 原子替换（Python 标准库）。"""
    tmp = path + '.replacing'
    with open(tmp, 'w', encoding='utf-8') as fh:
        fh.write(json.dumps(obj, ensure_ascii=False) + '\n')
    os.replace(tmp, path)
    if mtime_ns is not None:
        os.utime(path, ns=(mtime_ns, mtime_ns))


def make_checkpoint(sim_seconds, parts, *, active=True, schema=2, wall=1700000000000,
                    notifications=None, with_action=False):
    checkpoint = {
        'schemaVersion': schema,
        'active': active,
        'wallTimeMs': wall,
        'snapshot': {'simulatedSeconds': sim_seconds, 'parts': parts},
        'pendingActionIds': [],
        'actions': {},
        'activeBatch': None,
        'lastEffectiveAt': 0,
        'notifications': notifications or [],
        'startup': None,
    }
    if with_action:
        checkpoint['actions']['act-water-1'] = {
            'id': 'act-water-1',
            'type': 'drink',
            'action': {'type': 'drink', 'sessionId': 'sess-synth', 'waterMl': 240},
            'payloadDigest': None,
            'status': 'queued',
            'effectiveAt': 60,
            'receivedAtWallTimeMs': wall,
            'queuedAtSimulatedSeconds': 0,
            'batchId': None,
            'attempts': 0,
            'lastError': None,
            'appliedAtSimulatedSeconds': None,
            'appliedAtWallTimeMs': None,
            'failedReason': None,
        }
        checkpoint['pendingActionIds'] = ['act-water-1']
        checkpoint['lastEffectiveAt'] = 60
    return checkpoint


def dragon_wings(fatigue=42.35):
    return {
        'fatigueMm': fatigue,
        'folded': False,
        'sensations': {'stiffness': '轻微', 'warmth': 0.2, 'notes': ['左翼根紧', '无疼痛']},
    }


def seed_area(workdir):
    """合成多实例多身体存档树；返回布局 dict。全部为合成数据，无真实存档。"""
    area = os.path.join(workdir, 'area')
    os.makedirs(area, exist_ok=True)
    fixed_ns = 1_700_000_000_000_000_000

    def put_checkpoint(path, obj):
        atomic_replace(path, obj, mtime_ns=fixed_ns)

    layout = {'fixedMtimeNs': fixed_ns}

    # inst-a：两身体（main default 继承根 + beta 隐式 bodies/beta/）
    root_a = os.path.join(area, 'inst-a')
    os.makedirs(os.path.join(root_a, 'bodies', 'beta'), exist_ok=True)
    write_json_file(os.path.join(root_a, 'bodies.json'), {
        'default': 'main',
        'bodies': {'main': {}, 'beta': {}},
    })
    put_checkpoint(os.path.join(root_a, 'body-state.json'), make_checkpoint(
        370800, {'dragonWings': dragon_wings(), 'heart': {'rateBpm': 62, 'zero': 0, 'nil': None}},
        with_action=True,
        notifications=[{'id': 'ntf-1', 'mode': 'context', 'sessionId': 'sess-synth', 'text': '合成通知一'}],
    ))
    put_checkpoint(os.path.join(root_a, 'bodies', 'beta', 'body-state.json'), make_checkpoint(
        0, {'dragonWings': dragon_wings(7.5)}, active=False))

    # inst-single：单身体无 bodies.json
    root_s = os.path.join(area, 'inst-single')
    os.makedirs(root_s, exist_ok=True)
    put_checkpoint(os.path.join(root_s, 'body-state.json'), make_checkpoint(
        120, {'dragonWings': dragon_wings(11.0)}))

    # inst-race：原子替换竞态专用（会被替换线程反复改写，事后逐字节+mtime 恢复）
    root_r = os.path.join(area, 'inst-race')
    os.makedirs(root_r, exist_ok=True)
    race_path = os.path.join(root_r, 'body-state.json')
    put_checkpoint(race_path, make_checkpoint(11111, {'dragonWings': dragon_wings(1.0)}))
    layout['racePath'] = race_path

    # inst-badcfg：非法 bodies.json（存在但结构非法——报错不回退）
    root_b = os.path.join(area, 'inst-badcfg')
    os.makedirs(root_b, exist_ok=True)
    write_json_file(os.path.join(root_b, 'bodies.json'), {'bodies': 'not-an-object'})
    put_checkpoint(os.path.join(root_b, 'body-state.json'), make_checkpoint(5, {'dragonWings': dragon_wings()}))

    def rel_instance(name, bodies_spec):
        root = os.path.join(area, name)
        os.makedirs(root, exist_ok=True)
        write_json_file(os.path.join(root, 'bodies.json'), {'default': list(bodies_spec)[0], 'bodies': bodies_spec})
        put_checkpoint(os.path.join(root, 'body-state.json'), make_checkpoint(3, {'dragonWings': dragon_wings()}))
        return root

    # inst-missing-hostcwd / inst-rel-unmapped / inst-rel-ok：相对 statePath 家族
    rel_instance('inst-missing-hostcwd', {'gamma': {'statePath': 'gamma-state.json'}})
    rel_instance('inst-rel-unmapped', {'gamma': {'statePath': 'gamma-state.json'}})
    root_relok = rel_instance('inst-rel-ok', {'gamma': {'statePath': 'gamma-state.json'}})
    # 映射本机目录：宿主前缀 /host/relroot → 本机 inst-rel-ok-local
    local_rel = os.path.join(area, 'inst-rel-ok-local')
    os.makedirs(local_rel, exist_ok=True)
    put_checkpoint(os.path.join(local_rel, 'gamma-state.json'), make_checkpoint(88, {'dragonWings': dragon_wings(3.3)}))
    layout['relOkRoot'] = root_relok

    # inst-escape：相对路径 ../ 逃逸 hostCwd
    rel_instance('inst-escape', {'esc': {'statePath': '../escape.json'}})

    # inst-absmap：宿主绝对路径经映射命中
    rel_instance('inst-absmap', {'delta': {'statePath': '/host/mapx/delta-state.json'}})
    local_map = os.path.join(area, 'inst-absmap-local')
    os.makedirs(local_map, exist_ok=True)
    put_checkpoint(os.path.join(local_map, 'delta-state.json'), make_checkpoint(99, {'dragonWings': dragon_wings(4.4)}))

    # inst-absunmapped：宿主绝对路径未被任何映射覆盖
    rel_instance('inst-absunmapped', {'delta': {'statePath': '/host/other/delta-state.json'}})

    # inst-symlink：本机符号链接越出授权根
    rel_instance('inst-symlink', {'eps': {'statePath': 'eps-state.json'}})
    outside = os.path.join(workdir, 'outside')
    os.makedirs(outside, exist_ok=True)
    put_checkpoint(os.path.join(outside, 'secret.json'), make_checkpoint(1, {'dragonWings': dragon_wings()}))
    local_sym = os.path.join(area, 'inst-symlink-local')
    os.makedirs(local_sym, exist_ok=True)
    os.symlink(os.path.join(outside, 'secret.json'), os.path.join(local_sym, 'eps-state.json'))

    # inst-dup：两身体共用同一 statePath（canonical 重复拒绝）
    rel_instance('inst-dup', {
        'main': {},
        'extra': {'statePath': os.path.join(area, 'inst-dup', 'body-state.json')},
    })

    # inst-errors：缺失/权限/损坏/版本过新四态分列
    root_e = os.path.join(area, 'inst-errors')
    for sub in ('missing', 'permission', 'corrupt', 'toonew'):
        os.makedirs(os.path.join(root_e, 'bodies', sub), exist_ok=True)
    write_json_file(os.path.join(root_e, 'bodies.json'), {
        'bodies': {
            'missing': {}, 'permission': {}, 'corrupt': {}, 'toonew': {},
        },
    })
    # missing：不写文件
    perm_path = os.path.join(root_e, 'bodies', 'permission', 'body-state.json')
    put_checkpoint(perm_path, make_checkpoint(7, {'dragonWings': dragon_wings()}))
    os.chmod(perm_path, 0)  # uid 1000 属主自chmod，EACCES 真实生效
    corrupt_path = os.path.join(root_e, 'bodies', 'corrupt', 'body-state.json')
    with open(corrupt_path, 'w', encoding='utf-8') as fh:
        fh.write('{not json at all')
    os.utime(corrupt_path, ns=(fixed_ns, fixed_ns))
    toonew_path = os.path.join(root_e, 'bodies', 'toonew', 'body-state.json')
    atomic_replace(toonew_path, make_checkpoint(9, {'dragonWings': dragon_wings()}, schema=99), mtime_ns=fixed_ns)
    layout['permPath'] = perm_path

    return layout


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--workdir', required=True)
    parser.add_argument('--results', required=True)
    parser.add_argument('--source', default='/tmp/app')
    args = parser.parse_args()

    workdir = args.workdir
    env = dict(os.environ)
    home = env['HOME']
    config_dir = os.path.join(home, '.config', 'dsh-body-cli')
    pages_dir = os.path.join(config_dir, 'pages')
    evidence_dir = os.path.join(workdir, 'evidence')
    os.makedirs(evidence_dir, exist_ok=True)

    runner = Runner(workdir, env)
    R = runner.results

    print('== phase A：合成存档播种 ==', flush=True)
    layout = seed_area(workdir)
    area = os.path.join(workdir, 'area')
    checksums_before = tree_checksums(area)
    race_path = layout['racePath']
    with open(race_path, 'rb') as fh:
        race_original_bytes = fh.read()
    race_original_stat = os.stat(race_path)

    def sha_file(path):
        with open(path, 'rb') as fh:
            return sha256_bytes(fh.read())

    def file_text(path):
        with open(path, encoding='utf-8') as fh:
            return fh.read()

    def reset_wing_edit():
        """把 wing-edit.json 复位为 T02 保存产物（folded 在前、翼疲劳在后、标题翼部护理）。
        T08 把标题改成外部改动标题、T11 改成并发甲——后续检查都以「翼部护理」行导航，
        凡要进入 wing-edit 编辑器的检查开头一律先复位，断言对象保持确定。"""
        write_json_file(os.path.join(pages_dir, 'wing-edit.json'), {
            'title': '翼部护理',
            'items': [
                {'pointer': '/snapshot/parts/dragonWings/folded', 'order': 1},
                {'pointer': '/snapshot/parts/dragonWings/fatigueMm', 'label': '翼疲劳',
                 'group': '翼部', 'unit': 'mm', 'range': [0, 100], 'precision': 1,
                 'renderer': 'bar', 'order': 2},
            ],
        })

    def cli(*argv, timeout=20):
        return runner.run_cli(['dsh', 'body', *argv], timeout=timeout)

    def cli_rc(*argv, timeout=20):
        rc, out, err, dur = cli(*argv, timeout=timeout)
        return rc, out.decode('utf-8', 'replace'), err.decode('utf-8', 'replace'), dur

    # ---------- C01 关键宿主能力：离线 link 安装 ----------
    def c01():
        rc, out, err, dur = runner.run_cli(
            ['dsh', 'plugin', '--profile', 'body', 'add', os.path.join(args.source, 'adapters', 'dsh-cli')],
            timeout=120)
        text = (out + err).decode('utf-8', 'replace')
        profile = os.path.join(env['DSH_HOME'], 'profiles', 'body')
        assert rc == 0, f'link 安装退出码 {rc}: {text[-300:]}'
        assert 'dsh-body-cli' in text, f'安装输出缺包名: {text[-300:]}'
        assert os.path.isfile(os.path.join(profile, 'cordis.patch.yml')), 'profile 缺 cordis.patch.yml'
        return {'detail': '离线 link 安装成功', 'exitCode': rc, 'durationSec': round(dur, 2)}
    runner.check('C01', '离线 link 安装进 body profile', c01, critical=True)

    # ---------- C02 裸命令非 TTY ----------
    def c02():
        rc, out, err, dur = cli()
        err_t = err.decode('utf-8', 'replace')
        assert rc == 2, f'退出码 {rc} != 2'
        assert '裸命令仅在交互式终端' in err_t, f'stderr 缺用法提示: {err_t[:200]}'
        assert dur < 10, f'非 TTY 挂起 {dur:.1f}s'
        return {'detail': f'退出码 2 不挂起（{dur:.2f}s）', 'exitCode': rc}
    runner.check('C02', '裸命令非 TTY 退出码 2 不挂起', c02, critical=True)

    # ---------- C03 未知命令 / C04 空注册表 ----------
    def c03():
        rc, _out, err, _dur = cli('frobnicate')
        err_t = err.decode('utf-8', 'replace')
        assert rc == 2, f'退出码 {rc}'
        assert '未知命令' in err_t
        return {'detail': '未知命令 rc 2', 'exitCode': rc}
    runner.check('C03', '未知命令用法错误', c03)

    def c04():
        rc, out, _err, _dur = cli('list', 'instances')
        assert rc == 0, f'退出码 {rc}'
        assert '注册表为空' in out.decode('utf-8', 'replace')
        return {'detail': '空注册表如实提示', 'exitCode': rc}
    runner.check('C04', '空注册表清单提示', c04)

    # ---------- C05 add 拒绝相对 --state ----------
    def c05():
        rc, _out, err, _dur = cli_rc('add', 'x1', '--state', 'relative/body-state.json')
        assert rc == 2, f'退出码 {rc}'
        assert '绝对路径' in err
        return {'detail': '相对 --state 拒绝 rc 2', 'exitCode': rc}
    runner.check('C05', 'add 拒绝相对 --state', c05)

    # ---------- T01 引导录入 + q 退出耗时与终端恢复 ----------
    tui_sessions = []

    def spawn_tui(split_stdin=False):
        session = PtySession(['dsh', 'body'], env, split_stdin=split_stdin)
        tui_sessions.append(session)
        return session

    def t01():
        ev = {}
        p = spawn_tui()
        first = p.expect(r'尚未登记任何实例', timeout=15)
        ev['onboardingSeen'] = '尚未登记任何实例' in first
        path = os.path.join(area, 'inst-a', 'body-state.json')
        mark = p.mark()
        p.send_keys(list(path) + ['ENTER'])
        text = p.expect(r'的身体（', timeout=15, since=mark)
        ev['bodiesScreenAfterOnboarding'] = 'main' in text and 'beta' in text
        assert ev['bodiesScreenAfterOnboarding'], f'身体屏缺 main/beta: {text[-300:]}'
        registry_text = file_text(os.path.join(config_dir, 'instances.json'))
        assert '"inst-a"' in registry_text, '引导未登记 inst-a'
        ev['registryHasInstA'] = True
        # 进入 main → 页面屏，再退回，q 逐层退出测时
        p.send_keys(['ENTER'])
        p.expect(r'页面（', timeout=8, since=0)
        p.send_keys(['q'])  # pages → bodies（两身体）
        time.sleep(0.4)
        p.read_more()
        mark = p.mark()
        start = time.monotonic()
        p.send_keys(['q'])  # bodies → 唯一实例直接退出口径外的逐层：goBackToInstances → exit 0
        rc, dur = p.wait_exit(timeout=15)
        ev['exitCode'] = rc
        ev['lastKeyToExitSec'] = round(dur, 2)
        assert rc == 0, f'q 退出码 {rc} != 0（15s 超时记 None）'
        assert dur < 10, f'退出耗时 {dur:.1f}s 超限'
        attrs = lflag_echo_icrnl(p.termios_attrs())
        ev['termiosAfterExit'] = attrs
        assert attrs.get('echo') is True and attrs.get('icanon') is True and attrs.get('icrnl') is True, \
            f'终端未恢复: {attrs}'
        ev['detail'] = f'引导登记成功；q→退出码 0，耗时 {dur:.2f}s，终端恢复 {attrs}'
        return ev
    runner.check('T01', 'TUI 引导录入、q 退出耗时与终端恢复', t01)

    # ---------- C06 真实 add 登记其余实例（含重复/非法拒绝） ----------
    def c06():
        ev = {'added': [], 'rejected': {}}

        def add(*argv):
            return cli_rc('add', *argv)

        root = area
        cases = [
            ('inst-single', [os.path.join(root, 'inst-single', 'body-state.json')], 0),
            ('inst-race', [os.path.join(root, 'inst-race', 'body-state.json')], 0),
            ('inst-badcfg', [os.path.join(root, 'inst-badcfg', 'body-state.json')], 0),
            ('inst-errors', [os.path.join(root, 'inst-errors', 'body-state.json')], 0),
            ('inst-missing-hostcwd', [os.path.join(root, 'inst-missing-hostcwd', 'body-state.json')], 0),
            ('inst-rel-unmapped', [os.path.join(root, 'inst-rel-unmapped', 'body-state.json'),
                                   '--host-cwd', '/host/relroot'], 0),
            ('inst-rel-ok', [os.path.join(root, 'inst-rel-ok', 'body-state.json'),
                             '--host-cwd', '/host/relroot',
                             '--map', f'/host/relroot={os.path.join(root, "inst-rel-ok-local")}'], 0),
            ('inst-escape', [os.path.join(root, 'inst-escape', 'body-state.json'), '--host-cwd', '/host/escroot'], 0),
            ('inst-absmap', [os.path.join(root, 'inst-absmap', 'body-state.json'),
                             '--map', f'/host/mapx={os.path.join(root, "inst-absmap-local")}'], 0),
            ('inst-absunmapped', [os.path.join(root, 'inst-absunmapped', 'body-state.json')], 0),
            ('inst-symlink', [os.path.join(root, 'inst-symlink', 'body-state.json'),
                              '--host-cwd', '/host/symlroot',
                              '--map', f'/host/symlroot={os.path.join(root, "inst-symlink-local")}'], 0),
            ('inst-dup', [os.path.join(root, 'inst-dup', 'body-state.json')], 0),
        ]
        for iid, rest, want in cases:
            rc, out, err, _dur = add(iid, '--state', rest[0], *rest[1:])
            assert rc == want, f'add {iid} rc {rc}: {err[:200]}'
            ev['added'].append(iid)
        # 重复登记拒绝
        rc, _out, err, _dur = add('inst-single', '--state', os.path.join(root, 'inst-single', 'body-state.json'))
        ev['rejected']['duplicate'] = rc
        assert rc == 2, f'重复登记 rc {rc}'
        # 非法 id 与相对 map 拒绝
        rc, _out, err, _dur = add('bad id!', '--state', os.path.join(root, 'inst-single', 'body-state.json'))
        ev['rejected']['badId'] = rc
        assert rc in (1, 2), f'非法 id rc {rc}'
        ev['detail'] = f'登记 {len(cases)} 实例；重复/非法拒绝 {ev["rejected"]}'
        return ev
    runner.check('C06', '真实 add 登记与重复/非法拒绝', c06)

    # ---------- C07/C08 多实例多身体非交互读取 ----------
    def c07():
        rc, out, err, _dur = cli_rc('list', 'bodies', '--instance', 'inst-a', '--json')
        assert rc == 0, f'rc {rc}: {err[:200]}'
        rows = json.loads(out)
        by_id = {row['body']: row for row in rows}
        assert by_id['main']['simulatedSeconds'] == 370800, by_id['main']
        assert by_id['main']['partsCount'] == 2
        assert by_id['beta']['active'] is False
        assert by_id['main']['consistency'] in ('verified', 'unknown')
        return {'detail': 'inst-a 两身体清单与存档事实一致',
                'main': {'sim': by_id['main']['simulatedSeconds'], 'parts': by_id['main']['partsCount']},
                'betaActive': by_id['beta']['active'], 'exitCode': rc}
    runner.check('C07', '多身体清单读档（inst-a main/beta）', c07)

    def c08():
        ev = {}
        rc, out, err, _dur = cli_rc('list', 'bodies', '--instance', 'inst-single')
        ev['single'] = {'rc': rc, 'hasMain': 'main' in out}
        assert rc == 0 and ev['single']['hasMain'], f'单身体回退失败 rc {rc}: {out[:200]}'
        rc, out, err, _dur = cli_rc('list', 'bodies', '--instance', 'inst-badcfg')
        ev['badcfg'] = {'rc': rc, 'err': err[:160]}
        assert rc == 4, f'非法 bodies.json rc {rc} != 4（不得回退）'
        ev['detail'] = '单身体缺 bodies.json 回退 main；非法 bodies.json 配置错误 4 不回退'
        return ev
    runner.check('C08', '单身体回退与非法 bodies.json 不回退', c08)

    # ---------- C09/C10 目标参数错误 ----------
    def c09():
        rc, _out, err, _dur = cli_rc('overview', '--instance', 'inst-a', '--body', 'main')
        assert rc == 0, f'rc {rc}'
        rc2, _o2, err2, _dur2 = cli_rc('overview', '--instance', 'no-such', '--body', 'main')
        assert rc2 == 2, f'未登记实例 rc {rc2}'
        rc3, _o3, _e3, _dur3 = cli_rc('overview', '--instance', 'inst-a')
        assert rc3 == 2, f'缺 --body rc {rc3}'
        return {'detail': '跨实例无回退 rc 2；缺参数 rc 2', 'exitCodes': [rc, rc2, rc3]}
    runner.check('C09', '未登记实例/缺参数用法错误', c09)

    def c10():
        rc, _out, _err, _dur = cli_rc('overview', '--instance', 'inst-a', '--body', 'no-such-body')
        assert rc == 2, f'不存在身体 rc {rc}'
        rc2, _o2, _e2, _d2 = cli_rc('list', 'bodies')
        assert rc2 == 2, f'list bodies 缺 --instance rc {rc2}'
        return {'detail': '身体不存在 rc 2；list bodies 缺参 rc 2', 'exitCodes': [rc, rc2]}
    runner.check('C10', '身体目标与清单参数错误', c10)

    # ---------- C14 读档错误语义分列 ----------
    def c14():
        rc, out, err, _dur = cli_rc('list', 'bodies', '--instance', 'inst-errors', '--json')
        assert rc == 3, f'汇总退出码 {rc} != 3'
        rows = json.loads(out)
        kinds = sorted(row['readError']['kind'] for row in rows)
        assert kinds == ['corrupt', 'missing', 'permission', 'version-too-new'], kinds
        rc2, _o2, err2, _d2 = cli_rc('status', '--instance', 'inst-errors', '--body', 'corrupt')
        assert rc2 == 3 and '损坏' in err2, f'单体损坏 rc {rc2}: {err2[:160]}'
        rc3, _o3, err3, _d3 = cli_rc('status', '--instance', 'inst-errors', '--body', 'missing')
        assert rc3 == 3 and '缺失' in err3, f'单体缺失 rc {rc3}'
        return {'detail': '缺失/权限/损坏/版本过新四态分列，单体 rc 3', 'kinds': kinds, 'exitCode': rc}
    runner.check('C14', '读档错误语义分列（缺失/权限/损坏/版本过新）', c14)

    # ---------- C15 定位拒绝家族 ----------
    def c15():
        ev = {}

        def probe(iid):
            rc, _out, err, _dur = cli_rc('list', 'bodies', '--instance', iid)
            return rc, err
        rc, err = probe('inst-missing-hostcwd')
        ev['missingHostCwd'] = {'rc': rc, 'has': 'missing-host-cwd' in err or 'hostCwd' in err}
        assert rc == 4 and ev['missingHostCwd']['has'], f'missing-host-cwd rc {rc}: {err[:200]}'
        rc, err = probe('inst-rel-unmapped')
        ev['relUnmapped'] = {'rc': rc}
        assert rc == 4, f'rel-unmapped rc {rc}: {err[:200]}'
        rc, err = probe('inst-escape')
        ev['escape'] = {'rc': rc}
        assert rc == 4, f'escape rc {rc}: {err[:200]}'
        rc, err = probe('inst-absunmapped')
        ev['absUnmapped'] = {'rc': rc}
        assert rc == 4, f'abs-unmapped rc {rc}: {err[:200]}'
        rc, err = probe('inst-symlink')
        ev['symlink'] = {'rc': rc}
        assert rc == 4, f'symlink rc {rc}: {err[:200]}'
        rc, err = probe('inst-dup')
        ev['dup'] = {'rc': rc}
        assert rc == 4, f'dup rc {rc}: {err[:200]}'
        ev['detail'] = 'missing-host-cwd/unmapped/escape/symlink/dup 全部配置错误 4'
        return ev
    runner.check('C15', '路径映射与逃逸拒绝家族', c15)

    # ---------- C16 映射命中与 host-cwd 解析 ----------
    def c16():
        ev = {}
        rc, out, err, _dur = cli_rc('list', 'bodies', '--instance', 'inst-rel-ok', '--json')
        assert rc == 0, f'inst-rel-ok rc {rc}: {err[:200]}'
        rows = json.loads(out)
        ev['relOk'] = {'body': rows[0]['body'], 'sim': rows[0].get('simulatedSeconds')}
        assert rows[0]['body'] == 'gamma' and rows[0].get('simulatedSeconds') == 88, rows[0]
        rc, out, err, _dur = cli_rc('list', 'bodies', '--instance', 'inst-absmap', '--json')
        assert rc == 0, f'inst-absmap rc {rc}: {err[:200]}'
        rows = json.loads(out)
        ev['absMap'] = {'body': rows[0]['body'], 'sim': rows[0].get('simulatedSeconds')}
        assert rows[0]['body'] == 'delta' and rows[0].get('simulatedSeconds') == 99, rows[0]
        ev['detail'] = 'host-cwd+映射相对解析 gamma=88；绝对映射 delta=99'
        return ev
    runner.check('C16', '--host-cwd 与 --map 目录映射命中', c16)

    # ---------- TUI 公共助手 ----------
    def press_until(p, key, pattern, max_presses=30, per_press_timeout=1.2):
        """逐次按键并按帧同步等待目标文本，禁止僵硬 sleep。"""
        for _ in range(max_presses):
            mark = p.mark()
            p.send_keys([key])
            try:
                return p.expect(pattern, timeout=per_press_timeout, since=mark)
            except TimeoutError:
                continue
        raise TimeoutError(f'press_until {key} → {pattern} 超过 {max_presses} 次未命中')

    def enter_inst_a_main_pages(p):
        """从启动到 inst-a / main 的页面屏（注册表多实例态）。"""
        text = p.expect(r'实例（', timeout=15)
        p.send_keys(['ENTER'])   # inst-a（cursor 0）
        p.expect(r'的身体（', timeout=8, since=0)
        p.send_keys(['ENTER'])   # main（cursor 0）
        return p.expect(r'页面（', timeout=8, since=0)

    # ---------- T02 纯键盘编辑全流程 + 预览/产物对照 ----------
    def t02():
        ev = {'steps': []}
        wing_edit = os.path.join(pages_dir, 'wing-edit.json')
        assert not os.path.exists(wing_edit), '前置：wing-edit 不应存在'
        p = spawn_tui()
        enter_inst_a_main_pages(p)
        # 进数据浏览器
        press_until(p, 'DOWN', r'❯ 数据浏览器', max_presses=8)
        p.send_keys(['ENTER'])
        p.expect(r'数据浏览器', timeout=8, since=0)
        # 搜索 fatigue → 收藏 fatigueMm 进新建页
        p.send_keys(list('/'))
        mark = p.mark()
        p.send_keys(list('fatigue') + ['ENTER'])
        text = p.expect(r'fatigueMm', timeout=8, since=mark)
        ev['steps'].append('搜索 fatigue 命中')
        press_until(p, 'DOWN', r'❯.*fatigueMm', max_presses=12)
        ev['steps'].append('定位 fatigueMm 行')
        mark = p.mark()
        p.send_keys(list('*'))
        text = p.expect(r'收藏进新建页面', timeout=8, since=mark)
        ev['steps'].append('收藏模态')
        p.send_keys(['DOWN', 'ENTER'])  # 选 new
        p.expect(r'页面 id', timeout=8, since=0)
        mark = p.mark()
        p.send_keys(list('wing-edit') + ['ENTER'])
        text = p.expect(r'编辑草稿', timeout=8, since=mark)
        assert '/snapshot/parts/dragonWings/fatigueMm' in text, f'条目未进草稿: {text[-400:]}'
        ev['steps'].append('新建页 wing-edit 草稿含 fatigueMm')

        # 标题编辑 + 文本输入模式证据（字母 q/r/x/e 进输入框不触发全局键）
        mark = p.mark()
        p.send_keys(['ENTER'])  # 光标 0 = 标题行 → 打开标题输入
        p.expect(r'编辑标题', timeout=6, since=mark)
        p.send_keys(list('翼部护理qrxe'))
        text = p.text()
        ev['inputModeLetters'] = {'stayedInEditor': '编辑草稿' in text, 'bufferHasQRXE': '翼部护理qrxe' in text}
        assert ev['inputModeLetters']['stayedInEditor'] and ev['inputModeLetters']['bufferHasQRXE'], \
            f'文本输入模式证据缺失: {text[-300:]}'
        p.send_keys(['BACKSPACE'] * 4)  # 删除 qrxe，标题留「翼部护理」
        mark = p.mark()
        p.send_keys(['ENTER'])
        text = p.expect(r'标题：翼部护理', timeout=6, since=mark)
        ev['steps'].append('标题=翼部护理；qrxe 字母留在输入框未触发全局键')

        # 条目属性：标签→翼疲劳、单位→mm、范围→0 100、渲染器→bar、分组→翼部
        def aspect(item_cursor_key_path, aspect_index, answer=None, picker_index=None):
            # item_cursor_key_path: 到达条目行后的 ENTER；aspect_index: aspect 模态项 0 基
            p.send_keys(['ENTER'])
            p.expect(r'上移位置', timeout=6, since=0)
            keys = ['DOWN'] * aspect_index + ['ENTER']
            mark = p.mark()
            p.send_keys(keys)
            if picker_index is not None:
                p.expect(r'选择渲染器', timeout=6, since=mark)
                mark = p.mark()
                p.send_keys(['DOWN'] * picker_index + ['ENTER'])
                return p.expect(r'〈', timeout=6, since=mark)
            mark = p.mark()
            p.send_keys(list(answer) + ['ENTER'])
            return p.expect(r'编辑草稿', timeout=6, since=mark)

        # 光标当前在标题行（0）；下移到条目 1
        press_until(p, 'DOWN', r'❯\s*1\.', max_presses=4)
        aspect(None, 0, answer='翼疲劳')      # 标签
        aspect(None, 2, answer='mm')          # 单位
        aspect(None, 4, answer='0 100')       # 范围
        aspect(None, 5, picker_index=2)       # 渲染器 bar（picker: <default>=0, number=1, bar=2）
        aspect(None, 1, answer='翼部')        # 分组
        text = p.text()
        ev['draftFrame'] = {k: (k in text) for k in ('〈bar〉', '翼部护理')}
        ev['steps'].append('条目属性编辑完成（标签/单位/范围/渲染器/分组）')

        # 显隐切换往返（证据后复原）
        p.send_keys(list('v'))
        time.sleep(0.2)
        p.read_more()
        hidden_once = '（隐藏）' in p.text()
        p.send_keys(list('v'))
        time.sleep(0.2)
        p.read_more()
        ev['visibleToggleRoundtrip'] = {'hiddenOnce': hidden_once, 'restored': '（隐藏）' not in p.text().split('—— 条目 ——')[1].split('——')[0] if '—— 条目 ——' in p.text() else None}
        ev['steps'].append('显隐切换往返')

        # 保存第一版
        mark = p.mark()
        p.send_keys(['CTRL_S'])
        text = p.expect(r'（已保存）', timeout=8, since=mark)
        assert os.path.exists(wing_edit), '保存后 wing-edit.json 不存在'
        ev['savedV1'] = {'exists': True, 'mode': oct(os.lstat(wing_edit).st_mode & 0o777)}
        assert os.lstat(wing_edit).st_mode & 0o777 == 0o600, '页面文件权限不是 0600'
        ev['steps'].append('Ctrl+S 保存第一版 0600')

        # 回浏览器收藏第二字段 folded 进已有页面
        p.send_keys(['ESC'])
        p.expect(r'页面（', timeout=6, since=0)
        press_until(p, 'DOWN', r'❯ 数据浏览器', max_presses=8)
        p.send_keys(['ENTER'])
        p.expect(r'数据浏览器', timeout=6, since=0)
        p.send_keys(list('/'))
        mark = p.mark()
        p.send_keys(['BACKSPACE'] * 12)  # 搜索框带上次查询词 prefill，先清空
        p.send_keys(list('folded') + ['ENTER'])
        p.expect(r'folded', timeout=6, since=mark)
        press_until(p, 'DOWN', r'❯.*folded', max_presses=12)
        mark = p.mark()
        p.send_keys(list('*'))
        p.expect(r'收藏进已有页面', timeout=6, since=mark)
        p.send_keys(['ENTER'])  # existing（默认）
        p.expect(r'收藏进哪个页面', timeout=6, since=0)
        mark = p.mark()
        p.send_keys(['ENTER'])  # wing-edit（唯一）
        text = p.expect(r'编辑草稿', timeout=6, since=mark)
        assert '2.' in text.replace('1. ', '\n1. ') or 'folded' in text, f'第二条目未进草稿: {text[-400:]}'
        ev['steps'].append('收藏 folded 进已有页面 wing-edit')

        # 顺序：J/K 移动——folded 在条目 2，K 上移
        press_until(p, 'DOWN', r'❯\s*2\.', max_presses=5)
        mark = p.mark()
        p.send_keys(list('K'))
        p.expect(r'folded', timeout=6, since=mark)
        time.sleep(0.25)
        p.read_more()
        rows_part = p.last_frame()
        # 宽屏下条目与预览同排并列，不能按分隔标题截段；直接抽行首编号行（首词终止于空格）。
        row1 = re.search(r'(?m)^❯?\s*1\. ([^ ]+)', rows_part)
        row2 = re.search(r'(?m)^❯?\s*2\. ([^ ]+)', rows_part)
        ev['orderAfterK'] = {
            'row1': row1.group(1) if row1 else None,
            'row2': row2.group(1) if row2 else None,
        }
        assert row1 and 'folded' in row1.group(1), f'K 移动后条目 1 不是 folded: {rows_part[-400:]}'
        assert row2 and '翼疲劳' in row2.group(1), f'K 移动后条目 2 不是翼疲劳: {rows_part[-400:]}'
        ev['steps'].append('K 上移改变声明顺序')

        # 预览检查：最新帧内含 badge/raw 值（bar 完整行断言，不只是子串巧合）
        text = p.last_frame()
        bar_line = re.search(r'翼疲劳：\[#+-*\]\s*42\.35\s*mm', text)
        ev['previewFrame'] = {
            'fatigueBarLine': bool(bar_line),
            'editorMode': '编辑草稿' in text,
        }
        assert ev['previewFrame']['fatigueBarLine'], f'预览缺完整 bar 行: {text[-300:]}'
        ev['previewExcerpt'] = [ln.strip() for ln in text.splitlines() if '翼疲劳' in ln or 'folded' in ln][:4]

        # 保存并退回页面屏
        mark = p.mark()
        p.send_keys(['CTRL_S'])
        p.expect(r'（已保存）', timeout=8, since=mark)
        ev['steps'].append('Ctrl+S 保存第二版')
        ev['fileAfterSave'] = json.loads(file_text(wing_edit))
        items = ev['fileAfterSave']['items']
        ev['savedFileShape'] = {
            'title': ev['fileAfterSave'].get('title'),
            'pointers': [it.get('pointer') for it in items],
            'renderer': items[1].get('renderer') if len(items) > 1 else None,
            'unit': items[1].get('unit') if len(items) > 1 else None,
            'range': items[1].get('range') if len(items) > 1 else None,
            'group': items[1].get('group') if len(items) > 1 else None,
        }
        assert ev['savedFileShape']['pointers'] == [
            '/snapshot/parts/dragonWings/folded', '/snapshot/parts/dragonWings/fatigueMm'], ev['savedFileShape']
        assert items[1].get('renderer') == 'bar' and items[1].get('unit') == 'mm', items[1]
        assert items[1].get('range') == [0, 100] and items[1].get('group') == '翼部', items[1]
        assert items[1].get('label') == '翼疲劳', items[1]
        assert ev['fileAfterSave']['title'] == '翼部护理'
        # 退出会话
        p.send_keys(['ESC'])
        time.sleep(0.3)
        p.read_more()
        start = time.monotonic()
        p.send_keys(['CTRL_C'])
        rc, dur = p.wait_exit(timeout=12)
        ev['exitAfterSave'] = {'rc': rc, 'ctrlCToExitSec': round(dur, 2)}
        assert rc == 130, f'保存后 Ctrl+C 净退出 rc {rc}'
        ev['detail'] = '纯键盘完成编辑全流程；保存产物结构断言全过'
        return ev
    runner.check('T02', '纯键盘编辑全流程（浏览/搜索→收藏→属性→预览→保存）', t02)

    # ---------- T09b page --json 对照预览与产物一致 ----------
    def t09b():
        rc, out, err, _dur = cli_rc('page', 'wing-edit', '--instance', 'inst-a', '--body', 'main', '--json')
        assert rc == 0, f'rc {rc}: {err[:200]}'
        data = json.loads(out)
        by_pointer = {it['pointer']: it for it in data['items']}
        fatigue = by_pointer['/snapshot/parts/dragonWings/fatigueMm']
        folded = by_pointer['/snapshot/parts/dragonWings/folded']
        assert fatigue['found'] is True and abs(fatigue['value'] - 42.35) < 1e-9, fatigue
        assert folded['found'] is True and folded['value'] is False, folded  # false 属命中不冒充缺失
        order = [it['pointer'] for it in data['items']]
        assert order[0].endswith('folded'), order  # 声明顺序与保存产物一致
        # 文本通道同管线
        rc2, out2, _e2, _d2 = cli_rc('page', 'wing-edit', '--instance', 'inst-a', '--body', 'main')
        assert rc2 == 0 and '翼疲劳' in out2 and 'mm' in out2, out2[-300:]
        return {
            'detail': 'page --json 与保存产物一致；false 命中；文本含 bar 单位 mm',
            'fatigue': fatigue['value'], 'folded': folded['value'], 'order': order,
        }
    runner.check('T09b', 'page --json 对照保存产物（求值/顺序/类型）', t09b)

    # ---------- T03 未保存保护三选一默认继续 + 放弃零写入；T04 Ctrl+C 脏草稿 ----------
    def t03():
        ev = {}
        wing_edit = os.path.join(pages_dir, 'wing-edit.json')
        sha_before = sha_file(wing_edit)
        title_before = json.loads(file_text(wing_edit)).get('title')
        p = spawn_tui()
        enter_inst_a_main_pages(p)
        press_until(p, 'DOWN', r'❯\s*翼部护理', max_presses=8)
        p.send_keys(list('e'))
        p.expect(r'编辑草稿', timeout=8, since=0)
        # 制造脏草稿：改标题
        mark = p.mark()
        p.send_keys(['ENTER'])
        p.expect(r'编辑标题', timeout=6, since=mark)
        p.send_keys(list('zz'))
        mark = p.mark()
        p.send_keys(['ENTER'])
        p.expect(r'未保存', timeout=6, since=mark)
        ev['dirtyMade'] = True
        # Esc → 三选一默认继续；Enter（默认）→ 留在编辑器
        mark = p.mark()
        p.send_keys(['ESC'])
        text = p.expect(r'保存改动', timeout=6, since=mark)
        ev['modal'] = {
            'hasSave': '保存改动' in text,
            'hasDiscard': '放弃改动' in text,
            'continueIsDefault': '继续编辑（默认）' in text,
        }
        assert all(ev['modal'].values()), f'三选一/默认缺失: {text[-300:]}'
        mark = p.mark()
        p.send_keys(['ENTER'])  # 默认=继续编辑
        text = p.expect(r'编辑草稿', timeout=6, since=mark)
        ev['continueDefault'] = '保存改动' not in text.split('编辑草稿')[-1][:200]
        assert '未保存' in text, f'默认继续后未留在脏编辑器: {text[-300:]}'
        # 再 Esc → 选放弃改动 → 回页面屏，文件零写入
        mark = p.mark()
        p.send_keys(['ESC'])
        p.expect(r'保存改动', timeout=6, since=mark)
        mark = p.mark()
        p.send_keys(['UP', 'ENTER'])  # 模态游标默认 continue(index 2)；UP 一步到 discard(index 1)
        text = p.expect(r'页面（', timeout=6, since=mark)
        ev['afterDiscardScreen'] = 'pages' if '页面（' in text else 'other'
        ev['fileUnchangedAfterDiscard'] = sha_file(wing_edit) == sha_before
        assert ev['fileUnchangedAfterDiscard'], '放弃后文件被改动！'
        ev['discardZeroWrite'] = True
        # T04：再次进入编辑制造脏草稿，Ctrl+C → 三选一；选放弃 → 退出 130 并测时
        press_until(p, 'DOWN', r'❯\s*翼部护理', max_presses=8)
        p.send_keys(list('e'))
        p.expect(r'编辑草稿', timeout=8, since=0)
        mark = p.mark()
        p.send_keys(['ENTER'])
        p.expect(r'编辑标题', timeout=6, since=mark)
        p.send_keys(list('yy') + ['ENTER'])
        p.expect(r'未保存', timeout=6, since=0)
        mark = p.mark()
        p.send_keys(['CTRL_C'])
        text = p.expect(r'保存改动', timeout=6, since=mark)
        ev['ctrlCModal'] = '继续编辑（默认）' in text
        assert ev['ctrlCModal'], f'Ctrl+C 脏草稿未出三选一: {text[-300:]}'
        start = time.monotonic()
        p.send_keys(['UP', 'ENTER'])  # 游标默认 continue(index 2)；UP 到 discard 放弃改动 → 退出
        rc, dur = p.wait_exit(timeout=12)
        ev['ctrlCDirty'] = {'exitCode': rc, 'chooseToExitSec': round(dur, 2)}
        assert rc == 130, f'Ctrl+C 放弃后退出码 {rc} != 130'
        ev['fileUnchangedFinal'] = sha_file(wing_edit) == sha_before
        assert ev['fileUnchangedFinal'], '最终文件被改动！'
        attrs = lflag_echo_icrnl(p.termios_attrs())
        ev['termios'] = attrs
        assert attrs.get('echo') is True, f'终端未恢复: {attrs}'
        ev['detail'] = '三选一默认继续→放弃零写入→Ctrl+C 放弃退出 130，文件全程未变'
        return ev
    runner.check('T03', '未保存三选一默认继续/放弃零写入/Ctrl+C 脏退出 130', t03)

    # ---------- T06 TUI 内 EOF：Ctrl+D 字节与真实 stdin 断开两态 ----------
    def t06():
        ev = {}
        # 态一：Ctrl+D 字节 → EOF 语义（限时退出 130、零写入、尽力提示）
        wing_edit = os.path.join(pages_dir, 'wing-edit.json')
        sha_before = sha_file(wing_edit)
        p = spawn_tui()
        enter_inst_a_main_pages(p)
        start = time.monotonic()
        mark = p.mark()
        p.send_keys(['CTRL_D'])
        rc, dur = p.wait_exit(timeout=12)
        ev['ctrlD'] = {'exitCode': rc, 'durationSec': round(dur, 2)}
        assert rc == 130, f'Ctrl+D EOF rc {rc} != 130'
        text = p.text()
        ev['eofNotice'] = 'EOF' in text or '断开' in text or '取消' in text
        assert ev['eofNotice'], 'Ctrl+D EOF 提示未送达输出'
        ev['fileUnchanged'] = sha_file(wing_edit) == sha_before
        assert ev['fileUnchanged'], 'EOF 后文件被写入！'
        p.close()
        # 态二：纯净 stdin EOF——stdin/stdout 分属两个 PTY，只关闭输入侧 master，
        # 输出侧保持存活（区别于整终端断开：后者输出一并死亡，属异常路径而非 EOF 语义）。
        # EOF 语义契约：无法再读取输入则取消退出、零写入、退出码 130。
        p2 = spawn_tui(split_stdin=True)
        enter_inst_a_main_pages(p2)
        start = time.monotonic()
        p2.close_stdin()
        try:
            rc2 = p2.proc.wait(timeout=12)
            dur2 = time.monotonic() - start
        except subprocess.TimeoutExpired:
            p2.proc.kill()
            p2.proc.wait()
            rc2 = None
            dur2 = 12.0
        ev['pureStdinEof'] = {'exitCode': rc2, 'durationSec': round(dur2, 2)}
        assert rc2 == 130, f'纯净 stdin EOF rc {rc2} != 130'
        assert dur2 < 10, f'纯净 stdin EOF 退出耗时 {dur2:.1f}s'
        # 输出侧可读：EOF 取消提示尽力送达
        p2.read_more(0.5)
        p2.read_more(0.5)
        tail2 = p2.text()[-800:]
        ev['eofNoticeInOutput'] = 'EOF' in tail2 or '断开' in tail2 or '取消' in tail2
        assert ev['eofNoticeInOutput'], '纯净 stdin EOF 提示未送达输出'
        ev['fileUnchangedAfterEof'] = sha_file(wing_edit) == sha_before
        assert ev['fileUnchangedAfterEof'], '纯净 stdin EOF 后文件被写入！'
        ev['detail'] = f'EOF 两态均 130 限时退出零写入（Ctrl+D {ev["ctrlD"]["durationSec"]}s / 纯净 stdin EOF {round(dur2,2)}s）'
        return ev
    runner.check('T06', 'TUI 内 EOF 限时退出 130 零写入（Ctrl+D 字节与纯净 stdin EOF）', t06)

    # ---------- T08 手工外部改动：拒绝覆盖保留草稿 + 另存新名 ----------
    def t08():
        ev = {}
        wing_edit = os.path.join(pages_dir, 'wing-edit.json')
        wing_edit2 = os.path.join(pages_dir, 'wing-edit-2.json')
        reset_wing_edit()  # 手工改动夹具从确定基线开始（标题翼部护理）
        sha_before = sha_file(wing_edit)
        assert not os.path.exists(wing_edit2)
        p = spawn_tui()
        enter_inst_a_main_pages(p)
        press_until(p, 'DOWN', r'❯\s*翼部护理', max_presses=8)
        p.send_keys(list('e'))
        p.expect(r'编辑草稿', timeout=8, since=0)
        # 脏草稿：改标题为「本机草稿标题」
        mark = p.mark()
        p.send_keys(['ENTER'])
        p.expect(r'编辑标题', timeout=6, since=mark)
        for _ in range(8):
            p.send_keys(['BACKSPACE'])
        p.send_keys(list('本机草稿标题'))
        p.send_keys(['ENTER'])
        p.expect(r'未保存', timeout=6, since=0)
        # 手工外部改动同一文件（模拟另一终端/编辑器）
        external = json.loads(file_text(wing_edit))
        external['title'] = '外部改动标题'
        write_json_file(wing_edit, external)
        external_sha = sha_file(wing_edit)
        assert external_sha != sha_before
        # Ctrl+S → conflict：拒绝覆盖并保留草稿
        mark = p.mark()
        p.send_keys(['CTRL_S'])
        text = p.expect(r'保存失败', timeout=8, since=mark)
        ev['conflictModal'] = {
            'shown': '保存失败' in text,
            'conflict': 'conflict' in text,
            'saveAsOffered': '另存为新页面' in text,
        }
        assert all(ev['conflictModal'].values()), f'冲突模态缺失: {text[-400:]}'
        ev['fileIsExternal'] = sha_file(wing_edit) == external_sha
        assert ev['fileIsExternal'], '外部文件被覆盖！'
        # 另存新名 wing-edit-2 → 草稿内容落新文件
        mark = p.mark()
        p.send_keys(['DOWN', 'ENTER'])  # save-error 游标默认 continue(index2)；DOWN 循环回 save-as(0)
        p.expect(r'页面 id', timeout=6, since=mark)
        mark = p.mark()
        p.send_keys(list('wing-edit-2') + ['ENTER'])
        # 等「已保存」状态行而非 id 回显：输入框回显也含 wing-edit-2，不能当保存成功证据
        text = p.expect(r'（已保存）', timeout=8, since=mark)
        assert 'wing-edit-2' in text, f'另存后编辑器未切换到新 id: {text[-300:]}'
        ev['saveAsDone'] = os.path.exists(wing_edit2)
        assert ev['saveAsDone'], '另存新文件未产生'
        saved2 = json.loads(file_text(wing_edit2))
        ev['draftPreservedInNew'] = saved2.get('title') == '本机草稿标题'
        assert ev['draftPreservedInNew'], f'草稿未保留进新文件: {saved2.get("title")}'
        ev['originalStillExternal'] = json.loads(file_text(wing_edit)).get('title') == '外部改动标题'
        assert ev['originalStillExternal']
        # 退出会话
        p.send_keys(['CTRL_C'])
        rc, dur = p.wait_exit(timeout=12)
        ev['exitCode'] = rc
        assert rc == 130, f'rc {rc}'
        ev['detail'] = '外部改动检出 conflict 拒绝覆盖；草稿保留并另存 wing-edit-2'
        return ev
    runner.check('T08', '手工外部改动拒绝覆盖保留草稿并可另存', t08)

    # ---------- T11 并发终端保存冲突 ----------
    def t11():
        ev = {}
        wing_edit = os.path.join(pages_dir, 'wing-edit.json')
        reset_wing_edit()  # T08 把标题改成外部改动标题；导航行与编辑基线都需复位
        # 打开两个并发终端，都进入 wing-edit 编辑器
        pa = spawn_tui()
        enter_inst_a_main_pages(pa)
        press_until(pa, 'DOWN', r'❯\s*翼部护理', max_presses=8)
        pa.send_keys(list('e'))
        pa.expect(r'编辑草稿', timeout=8, since=0)
        pb = spawn_tui()
        enter_inst_a_main_pages(pb)
        press_until(pb, 'DOWN', r'❯\s*翼部护理', max_presses=8)
        pb.send_keys(list('e'))
        pb.expect(r'编辑草稿', timeout=8, since=0)

        def edit_title(p, text_new):
            mark = p.mark()
            p.send_keys(['ENTER'])
            p.expect(r'编辑标题', timeout=6, since=mark)
            for _ in range(10):
                p.send_keys(['BACKSPACE'])
            p.send_keys(list(text_new))
            p.send_keys(['ENTER'])
            p.expect(r'未保存', timeout=6, since=0)

        edit_title(pa, '并发甲')
        edit_title(pb, '并发乙')
        # A 先保存成功
        mark = pa.mark()
        pa.send_keys(['CTRL_S'])
        pa.expect(r'（已保存）', timeout=8, since=mark)
        ev['aSaved'] = json.loads(file_text(wing_edit)).get('title') == '并发甲'
        assert ev['aSaved'], 'A 保存未生效'
        # B 后保存 → conflict（baseVersion 过期），草稿保留
        mark = pb.mark()
        pb.send_keys(['CTRL_S'])
        text = pb.expect(r'保存失败', timeout=8, since=mark)
        ev['bConflict'] = 'conflict' in text
        assert ev['bConflict'], f'B 未遇冲突: {text[-300:]}'
        ev['fileStillA'] = json.loads(file_text(wing_edit)).get('title') == '并发甲'
        assert ev['fileStillA'], '文件被 B 覆盖！'
        ev['bDraftVisible'] = '并发乙' in pb.text()
        assert ev['bDraftVisible'], 'B 草稿帧内不可见（应保留）'
        # B 重新载入（放弃草稿）恢复一致，再退出两会话
        mark = pb.mark()
        pb.send_keys(['UP', 'ENTER'])  # save-error 游标默认 continue(index 2)；UP 一步到 reload(1) 重新载入放弃草稿
        # 等证据行本身（重载后的盘上标题进帧）而非状态行——后者在帧写完前就会匹配返回
        pb.expect(r'标题：并发甲', timeout=6, since=mark)
        frame = pb.last_frame()
        ev['bReloaded'] = '并发甲' in frame and '并发乙' not in frame
        assert ev['bReloaded'], f'B 重载后未回到盘上内容: {frame[-300:]}'
        ev['fileAfterReload'] = json.loads(file_text(wing_edit)).get('title') == '并发甲'
        assert ev['fileAfterReload'], '重载后盘上文件应仍为并发甲'
        # 退出两会话（净态 Ctrl+C）
        for sess in (pa, pb):
            sess.send_keys(['CTRL_C'])
        rcs = []
        for sess in (pa, pb):
            rc, _dur = sess.wait_exit(timeout=12)
            rcs.append(rc)
            sess.close()
        ev['exitCodes'] = rcs
        assert rcs == [130, 130], f'两会话退出码 {rcs} 应均为 130'
        ev['detail'] = '并发双终端：先存者胜，后存 conflict 拒绝覆盖保留草稿，重载恢复一致'
        return ev
    runner.check('T11', '并发终端保存冲突拒绝覆盖', t11)

    # ---------- T09 写入失败保留原文件 ----------
    def t09():
        ev = {}
        wing_edit = os.path.join(pages_dir, 'wing-edit.json')
        reset_wing_edit()  # T11 保存过并发甲标题；复位到确定基线
        blocker = wing_edit + '.tmp'
        sha_before = sha_file(wing_edit)
        os.makedirs(blocker)  # 预占临时文件路径为目录 → openSync(wx) EEXIST → io 失败
        try:
            p = spawn_tui()
            enter_inst_a_main_pages(p)
            press_until(p, 'DOWN', r'❯\s*翼部护理', max_presses=8)
            p.send_keys(list('e'))
            p.expect(r'编辑草稿', timeout=8, since=0)
            mark = p.mark()
            p.send_keys(['ENTER'])
            p.expect(r'编辑标题', timeout=6, since=mark)
            p.send_keys(list('x') + ['ENTER'])
            p.expect(r'未保存', timeout=6, since=0)
            mark = p.mark()
            p.send_keys(['CTRL_S'])
            text = p.expect(r'保存失败', timeout=8, since=mark)
            ev['ioErrorShown'] = 'io' in text or '失败' in text
            ev['fileUnchanged'] = sha_file(wing_edit) == sha_before
            assert ev['fileUnchanged'], '写入失败后原文件被改动！'
            assert ev['ioErrorShown'], f'未报写入失败: {text[-300:]}'
            ev['draftKept'] = '未保存' in p.text()
        finally:
            shutil.rmtree(blocker, ignore_errors=True)
        # save-error 模态不路由 Ctrl+S（模态只认方向/Enter/Esc）——Esc 安全继续编辑后重试保存，
        # 成功即证明是真实写路径失败而非配置问题
        p.send_keys(['ESC'])
        p.expect(r'编辑草稿', timeout=6, since=0)
        assert os.path.isdir(blocker) is False, '障碍目录未移除'
        mark = p.mark()
        p.send_keys(['CTRL_S'])
        text = p.expect(r'（已保存）', timeout=8, since=mark)
        ev['retrySucceeded'] = True
        ev['detail'] = '写入失败保留原文件与草稿；障碍移除后重试保存成功'
        # 恢复标题（去掉 x）保持后续确定性
        mark = p.mark()
        p.send_keys(['ENTER'])
        p.expect(r'编辑标题', timeout=6, since=mark)
        mark = p.mark()
        p.send_keys(['BACKSPACE'] + ['ENTER'])
        p.expect(r'标题：翼部护理（wing-edit）', timeout=6, since=mark)
        mark = p.mark()
        p.send_keys(['CTRL_S'])
        p.expect(r'（已保存）', timeout=8, since=mark)
        p.send_keys(['CTRL_C'])
        rc, _dur = p.wait_exit(timeout=12)
        assert rc == 130, f'rc {rc}'
        return ev
    runner.check('T09', '写入失败保留原文件（临时路径占用）', t09)

    # ---------- T10 复制内置页另存新 id ----------
    def t10():
        ev = {}
        overview_file = os.path.join(pages_dir, 'overview.json')
        my_overview = os.path.join(pages_dir, 'my-overview.json')
        assert not os.path.exists(overview_file), '前置：内置页不落盘'
        assert not os.path.exists(my_overview)
        p = spawn_tui()
        enter_inst_a_main_pages(p)
        # 光标 0 = 概览（内置）
        text = p.text()
        ev['builtinRow'] = '概览（内置）' in text
        p.send_keys(list('c'))
        p.expect(r'页面 id', timeout=6, since=0)
        p.send_keys(list('my-overview') + ['ENTER'])
        text = p.expect(r'编辑草稿', timeout=6, since=0)
        ev['copyDraft'] = '仿真秒' in text or '落盘墙钟毫秒' in text or '启停开关' in text
        assert ev['copyDraft'], f'复制草稿缺内置条目: {text[-400:]}'
        mark = p.mark()
        p.send_keys(['CTRL_S'])
        p.expect(r'（已保存）', timeout=8, since=mark)
        ev['myOverviewSaved'] = os.path.exists(my_overview)
        assert ev['myOverviewSaved']
        ev['builtinNotOnDisk'] = not os.path.exists(overview_file)
        assert ev['builtinNotOnDisk'], '内置页被落盘！'
        saved = json.loads(file_text(my_overview))
        ev['itemCount'] = len(saved.get('items', []))
        assert ev['itemCount'] == 6, f'复制页条目数 {ev["itemCount"]} != 6'
        assert saved.get('title') == '概览', '复制页标题应继承内置标题'
        # 非交互读取复制页可用
        p.send_keys(['CTRL_C'])
        rc, _dur = p.wait_exit(timeout=12)
        assert rc == 130
        rc2, out2, _e2, _d2 = cli_rc('page', 'my-overview', '--instance', 'inst-a', '--body', 'main', '--json')
        assert rc2 == 0, f'复制页非交互 rc {rc2}'
        data = json.loads(out2)
        sim = next((it for it in data['items'] if it['pointer'] == '/snapshot/simulatedSeconds'), None)
        assert sim and sim.get('value') == 370800, sim
        ev['detail'] = '复制内置页另存 my-overview 生效；内置页不落盘原样'
        return ev
    runner.check('T10', '复制内置页另存新 id', t10)

    # ---------- T13 刷新期间存档原子替换窗口 ----------
    # 设计 §五硬验收：读取要么完整旧档要么完整新档，零混用。
    # A/B 两版在三个概览可见字段取不同值（仿真秒/落盘墙钟/翼疲劳），每次观测把
    # 整组字段与 A、B 两个完整 tuple 比对——sim 合法但同伴字段跨版本即混用计 mixed。
    VER_A = {'sim': 11111, 'wall': 1700000000000, 'fatigue': 3.75}
    VER_B = {'sim': 22222, 'wall': 1700000000222, 'fatigue': 8.25}

    def versioned_checkpoint(base_obj, ver):
        nxt = json.loads(json.dumps(base_obj))
        nxt['snapshot']['simulatedSeconds'] = ver['sim']
        nxt['wallTimeMs'] = ver['wall']
        nxt['snapshot']['parts']['dragonWings']['fatigueMm'] = ver['fatigue']
        return nxt

    def overview_tuple(items):
        """从概览条目提取 (sim, wall, fatigue)；任一字段缺失/未命中返回 None。"""
        by_ptr = {it['pointer']: it for it in items}
        try:
            parts = by_ptr['/snapshot/parts']
            if parts.get('found') is not True:
                return None
            return (
                by_ptr['/snapshot/simulatedSeconds']['value'],
                by_ptr['/wallTimeMs']['value'],
                parts['value']['dragonWings']['fatigueMm'],
            )
        except (KeyError, TypeError):
            return None

    TUPLE_A = (VER_A['sim'], VER_A['wall'], VER_A['fatigue'])
    TUPLE_B = (VER_B['sim'], VER_B['wall'], VER_B['fatigue'])

    def classify_tuple(observed):
        """observed 完整 tuple → 'a'/'b'/'mixed'/'weird'；None（缺字段）→ 'missing'。"""
        if observed is None:
            return 'missing'
        if observed == TUPLE_A:
            return 'a'
        if observed == TUPLE_B:
            return 'b'
        if observed[0] in (VER_A['sim'], VER_B['sim']):
            return 'mixed'  # 仿真秒合法但同伴字段跨版本 → 两半混用
        return 'weird'

    def frame_tuple(frame_text):
        """从单帧文本提取可见 tuple；缺任一字段返回 None。"""
        sim_m = re.search(r'仿真秒：(\d+)', frame_text)
        wall_m = re.search(r'落盘墙钟毫秒：(\d+)', frame_text)
        fat_m = re.search(r'fatigueMm: ([\d.]+)', frame_text)
        if not (sim_m and wall_m and fat_m):
            return None
        return (int(sim_m.group(1)), int(wall_m.group(1)), float(fat_m.group(1)))

    def t13():
        ev = {'parseFailures': 0, 'weirdValues': 0, 'mixedReads': 0, 'missingReads': 0}
        checkpoint_path = race_path
        base = json.loads(file_text(checkpoint_path))
        stop_flag = {'stop': False, 'replaced': 0, 'error': None}

        def replacer():
            try:
                while not stop_flag['stop']:
                    for ver in (VER_A, VER_B):
                        if stop_flag['stop']:
                            break
                        atomic_replace(checkpoint_path, versioned_checkpoint(base, ver))
                        stop_flag['replaced'] += 1
                        time.sleep(0.02)
            except Exception as exc:  # noqa: BLE001
                stop_flag['error'] = str(exc)

        thread = threading.Thread(target=replacer, daemon=True)
        thread.start()
        time.sleep(0.1)  # 让替换实际开始
        try:
            # 非交互连读：每次都把整组可见字段与 A/B 完整 tuple 比对
            for _ in range(6):
                rc, out, err, _dur = cli_rc('overview', '--instance', 'inst-race', '--body', 'main', '--json')
                if rc != 0:
                    ev['parseFailures'] += 1
                    continue
                try:
                    data = json.loads(out)
                except ValueError:
                    ev['parseFailures'] += 1
                    continue
                kind = classify_tuple(overview_tuple(data['items']))
                if kind == 'weird':
                    ev['weirdValues'] += 1
                elif kind == 'mixed':
                    ev['mixedReads'] += 1
                elif kind == 'missing':
                    ev['missingReads'] += 1
            # TUI 在场 r 刷新：每次按 r 用 mark+since 同步该次刷新产生的新帧，
            # 帧内整组可见字段必须属于同一个完整版本——缺一字段/未重绘/跨版本混用都算失败。
            p = spawn_tui()
            text = p.expect(r'实例（', timeout=15)
            # inst-race 在注册表第 3 位（inst-a, inst-single, inst-race）
            p.send_keys(['DOWN', 'DOWN', 'ENTER'])
            p.expect(r'页面（', timeout=8, since=0)  # 单身体直达页面屏
            text = p.text()
            ev['raceOverviewRow'] = '概览（内置）' in text
            # 打开概览页视图后 r 刷新（帧内含渲染后的可见值）
            p.send_keys(['ENTER'])
            p.expect(r'仿真秒', timeout=6, since=0)
            frame_errors = 0
            mixed_frames = 0
            frame_versions = []
            for _ in range(8):
                mark = p.mark()
                p.send_keys(list('r'))
                # 按帧同步等待本次 r 的新帧（含重绘后的仿真秒行），不用固定 sleep 蒙混
                text = p.expect(r'仿真秒', timeout=4, since=mark)
                frame = text.split('—— 概览 ——')[-1] if '—— 概览 ——' in text else text
                kind = classify_tuple(frame_tuple(frame))
                if kind in ('missing', 'weird'):
                    frame_errors += 1
                elif kind == 'mixed':
                    mixed_frames += 1
                else:
                    frame_versions.append(kind)
            ev['tuiRefreshFrameVersions'] = frame_versions
            ev['tuiRefreshFramesClean'] = frame_errors == 0 and mixed_frames == 0 and len(frame_versions) == 8
            ev['tuiFrameErrors'] = frame_errors
            ev['tuiMixedFrames'] = mixed_frames
            p.send_keys(['CTRL_C'])
            rc, _dur = p.wait_exit(timeout=12)
            ev['tuiExitCode'] = rc
        finally:
            stop_flag['stop'] = True
            thread.join(timeout=5)
        assert stop_flag['error'] is None, f'替换线程错误: {stop_flag["error"]}'
        ev['replacements'] = stop_flag['replaced']
        assert ev['parseFailures'] == 0, f'非交互读取出现解析失败 {ev["parseFailures"]} 次'
        assert ev['weirdValues'] == 0, f'读到非法值 {ev["weirdValues"]} 次'
        assert ev['mixedReads'] == 0, f'非交互读到两半混用 {ev["mixedReads"]} 次'
        assert ev['missingReads'] == 0, f'非交互读取字段缺失 {ev["missingReads"]} 次'
        assert ev['replacements'] > 5, f'替换次数过少 {ev["replacements"]}'
        assert ev['tuiRefreshFramesClean'], \
            f'TUI 刷新帧问题: errors={frame_errors} mixed={mixed_frames} versions={frame_versions}'
        ev['detail'] = (f'原子替换窗口 {ev["replacements"]} 次：非交互连读与 TUI 逐帧均完整属于'
                        f' A/B 单一版本，零混用零缺失')
        return ev
    runner.check('T13', '刷新期间存档原子替换窗口读到完整旧/新档', t13)

    # ---------- 原子替换测试后恢复 race 存档原状（字节 + mtime 逐位） ----------
    with open(race_path, 'wb') as fh:
        fh.write(race_original_bytes)
    os.utime(race_path, ns=(race_original_stat.st_atime_ns, race_original_stat.st_mtime_ns))

    # ---------- T12 扩展验收场景 1：手写 pages/wing-care.json 零改代码生效 ----------
    def t12():
        ev = {}
        wing_care = os.path.join(pages_dir, 'wing-care.json')
        page_v1 = {
            'title': '翼部护理',
            'items': [
                {'pointer': '/snapshot/parts/dragonWings/fatigueMm', 'label': '翼疲劳',
                 'renderer': 'bar', 'unit': 'mm', 'range': [0, 100], 'precision': 1, 'order': 1},
                {'pointer': '/snapshot/parts/dragonWings/folded', 'label': '收翼',
                 'renderer': 'badge', 'order': 2},
                {'pointer': '/snapshot/parts/dragonWings/sensations', 'label': '翼部感受',
                 'renderer': 'tree', 'order': 3},
                {'pointer': '/snapshot/simulatedSeconds', 'label': '仿真秒',
                 'renderer': 'number', 'order': 4},
                {'pointer': '/pendingActionIds', 'label': '待结算动作',
                 'renderer': 'list', 'order': 5},
            ],
        }
        write_json_file(wing_care, page_v1)
        # 非交互：结构与求值
        rc, out, err, _dur = cli_rc('page', 'wing-care', '--instance', 'inst-a', '--body', 'main', '--json')
        assert rc == 0, f'rc {rc}: {err[:200]}'
        data = json.loads(out)
        pointers = [it['pointer'] for it in data['items']]
        assert pointers[0].endswith('fatigueMm'), pointers
        pending = next(it for it in data['items'] if it['pointer'] == '/pendingActionIds')
        assert pending['found'] is True and pending['value'] == ['act-water-1'], pending
        ev['jsonEval'] = {'items': len(data['items']), 'pendingActions': pending['value']}
        # 同一个活动 TUI 会话完成全部 PTY 验证：v1 基线 → 写 v2 → 按 r → 同会话断言
        p = spawn_tui()
        enter_inst_a_main_pages(p)
        text = p.text()
        ev['tuiNavHasPage'] = '翼部护理' in text
        assert ev['tuiNavHasPage'], f'TUI 导航缺自定义页: {text[-400:]}'
        # 打开 wing-care 页：v1 值与存档一致（单位 mm、翼疲劳在仿真秒前、翼部感受可见）
        press_until(p, 'DOWN', r'❯\s*翼部护理', max_presses=8)
        mark = p.mark()
        p.send_keys(['ENTER'])
        p.expect(r'翼疲劳', timeout=8, since=mark)
        frame = p.last_frame()
        ev['tuiValues'] = {k: (k in frame) for k in ('仿真秒', '收翼', '翼部感受')}
        ev['tuiValues']['fatigue42'] = bool(re.search(r'42\.\d', frame))
        assert all(ev['tuiValues'].values()), f'v1 页值缺失: {frame[-400:]}'
        v1_idx_sim = frame.find('仿真秒')
        v1_idx_fatigue = frame.find('翼疲劳')
        ev['v1OrderBaseline'] = 0 < v1_idx_fatigue < v1_idx_sim
        assert ev['v1OrderBaseline'], f'v1 顺序基线异常 fatigue@{v1_idx_fatigue} sim@{v1_idx_sim}'
        assert 'mmHg' not in frame and re.search(r'42\.\d\s*mm\b', frame), \
            f'v1 单位基线应为 mm: {frame[-300:]}'
        ev['v1UnitBaseline'] = True
        # 写 v2（unit mmHg / order 换位 / 翼部感受 visible:false），活动 TUI 内按 r
        page_v2 = json.loads(json.dumps(page_v1))
        page_v2['items'][0]['unit'] = 'mmHg'
        page_v2['items'][0]['order'] = 9          # 仿真秒 order 4 → 翼疲劳排其后
        page_v2['items'][2]['visible'] = False    # 翼部感受 TUI 隐藏
        write_json_file(wing_care, page_v2)
        mark = p.mark()
        p.send_keys(list('r'))
        # 按帧同步：r 触发的新帧内必须出现 mmHg（v1 帧绝无此串，不可能误匹配旧帧）
        p.expect(r'mmHg', timeout=6, since=mark)
        frame = p.last_frame()
        ev['rRefreshUnit'] = 'mmHg' in frame
        assert ev['rRefreshUnit'], f'r 后单位未生效: {frame[-300:]}'
        v2_idx_sim = frame.find('仿真秒')
        v2_idx_fatigue = frame.find('翼疲劳')
        ev['rRefreshOrder'] = 0 < v2_idx_sim < v2_idx_fatigue
        assert ev['rRefreshOrder'], f'r 后顺序未换位 sim@{v2_idx_sim} fatigue@{v2_idx_fatigue}'
        ev['rRefreshHidden'] = '翼部感受' not in frame
        assert ev['rRefreshHidden'], 'r 后 visible:false 未隐藏'
        ev['rRefreshSameSession'] = True
        # 再按 r 回到 v1 亦可：写回 v1 按 r 验证双向重读（防单向缓存假象）
        write_json_file(wing_care, page_v1)
        mark = p.mark()
        p.send_keys(list('r'))
        p.expect(r'翼部感受', timeout=6, since=mark)  # v2 帧无此标签，必为 v1 重读后的新帧
        frame = p.last_frame()
        ev['rRefreshRoundtrip'] = 'mmHg' not in frame and '翼部感受' in frame
        assert ev['rRefreshRoundtrip'], f'r 双向重读失败: {frame[-300:]}'
        p.send_keys(['CTRL_C'])
        rc1, _d1 = p.wait_exit(timeout=12)
        assert rc1 == 130
        # 非交互语义核验（v2 重写后进行，与 PTY 段独立）
        write_json_file(wing_care, page_v2)
        rc, out, err, _dur = cli_rc('page', 'wing-care', '--instance', 'inst-a', '--body', 'main')
        assert rc == 0
        ev['unitApplied'] = 'mmHg' in out
        assert 'mmHg' in out, f'unit 改动未生效: {out[-300:]}'
        idx_sim = out.find('仿真秒')
        idx_fatigue = out.find('翼疲劳')
        ev['orderApplied'] = 0 < idx_sim < idx_fatigue
        assert ev['orderApplied'], f'order 未生效 sim@{idx_sim} fatigue@{idx_fatigue}'
        data2 = json.loads(cli_rc('page', 'wing-care', '--instance', 'inst-a', '--body', 'main', '--json')[1])
        sens = next(it for it in data2['items'] if it['pointer'].endswith('sensations'))
        ev['visibleStillEvaluated'] = sens['found'] is True and sens.get('visible') is False
        assert ev['visibleStillEvaluated'], 'visible:false 条目应照常求值输出'
        ev['detail'] = '手写 wing-care.json 生效；活动 TUI 内按 r 重读 unit/order/visible 全部生效（双向），零代码改动'
        return ev
    runner.check('T12', '扩展场景 1：手写 pages/wing-care.json 零改代码生效', t12)

    # ---------- C17 求值三态（0/false/null 命中，缺失/非法分列） ----------
    def c17():
        tri = os.path.join(pages_dir, 'tri.json')
        write_json_file(tri, {
            'title': '三态',
            'items': [
                {'pointer': '/snapshot/parts/heart/zero', 'label': '零值'},
                {'pointer': '/snapshot/parts/heart/nil', 'label': '空值'},
                {'pointer': '/snapshot/parts/dragonWings/folded', 'label': '假值'},
                {'pointer': '/snapshot/parts/nope/field', 'label': '缺失'},
                {'pointer': '/bad~2escape', 'label': '非法'},
            ],
        })
        rc, out, err, _dur = cli_rc('page', 'tri', '--instance', 'inst-a', '--body', 'main', '--json')
        assert rc == 0, f'rc {rc}: {err[:300]}'
        data = json.loads(out)
        items = {it['label']: it for it in data['items']}
        assert items['零值']['found'] is True and items['零值']['value'] == 0, items['零值']
        assert items['空值']['found'] is True and items['空值']['value'] is None, items['空值']
        assert items['假值']['found'] is True and items['假值']['value'] is False, items['假值']
        assert items['缺失']['found'] is False and 'value' not in items['缺失'], items['缺失']
        assert items['非法']['found'] is False and 'error' in items['非法'], items['非法']
        assert data.get('itemErrors'), '非法条目应进 itemErrors（保存严格校验之外的加载标注）'
        return {'detail': '0/null/false 命中保真，缺失/非法严格分列',
                'states': {k: v['found'] for k, v in items.items()}, 'exitCode': rc}
    runner.check('C17', '求值三态保真（0/false/null vs 缺失/非法）', c17)

    # ---------- C18 存档目录校验和基线比对（后置在收尾） ----------

    # ---------- G01 Web 并发门：web profile 在场/离场读取逐字节一致 ----------
    def g01():
        ev = {}

        def capture(tag):
            outputs = {}
            for argv in (
                ('overview', '--instance', 'inst-a', '--body', 'main'),
                ('overview', '--instance', 'inst-a', '--body', 'main', '--json'),
                ('list', 'instances', '--json'),
            ):
                rc, out, err, dur = cli(*argv)
                outputs[' '.join(argv)] = {
                    'rc': rc, 'stdoutSha256': sha256_bytes(out), 'stdoutLen': len(out),
                    'stderrSha256': sha256_bytes(err),
                }
            return outputs
        # 态一：web 离场（未启动）
        absent = capture('absent')
        # 启动真实 web profile（日志容器内临时存在，验后即删，不导出）
        weblog = os.path.join(workdir, 'web-output.log')
        with open(weblog, 'wb') as fh:
            web_proc = subprocess.Popen(
                ['dsh', 'web', '--no-open'], env=env,
                stdin=subprocess.DEVNULL, stdout=fh, stderr=subprocess.STDOUT)
        booted = False
        start = time.monotonic()
        while time.monotonic() - start < 25:
            if web_proc.poll() is not None:
                break
            try:
                with open(weblog, 'rb') as fh:
                    if b'http://127.0.0.1' in fh.read():
                        booted = True
                        break
            except OSError:
                pass
            time.sleep(0.2)
        assert booted and web_proc.poll() is None, 'web profile 未在 25s 内启动（关键宿主能力）'
        ev['webBooted'] = True
        try:
            present = capture('present')
            # web 在场时 body profile 可再并行运行一次（并发共存证据）
            rc, out, err, dur = cli('list', 'bodies', '--instance', 'inst-a', '--json')
            ev['concurrentRun'] = {'rc': rc, 'parsedBodies': len(json.loads(out)) if rc == 0 else None}
            assert rc == 0, 'web 在场时 dsh body 无法运行'
        finally:
            web_proc.terminate()
            try:
                web_proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                web_proc.kill()
                web_proc.wait()
            # Web 日志不导出：容器内删除
            try:
                os.unlink(weblog)
            except OSError:
                pass
        absent2 = capture('absent2')
        diffs_present = []
        diffs_absent = []
        for key in absent:
            if absent[key] != present[key]:
                diffs_present.append(key)
            if absent[key] != absent2[key]:
                diffs_absent.append(key)
        ev['presentVsAbsent'] = {'byteIdentical': not diffs_present, 'diffs': diffs_present}
        ev['absentTwiceIdentical'] = {'byteIdentical': not diffs_absent, 'diffs': diffs_absent}
        assert not diffs_present, f'web 在场/离场输出不一致: {diffs_present}'
        assert not diffs_absent, f'离场两测基线不一致（确定性破坏）: {diffs_absent}'
        ev['detail'] = 'web 在场/离场两态三条命令 stdout 逐字节一致，web 在场时并发运行成功'
        return ev
    runner.check('G01', 'Web 并发门：在场/离场读取逐字节一致', g01, critical=True)

    # ---------- C18 存档目录全程校验和零改动 ----------
    def c18():
        checksums_after = tree_checksums(area)
        diffs = []
        for rel, before in checksums_before.items():
            after = checksums_after.get(rel)
            if after != before:
                diffs.append({'file': rel, 'before': before, 'after': after})
        extra = sorted(set(checksums_after) - set(checksums_before))
        missing = sorted(set(checksums_before) - set(checksums_after))
        assert not diffs and not extra and not missing, \
            f'存档树被改动: diffs={diffs[:3]} extra={extra[:3]} missing={missing[:3]}'
        return {'detail': f'{len(checksums_before)} 个存档文件（含 bodies.json）字节+mtime 全程零改动',
                'filesChecked': len(checksums_before)}
    runner.check('C18', '存档目录全程校验和零改动（只读边界）', c18)

    # ---------- 收尾：汇总输出 ----------
    for session in tui_sessions:
        session.close()

    passed = sum(1 for r in R if r['status'] == 'pass')
    failed = sum(1 for r in R if r['status'] == 'fail')
    blocked = sum(1 for r in R if r['status'] == 'blocked')
    summary = {
        'schema': 'dsh-body-cli-e2e-results/1',
        'workdir': workdir,
        'totals': {'pass': passed, 'fail': failed, 'blocked': blocked, 'count': len(R)},
        'checks': R,
    }
    with open(args.results, 'w', encoding='utf-8') as fh:
        json.dump(summary, fh, ensure_ascii=False, indent=1)
        fh.write('\n')
    print(f'== 汇总: pass {passed} / fail {failed} / blocked {blocked}（共 {len(R)}）==', flush=True)
    return 0 if failed == 0 else 1


if __name__ == '__main__':
    sys.exit(main())
