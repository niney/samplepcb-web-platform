#!/usr/bin/python3 -I
"""승인된 작업만 실행하는 도구 — 정본 docs/SERVER_ACCESS.md 「승인하면 실행」. 설치 ops/server/claude-ops-setup.sh

  claude  : ssh sp-prod 'sudo -n claude-ops request …' < 스크립트   → 요청 번호(아무것도 실행하지 않는다)
  사용자  : sudo claude-approve <번호>                              → 내용을 보고 y 로 승인
  claude  : ssh sp-prod 'sudo -n claude-ops run <번호>'             → 승인된 그 내용을 한 번만 실행

세 갈래로 불린다(첫 인자는 root 소유 래퍼가 정한다 — 부르는 쪽이 고를 수 없다):
  client   /usr/local/sbin/claude-ops      claude 가 sudo 로. 요청 · 실행 · 기록 보기
  approve  /usr/local/sbin/claude-approve  사용자가 sudo 로. claude 에게는 sudo 권한이 없다
  job      systemd 단위 claude-ops-<번호>  실제 실행. 접속이 끊겨도 끝까지 돈다

지키는 것
  · 실행은 늘 앱 계정으로 — root 로 도는 것은 이 도구의 정해진 일(백업 · 정해진 서비스 재시작)뿐이다
  · 승인은 그 내용에 묶인다 — 요청은 root 만 쓰는 곳에 두고, 승인 · 실행 때 해시를 다시 견준다
  · 눈에 보이지 않는 글자(제어 · 폭 없는 글자 · 방향 바꿈)가 든 요청은 받지 않는다 — 본 것과 도는 것이 같아야 한다
"""
import fcntl
import grp
import gzip
import hashlib
import json
import os
import pwd
import re
import shutil
import signal
import subprocess
import sys
import time
import unicodedata
from datetime import datetime
from urllib.parse import unquote, urlsplit

CONFIG = '/etc/claude-access/ops.json'
STATE = '/var/lib/claude-ops'
JOBS = STATE + '/jobs'
RUN = '/run/claude-ops'
LIB = '/usr/local/lib/claude-ops/claude_ops.py'

MAX_BYTES = 64 * 1024
MAX_LINES = 600
MAX_LINE = 1000
MAX_PENDING = 20
MIN_FREE = 3 * 1024 ** 3
# mysql 클라이언트의 셸 · 파일 명령 — SQL 요청은 SQL 만 담는다.
SQL_CLIENT = re.compile(r'\\[!.]|^\s*(system|source|tee|pager|edit|delimiter)\b', re.I | re.M)
# 고치는 표 — 백업 목록에 다 있는지 본다. 표의 모양을 바꾸는 문장은 트랜잭션으로 되돌아가지 않는다.
SQL_TARGET = re.compile(
    r'\b(?:UPDATE|INSERT(?:\s+IGNORE)?\s+INTO|REPLACE\s+INTO|DELETE\s+FROM|(?:ALTER|DROP|TRUNCATE|RENAME)\s+TABLE(?:\s+IF\s+EXISTS)?|TRUNCATE)\s+(?:LOW_PRIORITY\s+|IGNORE\s+)?`?(\w+)', re.I)
SQL_DDL = re.compile(r'\b(?:ALTER|CREATE|DROP|RENAME|TRUNCATE|GRANT|REVOKE)\b', re.I)
RISKY = re.compile(
    r'\brm\s+-\w*[rf]|\bDROP\b|\bTRUNCATE\b|\bDELETE\b|\breset\b|--force\b|\bsudo\b|\bcurl\b|\bwget\b|\bchmod\b|\bchown\b|\.env\b|secret', re.I)
SECRET_KEY = re.compile(r'SECRET|PASS|TOKEN|KEY|PRIVATE|CREDENTIAL|_PW\b|DATABASE_URL', re.I)


class Refused(Exception):
    """사용자에게 그대로 보일 거절 사유."""


def load_config():
    with open(CONFIG, encoding='utf-8') as f:
        return json.load(f)


def log(message):
    subprocess.run(['/usr/bin/logger', '-t', 'claude-ops', '-p', 'authpriv.notice', '--', message], check=False)


def now():
    return int(time.time())


def when(ts):
    return '—' if ts is None else datetime.fromtimestamp(ts).strftime('%m-%d %H:%M:%S')


class Lock:
    """요청 번호 · 상태 변경을 한 번에 하나씩."""

    def __enter__(self):
        self.f = open(STATE + '/lock', 'w')
        fcntl.flock(self.f, fcntl.LOCK_EX)
        return self

    def __exit__(self, *_):
        self.f.close()


# ── 저장 ────────────────────────────────────────────────────────────────────────────────────

def job_id(text):
    if not re.fullmatch(r'\d{1,6}', text or ''):
        raise Refused('요청 번호를 숫자로 적어 주세요')
    return int(text)


def job_dir(number):
    return f'{JOBS}/{number:06d}'


def read_job(number):
    try:
        with open(job_dir(number) + '/meta.json', encoding='utf-8') as f:
            return json.load(f)
    except FileNotFoundError:
        raise Refused(f'{number}번 요청이 없습니다') from None


def write_job(job):
    path = job_dir(job['id']) + '/meta.json'
    with open(path + '.new', 'w', encoding='utf-8') as f:
        json.dump(job, f, ensure_ascii=False, indent=1)
        f.flush()
        os.fsync(f.fileno())
    os.replace(path + '.new', path)


def read_script(job):
    """요청 때 받은 그대로인지 확인하고 돌려준다."""
    with open(job_dir(job['id']) + '/script', 'rb') as f:
        data = f.read()
    if hashlib.sha256(data).hexdigest() != job['sha256']:
        raise Refused(f"{job['id']}번의 내용이 요청 때와 다릅니다 — 실행하지 않습니다")
    return data.decode('utf-8')


def all_jobs():
    numbers = sorted((int(name) for name in os.listdir(JOBS) if name.isdigit()), reverse=True)
    return [read_job(number) for number in numbers]


def unit_of(job):
    return f"claude-ops-{job['id']}"


def settle(job, cfg):
    """시간이 지난 요청 · 끊긴 실행을 지금 상태로 고친다."""
    if job['state'] == 'pending' and now() - job['requested_at'] > cfg['pending_hours'] * 3600:
        job['state'] = 'expired'
    elif job['state'] == 'approved' and now() > job['approved_until']:
        job['state'] = 'expired'
    elif job['state'] == 'running' and now() - job['started_at'] > 5:
        alive = subprocess.run(['/usr/bin/systemctl', 'is-active', '--quiet', unit_of(job)], check=False).returncode == 0
        if not alive:
            fresh = read_job(job['id'])
            if fresh['state'] != 'running':
                return fresh
            job.update(state='failed', finished_at=now(), result='중단됨 — 시간 초과나 서버 재부팅으로 끝까지 돌지 못했습니다')
    else:
        return job
    if job['state'] in ('expired', 'failed'):
        write_job(job)
    return job


STATES = {'pending': '승인 대기', 'approved': '승인됨', 'running': '실행 중', 'done': '완료', 'failed': '실패',
          'expired': '기한 지남', 'rejected': '거절됨', 'canceled': '취소됨'}


# ── 요청 ────────────────────────────────────────────────────────────────────────────────────

def check_text(text, what):
    for char in text:
        kind = unicodedata.category(char)
        if char in '\n\t' or char == ' ':
            continue
        if kind in ('Cc', 'Cf', 'Co', 'Cs', 'Cn', 'Zl', 'Zp', 'Zs'):
            raise Refused(f'{what}에 눈에 보이지 않는 글자가 있습니다(U+{ord(char):04X}) — 본 것과 도는 것이 달라질 수 있어 받지 않습니다')


def name_list(value, pattern, what):
    names = [name for name in (value or '').split(',') if name != '']
    for name in names:
        if not re.fullmatch(pattern, name):
            raise Refused(f'{what} 이름이 이상합니다')
    return list(dict.fromkeys(names))


def parse_options(args, allowed):
    options = {}
    index = 0
    while index < len(args):
        key = args[index]
        if key not in allowed or index + 1 >= len(args) or key in options:
            raise Refused(f"쓸 수 있는 칸: {' · '.join(allowed)} (칸마다 값 하나)")
        options[key] = args[index + 1]
        index += 2
    return options


def cmd_request(args, cfg):
    options = parse_options(args, ['--title', '--kind', '--backup', '--restart'])
    title = options.get('--title', '').strip()
    if title == '' or len(title) > 100 or '\n' in title or '\t' in title:
        raise Refused('--title 에 무엇을 하는지 100자 안의 한 줄로 적어 주세요')
    check_text(title, '제목')
    kind = options.get('--kind', 'sh')
    if kind not in ('sh', 'sql'):
        raise Refused('--kind 는 sh 또는 sql 입니다')
    backup = name_list(options.get('--backup'), r'[A-Za-z0-9_]{1,64}', '백업할 표')
    restart = name_list(options.get('--restart'), r'[a-z0-9-]{1,40}', '서비스')
    unknown = [name for name in restart if name not in cfg['services']]
    if unknown:
        raise Refused(f"재시작할 수 있는 서비스: {' · '.join(cfg['services'])}")
    data = sys.stdin.buffer.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise Refused(f'내용이 너무 깁니다({MAX_BYTES // 1024}KB 까지)')
    try:
        text = data.decode('utf-8')
    except UnicodeDecodeError:
        raise Refused('내용이 UTF-8 글자가 아닙니다') from None
    if text.strip() == '':
        raise Refused('실행할 내용을 표준입력으로 주세요')
    if not text.endswith('\n'):
        text += '\n'
    check_text(text, '내용')
    lines = text.split('\n')
    if len(lines) > MAX_LINES or max(len(line) for line in lines) > MAX_LINE:
        raise Refused(f'사람이 읽고 승인할 수 있는 길이로 줄여 주세요({MAX_LINES}줄 · 한 줄 {MAX_LINE}자까지)')
    if kind == 'sql':
        if not backup:
            raise Refused('DB 를 고치는 요청은 --backup 에 바꿀 표를 적어야 합니다(실행 직전에 백업합니다)')
        if SQL_CLIENT.search(text):
            raise Refused('SQL 만 적어 주세요 — mysql 클라이언트의 명령(\\! · source …)은 받지 않습니다')
        if not re.search(r';\s*$', text):
            raise Refused('마지막 문장을 ; 로 끝내 주세요')
    atomic = True
    if backup:
        engines = tables_of(cfg)
        missing = [name for name in backup if name not in engines]
        if missing:
            raise Refused(f"DB 에 없는 표입니다: {', '.join(missing)}")
        if kind == 'sql':
            left = sorted({name for name in SQL_TARGET.findall(text) if name in engines and name not in backup})
            if left:
                raise Refused(f"고치는 표가 --backup 에 없습니다: {', '.join(left)}")
            atomic = SQL_DDL.search(text) is None and all(engines[name].lower() == 'innodb' for name in backup)

    with Lock():
        jobs = [settle(job, cfg) for job in all_jobs()]
        if sum(job['state'] == 'pending' for job in jobs) >= MAX_PENDING:
            raise Refused('승인을 기다리는 요청이 너무 많습니다 — 먼저 정리해 주세요')
        number = max((job['id'] for job in jobs), default=0) + 1
        os.mkdir(job_dir(number), 0o700)
        raw = text.encode('utf-8')
        with open(job_dir(number) + '/script', 'wb') as f:
            f.write(raw)
        job = {'id': number, 'title': title, 'kind': kind, 'backup': backup, 'restart': restart, 'atomic': atomic, 'sha256': hashlib.sha256(raw).hexdigest(),
               'state': 'pending', 'requested_at': now(), 'approved_at': None, 'approved_by': None, 'approved_until': None,
               'started_at': None, 'finished_at': None, 'result': None}
        write_job(job)
    log(f"요청 #{number} {kind} sha={job['sha256'][:12]} 백업={','.join(backup) or '-'} 재시작={','.join(restart) or '-'} {title}")
    print(f'{number}번으로 요청했습니다 — 아직 아무것도 실행하지 않았습니다.')
    print(f'서버에서 승인: sudo claude-approve {number}')


# ── 승인(사용자) ────────────────────────────────────────────────────────────────────────────

def show(job, out=sys.stdout, color=False):
    bold, warn, dim, end = ('\033[1m', '\033[33m', '\033[2m', '\033[0m') if color else ('', '', '', '')
    text = read_script(job)
    lines = text.rstrip('\n').split('\n')
    print(f"\n{bold}#{job['id']}  {job['title']}{end}", file=out)
    print(f"  종류      {('SQL (중간에 실패하면 모두 되돌림)' if job['atomic'] else 'SQL') if job['kind'] == 'sql' else '셸 스크립트 (앱 계정으로 실행 · 첫 오류에서 멈춤)'}", file=out)
    print(f"  실행 전   {'표 백업 — ' + ', '.join(job['backup']) if job['backup'] else '백업 없음'}", file=out)
    print(f"  성공하면  {'재시작 — ' + ', '.join(job['restart']) if job['restart'] else '재시작 없음'}", file=out)
    print(f"  요청      {when(job['requested_at'])} · {len(lines)}줄\n", file=out)
    if job['kind'] == 'sql' and not job['atomic']:
        print(f'  {warn}⚠ 중간에 실패하면 앞에서 바뀐 것이 남습니다 — 되돌리려면 위 백업을 써야 합니다{end}\n', file=out)
    risky = 0
    for index, line in enumerate(lines, 1):
        flagged = RISKY.search(line) is not None
        risky += flagged
        mark = f'{warn}⚠{end}' if flagged else ' '
        print(f'{dim}{index:4d}{end} {mark} {warn if flagged else ""}{line}{end if flagged else ""}', file=out)
    print(file=out)
    if risky:
        print(f'  {warn}⚠ 지우기 · 비밀값 · 외부 내려받기처럼 눈여겨볼 줄이 {risky}개 있습니다{end}\n', file=out)


def cmd_approve(args, cfg):
    who = os.environ.get('SUDO_USER') or 'root'
    if who == cfg['claude_user']:
        raise Refused('승인은 사용자가 합니다')
    if not (sys.stdin.isatty() and sys.stdout.isatty()):
        raise Refused('터미널에서 직접 실행해 주세요')
    reject = args[:1] == ['--reject']
    rest = args[1:] if reject else args
    with Lock():
        jobs = [settle(job, cfg) for job in all_jobs()]
    if not rest and not reject:
        waiting = [job for job in jobs if job['state'] == 'pending']
        print('승인을 기다리는 요청이 없습니다.' if not waiting else '승인을 기다리는 요청')
        for job in reversed(waiting):
            print(f"  #{job['id']}  {when(job['requested_at'])}  {job['title']}")
        if waiting:
            print('\n보고 승인: sudo claude-approve <번호>   거절: sudo claude-approve --reject <번호>')
        return
    if len(rest) != 1:
        raise Refused('쓰는 법: sudo claude-approve [번호] · sudo claude-approve --reject <번호>')
    number = job_id(rest[0])
    job = settle(read_job(number), cfg)
    if job['state'] != 'pending' and not (reject and job['state'] == 'approved'):
        raise Refused(f"{number}번은 「{STATES[job['state']]}」 상태입니다")
    if reject:
        answer = 'y'
    else:
        show(job, color=True)
        try:
            answer = input(f"이 내용을 한 번 실행하도록 승인할까요? (승인 뒤 {cfg['approve_minutes']}분 안에만 실행) [y/N] ").strip().lower()
        except (EOFError, KeyboardInterrupt):
            print()
            answer = ''
    if answer not in ('y', 'yes'):
        print('승인하지 않았습니다.')
        return
    with Lock():
        job = settle(read_job(number), cfg)
        if job['state'] not in (('pending', 'approved') if reject else ('pending',)):
            raise Refused(f"그 사이 「{STATES[job['state']]}」 상태로 바뀌었습니다")
        read_script(job)
        if reject:
            job['state'] = 'rejected'
        else:
            job.update(state='approved', approved_at=now(), approved_by=who, approved_until=now() + cfg['approve_minutes'] * 60)
        write_job(job)
    log(f"{'거절' if reject else '승인'} #{number} sha={job['sha256'][:12]} by={who}")
    print(f'{number}번을 거절했습니다.' if reject else f"{number}번을 승인했습니다 — {when(job['approved_until'])} 까지 한 번 실행할 수 있습니다.")


# ── 실행 ────────────────────────────────────────────────────────────────────────────────────

def cmd_run(args, cfg):
    if len(args) != 1:
        raise Refused('쓰는 법: claude-ops run <번호>')
    number = job_id(args[0])
    with Lock():
        busy = [job for job in (settle(job, cfg) for job in all_jobs()) if job['state'] == 'running']
        if busy:
            raise Refused(f"{busy[0]['id']}번이 실행 중입니다 — 끝난 뒤에 실행해 주세요")
        job = read_job(number)
        if job['state'] == 'pending':
            raise Refused(f'{number}번은 아직 승인되지 않았습니다 — 서버에서 sudo claude-approve {number}')
        if job['state'] != 'approved':
            raise Refused(f"{number}번은 「{STATES[job['state']]}」 상태라 실행할 수 없습니다")
        read_script(job)
        job.update(state='running', started_at=now())
        write_job(job)
    log(f"실행 #{number} sha={job['sha256'][:12]}")
    output = job_dir(number) + '/output.log'
    started = subprocess.run(
        ['/usr/bin/systemd-run', f'--unit={unit_of(job)}', '--collect', '--quiet', '-p', f"RuntimeMaxSec={cfg['run_minutes'] * 60}",
         '-p', f'StandardOutput=append:{output}', '-p', f'StandardError=append:{output}', '-p', 'UMask=0002', '-p', 'Nice=5',
         '/usr/bin/python3', '-I', LIB, 'job', str(number)],
        check=False, capture_output=True, text=True)
    if started.returncode != 0:
        with Lock():
            job = read_job(number)
            job.update(state='failed', finished_at=now(), result='실행을 시작하지 못했습니다')
            write_job(job)
        raise Refused(f'실행을 시작하지 못했습니다: {started.stderr.strip()[:300]}')
    follow(number, cfg)


def secrets_of(cfg):
    """앱의 비밀값 — 실행 기록을 보여 줄 때 가린다."""
    found = set()
    for path in cfg['secret_files']:
        try:
            with open(path, encoding='utf-8', errors='replace') as f:
                for line in f:
                    match = (re.match(r'\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$', line)
                             or re.match(r'''\s*define\(\s*['"](\w+)['"]\s*,\s*['"](.*?)['"]\s*\)''', line))
                    if match is None or SECRET_KEY.search(match[1]) is None:
                        continue
                    value = match[2].strip('"\'')
                    found.add(value)
                    if '://' in value:
                        try:
                            password = urlsplit(value).password
                        except ValueError:
                            password = None
                        if password:
                            found.update((password, unquote(password)))
        except OSError:
            continue
    return sorted((value for value in found if len(value) >= 6), key=len, reverse=True)


def clean(text, secrets):
    for value in secrets:
        text = text.replace(value, '***')
    # 터미널을 움직이는 글자는 뺀다(색 · 커서).
    return re.sub(r'\x1b\[[0-9;?]*[A-Za-z]|[\x00-\x08\x0b-\x1f\x7f]', '', text)


def finish_line(job):
    took = '' if job['finished_at'] is None or job['started_at'] is None else f" · {job['finished_at'] - job['started_at']}초"
    return f"== #{job['id']} {STATES[job['state']]}{took}{'' if job['result'] is None else ' — ' + job['result']}"


def follow(number, cfg):
    secrets = secrets_of(cfg)
    path = job_dir(number) + '/output.log'
    offset, rest = 0, ''
    while True:
        job = settle(read_job(number), cfg)
        chunk = b''
        if os.path.exists(path):
            with open(path, 'rb') as f:
                f.seek(offset)
                chunk = f.read()
            offset += len(chunk)
        rest += chunk.decode('utf-8', errors='replace')
        whole, _, rest = rest.rpartition('\n')
        if whole != '':
            print(clean(whole, secrets), flush=True)
        if job['state'] != 'running' and chunk == b'':
            break
        time.sleep(1)
    if rest != '':
        print(clean(rest, secrets))
    print(finish_line(job))
    if job['state'] != 'done':
        sys.exit(1)


def cmd_log(args, cfg):
    if len(args) != 1:
        raise Refused('쓰는 법: claude-ops log <번호>')
    number = job_id(args[0])
    if read_job(number)['started_at'] is None:
        raise Refused(f'{number}번은 실행한 적이 없습니다')
    follow(number, cfg)


def cmd_show(args, cfg):
    if len(args) != 1:
        raise Refused('쓰는 법: claude-ops show <번호>')
    job = settle(read_job(job_id(args[0])), cfg)
    show(job)
    print(finish_line(job))


def cmd_list(_args, cfg):
    jobs = [settle(job, cfg) for job in all_jobs()[:20]]
    if not jobs:
        print('요청이 없습니다')
    for job in jobs:
        print(f"#{job['id']:<4} {STATES[job['state']]:<6} {when(job['requested_at'])}  승인 {job['approved_by'] or '—'}  {job['title']}")


def cmd_cancel(args, cfg):
    if len(args) != 1:
        raise Refused('쓰는 법: claude-ops cancel <번호>')
    with Lock():
        job = settle(read_job(job_id(args[0])), cfg)
        if job['state'] not in ('pending', 'approved'):
            raise Refused(f"{job['id']}번은 「{STATES[job['state']]}」 상태라 취소할 수 없습니다")
        job['state'] = 'canceled'
        write_job(job)
    log(f"취소 #{job['id']}")
    print(f"{job['id']}번을 취소했습니다")


# ── 단위 안에서(root) ───────────────────────────────────────────────────────────────────────

def database_of(cfg):
    """앱의 DATABASE_URL — root 가 아니라 앱의 DB 계정으로 붙는다."""
    with open(cfg['env_file'], encoding='utf-8') as f:
        for line in f:
            match = re.match(r'\s*DATABASE_URL\s*=\s*(.*?)\s*$', line)
            if match is not None:
                url = urlsplit(match[1].strip('"\''))
                name = url.path.lstrip('/')
                if name != cfg['db_name']:
                    raise Refused('앱의 DATABASE_URL 이 설정한 DB 와 다릅니다')
                return {'host': url.hostname or '127.0.0.1', 'port': url.port or 3306, 'user': unquote(url.username or ''), 'password': unquote(url.password or ''), 'db': name}
    raise Refused('앱의 DATABASE_URL 을 찾지 못했습니다')


def tables_of(cfg):
    """표 이름 → 저장 엔진."""
    out = subprocess.run(
        ['/usr/bin/mysql', '--no-defaults', '-N', '-B', '-e', f"SELECT TABLE_NAME, IFNULL(ENGINE,'') FROM information_schema.TABLES WHERE TABLE_SCHEMA='{cfg['db_name']}' AND TABLE_TYPE='BASE TABLE'"],
        check=False, capture_output=True, text=True, stdin=subprocess.DEVNULL)
    if out.returncode != 0:
        raise Refused('DB 의 표 목록을 읽지 못했습니다')
    return dict(line.split('\t', 1) for line in out.stdout.split('\n') if line != '')


def app_user(cfg):
    user = pwd.getpwnam(cfg['app_user'])
    groups = os.getgrouplist(user.pw_name, user.pw_gid)
    # sudo · adm 같은 그룹은 빼고 준다 — 파일을 다루는 데 필요한 것은 자기 그룹뿐이다.
    barred = set()
    for name in ('sudo', 'adm', 'lxd', 'docker', 'disk', 'shadow', 'root'):
        try:
            barred.add(grp.getgrnam(name).gr_gid)
        except KeyError:
            pass
    return user, [group for group in groups if group not in barred]


def as_app(cfg, command, **more):
    user, groups = app_user(cfg)
    env = {'HOME': user.pw_dir, 'USER': user.pw_name, 'LOGNAME': user.pw_name, 'SHELL': '/bin/bash', 'LANG': 'C.UTF-8', 'PATH': cfg['app_path'],
           'CI': '1', 'GIT_TERMINAL_PROMPT': '0', 'NEEDRESTART_MODE': 'l'}
    # no-new-privs — 앱 계정이 sudo 로 올라가지 못한다.
    return subprocess.run(['/usr/bin/setpriv', '--no-new-privs', *command], check=False, user=user.pw_uid, group=user.pw_gid, extra_groups=groups,
                          env=env, cwd=cfg['repo'], umask=0o002, **more).returncode


def private_file(path, text, user):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o400)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        f.write(text)
        os.fchown(f.fileno(), user.pw_uid, user.pw_gid)


def cnf_value(text):
    return '"' + text.replace('\\', '\\\\').replace('"', '\\"') + '"'


def back_up(job, cfg, cnf):
    if shutil.disk_usage(STATE).free < MIN_FREE:
        raise Refused('디스크 여유가 3GB 보다 적어 백업하지 않고 멈췄습니다')
    path = job_dir(job['id']) + '/backup.sql.gz'
    say(f"표 백업 — {', '.join(job['backup'])}")
    user, groups = app_user(cfg)
    with subprocess.Popen(['/usr/bin/mysqldump', f'--defaults-file={cnf}', '--single-transaction', '--no-tablespaces', '--default-character-set=utf8mb4', cfg['db_name'], *job['backup']],
                          stdout=subprocess.PIPE, stdin=subprocess.DEVNULL, user=user.pw_uid, group=user.pw_gid, extra_groups=groups, env={'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8'}, cwd='/') as dump:
        with gzip.open(path, 'wb', compresslevel=6) as out:
            shutil.copyfileobj(dump.stdout, out)
        code = dump.wait()
    os.chmod(path, 0o600)
    if code != 0:
        raise Refused('백업에 실패해 아무것도 실행하지 않았습니다')
    say(f'백업 끝 — {path} ({os.path.getsize(path) // 1024}KB)')


def say(text):
    print(f'-- {text}', flush=True)


def run_job(job, cfg):
    number = job['id']
    text = read_script(job)
    user, _ = app_user(cfg)
    os.makedirs(RUN, exist_ok=True)
    os.chmod(RUN, 0o711)  # 앱 계정이 자기 스크립트까지 지나가기만 한다
    script, cnf = f'{RUN}/{number}.{job["kind"]}', f'{RUN}/{number}.cnf'
    for name in os.listdir(RUN):  # 한 번에 하나만 돈다 — 남아 있으면 앞 실행이 강제로 끊긴 것이다
        os.unlink(f'{RUN}/{name}')
    try:
        if job['backup'] or job['kind'] == 'sql':
            db = database_of(cfg)
            private_file(cnf, '[client]\n' + ''.join(f'{key} = {cnf_value(str(db[key]))}\n' for key in ('host', 'port', 'user', 'password')), user)
        if job['backup']:
            back_up(job, cfg, cnf)
        say('실행')
        if job['kind'] == 'sql':
            private_file(script, f'START TRANSACTION;\n{text}COMMIT;\n', user)
            with open(script, 'rb') as source:
                code = as_app(cfg, ['/usr/bin/mysql', f'--defaults-file={cnf}', '--default-character-set=utf8mb4', '--show-warnings', '-vv', '--table', cfg['db_name']], stdin=source)
        else:
            private_file(script, text, user)
            code = as_app(cfg, ['/bin/bash', '--noprofile', '--norc', '-euo', 'pipefail', script], stdin=subprocess.DEVNULL)
        if code != 0:
            return False, f'종료 코드 {code}' + ('' if job['kind'] != 'sql' else ' — 바뀐 것은 되돌렸습니다' if job['atomic'] else ' — 앞에서 바뀐 것이 남아 있을 수 있습니다(백업 있음)') + ('. 서비스는 재시작하지 않았습니다' if job['restart'] else '')
        for service in job['restart']:
            say(f'재시작 — {service}')
            if subprocess.run(['/usr/bin/systemctl', 'restart', service], check=False).returncode != 0:
                return False, f'{service} 재시작 실패'
        if job['restart']:
            time.sleep(5)
            down = [service for service in job['restart'] if subprocess.run(['/usr/bin/systemctl', 'is-active', '--quiet', service], check=False).returncode != 0]
            if down:
                return False, f"재시작했지만 떠 있지 않습니다: {', '.join(down)}"
        return True, None
    finally:
        for path in (script, cnf):
            if os.path.exists(path):
                os.unlink(path)


def cmd_job(args, cfg):
    number = job_id(args[0] if len(args) == 1 else '')
    job = read_job(number)
    if job['state'] != 'running':
        raise Refused(f'{number}번은 실행할 차례가 아닙니다')

    def stopped(*_):
        raise Refused(f"중단됨 — {cfg['run_minutes']}분을 넘겼거나 서버가 내려갔습니다")

    signal.signal(signal.SIGTERM, stopped)
    try:
        good, result = run_job(job, cfg)
    except Refused as error:
        good, result = False, str(error)
    except Exception as error:  # pylint: disable=broad-except
        good, result = False, f'{type(error).__name__}: {error}'
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    sys.stdout.flush()
    with Lock():
        job = read_job(number)
        job.update(state='done' if good else 'failed', finished_at=now(), result=result)
        write_job(job)
    log(f"{'완료' if good else '실패'} #{number}{'' if result is None else ' ' + result}")


USAGE = """쓰는 법
  claude-ops request --title '무엇을 하는지' [--kind sh|sql] [--backup 표,표] [--restart 서비스,서비스] < 내용
  claude-ops run <번호>       승인된 요청을 한 번 실행하고 끝날 때까지 보여 준다
  claude-ops log <번호>       실행 기록(접속이 끊겼을 때 이어 보기)
  claude-ops show <번호> · list · cancel <번호>"""


def main():
    os.umask(0o077)
    role, args = (sys.argv[1] if len(sys.argv) > 1 else ''), sys.argv[2:]
    if os.geteuid() != 0:
        print('root 권한이 필요합니다(sudo)', file=sys.stderr)
        return 1
    try:
        cfg = load_config()
        if role == 'approve':
            cmd_approve(args, cfg)
        elif role == 'job':
            cmd_job(args, cfg)
        elif role == 'client':
            commands = {'request': cmd_request, 'run': cmd_run, 'log': cmd_log, 'show': cmd_show, 'list': cmd_list, 'cancel': cmd_cancel}
            if not args or args[0] not in commands:
                raise Refused(USAGE)
            commands[args[0]](args[1:], cfg)
        else:
            raise Refused('claude-ops · claude-approve 로 불러 주세요')
    except Refused as error:
        print(str(error), file=sys.stderr)
        return 1
    except BrokenPipeError:
        os.dup2(os.open(os.devnull, os.O_WRONLY), sys.stdout.fileno())
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
