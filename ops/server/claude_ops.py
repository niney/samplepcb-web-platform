#!/usr/bin/python3 -I
"""사용자가 허락한 작업만 앱 계정으로 실행하는 도구 — 정본 docs/SERVER_ACCESS.md §9 · §10. 설치 ops/server/claude-ops-setup.sh

하나씩 승인(§9)
  claude  : ssh sp-prod 'sudo -n claude-ops request …' < 스크립트   → 요청 번호(아무것도 실행하지 않는다)
  사용자  : sudo claude-approve <번호>                              → 내용을 보고 y 로 승인
  claude  : ssh sp-prod 'sudo -n claude-ops run <번호>'             → 승인된 그 내용을 한 번만 실행
몇 시간 열어 두기(§10)
  사용자  : sudo claude-open 4h                                     → 그동안은 승인을 기다리지 않는다. 시간이 지나면 닫힌다
  claude  : ssh sp-prod 'sudo -n claude-ops do …' < 스크립트        → 바로 한 번 실행. 중요한 일은 사용자에게 여쭌 뒤 --asked 로

네 갈래로 불린다(첫 인자는 root 소유 래퍼가 정한다 — 부르는 쪽이 고를 수 없다):
  client   /usr/local/sbin/claude-ops      claude 가 sudo 로. 요청 · 실행 · 기록 보기
  approve  /usr/local/sbin/claude-approve  사용자가 sudo 로. claude 에게는 sudo 권한이 없다
  open     /usr/local/sbin/claude-open     사용자가 sudo 로. claude 에게는 sudo 권한이 없다
  job      systemd 단위 claude-ops-<번호>  실제 실행. 접속이 끊겨도 끝까지 돈다

지키는 것
  · 실행은 늘 앱 계정으로 — root 로 도는 것은 이 도구의 정해진 일(백업 · 정해진 서비스 재시작)뿐이다
  · 승인은 그 내용에 묶인다 — 요청은 root 만 쓰는 곳에 두고, 승인 · 실행 때 해시를 다시 견준다
  · 눈에 보이지 않는 글자(제어 · 폭 없는 글자 · 방향 바꿈)가 든 요청은 받지 않는다 — 본 것과 도는 것이 같아야 한다
  · 여쭙지 않은 실행은 맛집 폴더만 고치고, 읽기 계정이 못 보는 것은 똑같이 못 본다(fence)
  · 로그인 설정은 여쭌 실행도 고치지 못한다. 없던 것을 새로 만들면 막지는 못하고 그 실행을 실패로 남겨 알린다
  · 열어 둔 시간은 실행 단위가 시작할 때 다시 본다 — 걸어 두었다가 닫힌 뒤에 돌리지 못한다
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
OPEN = '/run/claude-ops-open.json'  # 열어 둔 시간 — /run 이라 서버가 다시 켜지면 닫힌다
DENY = '/etc/claude-access/deny.list'  # 읽기 계정이 못 보게 막아 둔 곳(claude-access-refresh 가 적는다)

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
# 열어 둔 동안에도 먼저 설명하고 여쭐 일(§10) — 빠뜨린 것을 잡아 주는 그물이다. 돌려 쓰면 못 잡으니 막는 것은 fence() 가 한다.
REST = r'''(?:\\\n|"[^"\n]*"|'[^'\n]*'|[^\n;|&"']){0,600}?'''  # 같은 명령의 나머지(역슬래시로 이은 줄까지, 따옴표 안의 ; & 는 지나간다)
GAP = r'(?:\\\n|[ \t])+'  # 낱말 사이(다음 명령으로 넘어가지 않는다)
MUST_ASK = tuple((label, re.compile(pattern, re.M)) for label, pattern in (
    ('지우기', r'\b(?:rm|rmdir|unlink|truncate|rimraf)(?:Sync)?\b|\bshred\b|\s--?delete\b'),
    ('DB 고치기', r'(?i:\b(?:UPDATE\s+(?:OR\s+\w+\s+)?\S+\s+(?:(?:AS\s+)?\w+\s+)?SET|INSERT\s+(?:\w+\s+){0,2}INTO|REPLACE\s+INTO|DELETE\s+FROM|VACUUM(?!\s+INTO)'
                  r'|(?:DROP|ALTER|CREATE|TRUNCATE|RENAME)\s+(?:UNIQUE\s+)?(?:TABLE|INDEX|VIEW|TRIGGER|DATABASE|USER))\b)'
                  r'|\$executeRaw|\.(?:update|delete|create|upsert)(?:Many\w*\(|\(\s*\{)|\bprisma\s+(?:migrate(?!\s+status\b)|db)\b'
                  r'|\bsqlite3\b[^\n]*\.(?:restore|read|import|load)\b|\|\s*sqlite3\b'
                  r'|\b(?:db:(?!generate\b)|(?:load|unload|backfill|link|fix|seed|import|match|sync|rebuild|geocode|collect|read|migrate):)\w'),
    ('코드 바꾸기', rf'\bgit\b{REST}\s(?:pull|merge|reset|checkout|switch|restore|stash(?!\s+(?:list|show))|rebase|clean|commit|push|apply|am|cherry-pick|revert|rm|mv|gc)(?![\w-])'),
    ('파일 옮기기 · 덮어쓰기', rf'\b(?:mv|dd|rsync|tee|unzip)\b|>\||\b(?:sed|perl)\b{REST}\s(?:-\w*i|--in-place)|\bcp\b(?!{REST}\s(?:-\w*n\w*|--no-clobber)(?!\S))'
                               r'|\btar\s+(?:-?\w*x|--extract|--get)|\b(?:writeFile|appendFile|copyFile|rename|createWriteStream)(?:Sync)?\('),
    ('프로세스 멈추기', rf'\bpm2\b{REST}\s(?:delete|del|kill|stop|startup|unstartup|install|uninstall|set|unset|update|flush)\b|\bkill\b(?!\s+-0\b)|\b(?:pkill|killall)\b'),
    ('권한 바꾸기', r'\b(?:chmod|chown|chgrp|setfacl)\b'),
    ('밖으로 보내기', rf'\b(?:sendmail|scp|sftp|nc|ncat|telnet)\b|(?<![\w./-])ssh\s|\bmailx?\s+-'
                      rf'|\bcurl\b{REST}\s(?:-\w*[dFT]|-\w*X\s*(?!\s|GET\b|HEAD\b)|--request[ =](?!GET\b|HEAD\b)|--(?:data|form|upload-file|json))'
                      rf'|\bwget\b{REST}\s--(?:post|method|body)|\bmethod:\s*[\'"](?!GET|HEAD)|\bpublish\b'),
    ('내용이 보이지 않는 실행', r'\beval\b|\|\s*(?:sudo\s+(?:-\S+\s+)*)?(?:/\S*/)?(?:ba|da|z)?sh\b|(?:\b(?:ba|da|z)?sh|\bsource|(?:^|\s)\.)\s+<\(|\bbase64\s+(?:-d|--decode)|\b(?:npx|dlx)\b'
                                # 셸 스크립트 파일 — 읽기만 하는 명령이 아니면
                                r'|^(?![ \t]*(?:cat|head|tail|less|grep|wc|ls|diff|stat|sed\s+-n|(?:ba)?sh\s+-n|git\s+(?:log|diff|show))\b)[^\n]*[\w}"]\.sh\b'
                                r'''|\b(?:node|tsx|python3?)\s+(?!--check\b)(?:-\S+\s+)*["']?[\w./~\$"{}-]+\.(?:[cm]?[jt]s|py)\b'''
                                rf'|\bsqlite3\b{REST}(?<!<)<(?![<(])'
                                # 이름만 보고 알 수 있는 것(빌드 · 검사 · 상태 보기)이 아닌 pnpm 명령 — probe · check · verify 가운데는 DB 를 고치거나 메시지를 보내는 것도 있다
                                rf'|\bpnpm\b(?:{GAP}(?:(?:-C|-F|--dir|--filter)[ =]\S+|-(?!C\s|F\s|-dir\s|-filter\s)\S+|run))*'
                                rf'{GAP}(?!(?:run|build|test|lint|typecheck|ls|list|why|fetch|db:generate|status:[\w-]+|check:(?:meal-stories|common-meals|common-meal-values))(?![\w:-])'
                                rf'|(?:install|i)(?:{GAP}-\S+)*[ \t]*(?:$|[;|&>)]|\d>)|exec{GAP}(?:tsc|eslint|prisma{GAP}(?:generate|validate|migrate{GAP}status))\b)[A-Za-z][\w:-]*'),
))
LOGS = ('/var/log/nginx', '/var/lib/php/sessions')  # 앱 계정은 읽지만 읽기 계정은 못 보는 것 — 로그인 토큰이 섞인다(가린 것은 sp-logs)
# 로그인할 때 저절로 도는 것 · 로그인을 허락하는 것 — 열어 둔 동안의 실행이 고치면 닫힌 뒤에도 들어올 길이 남는다.
LOGIN = ('.ssh', '.bashrc', '.profile', '.bash_profile', '.bash_login', '.bash_logout', '.bash_aliases', '.zshrc', '.zshenv', '.zprofile', '.zlogin', '.gitconfig',
         '.config/systemd', '.config/environment.d')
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
    """요청 번호 · 상태 변경을 한 번에 하나씩. 누가 쥐고 멈춰 있어도 한없이 기다리지 않는다."""

    def __init__(self, seconds=10):
        self.seconds = seconds

    def __enter__(self):
        self.f = open(STATE + '/lock', 'w')
        until = time.monotonic() + self.seconds
        while True:
            try:
                fcntl.flock(self.f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return self
            except BlockingIOError:
                if time.monotonic() > until:
                    self.f.close()
                    raise Refused('다른 claude-ops 명령이 끝나지 않고 있습니다 — 잠시 뒤에 다시 해 주세요(sudo pgrep -af claude_ops.py 로 볼 수 있습니다)') from None
                time.sleep(0.1)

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
    numbers = sorted((int(name) for name in os.listdir(JOBS) if name.isdigit() and os.path.exists(f'{JOBS}/{name}/meta.json')), reverse=True)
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


def one_line(text, limit, ask):
    text = text.strip()
    if text == '' or len(text) > limit or '\n' in text or '\t' in text:
        raise Refused(f'{ask} {limit}자 안의 한 줄로 적어 주세요')
    check_text(text, '제목 · 답')
    return text


def take(options, cfg):
    """칸과 표준입력을 검사해 (적어 둘 것, 내용)을 돌려준다."""
    title = one_line(options.get('--title', ''), 100, '--title 에 무엇을 하는지')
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
    return {'title': title, 'kind': kind, 'backup': backup, 'restart': restart, 'atomic': atomic}, text


def add_job(fields, text, **more):
    """번호를 붙여 저장한다 — Lock 안에서 부른다."""
    number = max((int(name) for name in os.listdir(JOBS) if name.isdigit()), default=0) + 1
    raw = text.encode('utf-8')
    job = {'id': number, **fields, 'sha256': hashlib.sha256(raw).hexdigest(), 'state': 'pending', 'requested_at': now(), 'approved_at': None, 'approved_by': None,
           'approved_until': None, 'started_at': None, 'finished_at': None, 'result': None, **more}
    # 다 쓴 뒤에 제 이름을 붙인다 — 디스크가 차서 반만 만들어진 요청이 남지 않게.
    draft = JOBS + '/.new'
    shutil.rmtree(draft, ignore_errors=True)
    os.mkdir(draft, 0o700)
    with open(draft + '/script', 'wb') as f:
        f.write(raw)
    with open(draft + '/meta.json', 'w', encoding='utf-8') as f:
        json.dump(job, f, ensure_ascii=False, indent=1)
        f.flush()
        os.fsync(f.fileno())
    os.rename(draft, job_dir(number))
    return job


def job_line(job):
    return f"#{job['id']} {job['kind']} sha={job['sha256'][:12]} 백업={','.join(job['backup']) or '-'} 재시작={','.join(job['restart']) or '-'} {job['title']}"


def cmd_request(args, cfg):
    fields, text = take(parse_options(args, ['--title', '--kind', '--backup', '--restart']), cfg)
    with Lock():
        jobs = [settle(job, cfg) for job in all_jobs()]
        if sum(job['state'] == 'pending' for job in jobs) >= MAX_PENDING:
            raise Refused('승인을 기다리는 요청이 너무 많습니다 — 먼저 정리해 주세요')
        job = add_job(fields, text)
    log(f'요청 {job_line(job)}')
    print(f"{job['id']}번으로 요청했습니다 — 아직 아무것도 실행하지 않았습니다.")
    print(f"서버에서 승인: sudo claude-approve {job['id']}")


# ── 승인(사용자) ────────────────────────────────────────────────────────────────────────────

def show(job, out=sys.stdout, color=False):
    bold, warn, dim, end = ('\033[1m', '\033[33m', '\033[2m', '\033[0m') if color else ('', '', '', '')
    text = read_script(job)
    lines = text.rstrip('\n').split('\n')
    print(f"\n{bold}#{job['id']}  {job['title']}{end}", file=out)
    print(f"  종류      {('SQL (중간에 실패하면 모두 되돌림)' if job['atomic'] else 'SQL') if job['kind'] == 'sql' else '셸 스크립트 (앱 계정으로 실행 · 첫 오류에서 멈춤)'}", file=out)
    print(f"  실행 전   {'표 백업 — ' + ', '.join(job['backup']) if job['backup'] else '백업 없음'}", file=out)
    print(f"  성공하면  {'재시작 — ' + ', '.join(job['restart']) if job['restart'] else '재시작 없음'}", file=out)
    print(f"  요청      {when(job['requested_at'])} · {len(lines)}줄{'' if job.get('window') is None else ' · 열어 두신 동안 ' + how(job)}\n", file=out)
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


# ── 열어 두기 ───────────────────────────────────────────────────────────────────────────────

def read_window():
    """마지막으로 연 기록(닫혔거나 시간이 지난 것도) — 연 적이 없으면 None."""
    try:
        with open(OPEN, encoding='utf-8') as f:
            return json.load(f)
    except FileNotFoundError:
        return None


def write_window(window):
    with open(OPEN + '.new', 'w', encoding='utf-8') as f:
        json.dump(window, f, ensure_ascii=False, indent=1)
    os.replace(OPEN + '.new', OPEN)


def is_open(window):
    return window is not None and window['closed_at'] is None and now() < window['until']


def window_line(window):
    if is_open(window):
        hours, minutes = divmod((window['until'] - now() + 59) // 60, 60)
        left = ' '.join(f'{count}{unit}' for count, unit in ((hours, '시간'), (minutes, '분')) if count)
        return f"열려 있습니다 — {when(window['until'])} 까지({left} 남음)"
    if window is None:
        return '닫혀 있습니다'
    return f"닫혀 있습니다 — {when(window['closed_at'] or window['until'])} 에 {'닫았습니다' if window['closed_at'] else '시간이 지나 닫혔습니다'}"


def login_state(cfg):
    """로그인 설정 파일 → 해시. 연 뒤에 바뀌었는지 견준다(~/.ssh/known_hosts 는 접속할 때마다 늘어나 뺀다)."""
    home = pwd.getpwnam(cfg['app_user']).pw_dir
    state = {}
    known = (f'{home}/.ssh/known_hosts', f'{home}/.ssh/known_hosts.old')
    for name in LOGIN:
        path = f'{home}/{name}'
        # 앱 계정이 만든 것을 root 로 읽는다 — 링크는 따라가지 않고 어디를 가리키는지만 적는다.
        inside = [] if os.path.islink(path) else [f'{top}/{file}' for top, folders, files in os.walk(path) for file in folders + files]
        for file in [path, *inside]:
            name = ascii('~' + file[len(home):])[1:-1]  # 이름에 든 이상한 글자가 터미널을 움직이지 못하게
            if file in known:
                continue
            if os.path.islink(file):
                state[name] = ascii(os.readlink(file))
            elif os.path.isfile(file):
                with open(file, 'rb') as f:
                    state[name] = hashlib.sha256(f.read(1024 ** 2)).hexdigest()
    return state


def login_changes(before, cfg):
    after = login_state(cfg)
    return sorted(name for name in before.keys() | after.keys() if before.get(name) != after.get(name))


def warn_login(window, cfg):
    changed = login_changes(window['login'], cfg)
    if changed:
        log(f"로그인 설정이 바뀜: {', '.join(changed)}")
        print(f"\n⚠ {when(window['opened_at'])} 에 연 뒤로 로그인 설정이 바뀌었습니다: {', '.join(changed)}")
        print('  직접 바꾸신 것이 아니면 그 파일을 확인해 주세요 — 닫힌 뒤에도 들어올 길이 될 수 있습니다.')


def how(job):
    """누구의 허락으로 도는가."""
    if job.get('window') is None:
        return f"승인 {job['approved_by'] or '—'}"
    return '바로 실행' if job['asked'] is None else f"여쭙고 실행 「{job['asked']}」"


def cmd_open(args, cfg):
    """사용자 — 여는 시간을 정하고, 지금 상태와 그동안 실행한 것을 보고, 먼저 닫는다."""
    who = os.environ.get('SUDO_USER') or 'root'
    if who == cfg['claude_user']:
        raise Refused('여는 것은 사용자가 합니다')
    usage = f"여는 법: sudo claude-open 4h   (30m · 2h 처럼 적습니다. {cfg['open_max_hours']}시간까지)"
    if args == ['--close']:
        close_window(who, cfg)
        return
    if args:
        match = re.fullmatch(r'([0-9]{1,3})(h|m|시간|분)', args[0]) if len(args) == 1 else None
        seconds = 0 if match is None else int(match[1]) * (3600 if match[2] in ('h', '시간') else 60)
        if not 0 < seconds <= cfg['open_max_hours'] * 3600:
            raise Refused(usage)
        if not (sys.stdin.isatty() and sys.stdout.isatty()):
            raise Refused('터미널에서 직접 실행해 주세요')
        with Lock():
            window = read_window()
            if is_open(window):
                window['until'] = now() + seconds
            else:
                if window is not None:
                    warn_login(window, cfg)
                window = {'opened_at': now(), 'until': now() + seconds, 'by': who, 'closed_at': None, 'login': login_state(cfg)}
            write_window(window)
        log(f"열음 until={when(window['until'])} by={who}")
        print(f"{when(window['until'])} 까지 열었습니다 — 그동안 Claude 는 승인을 기다리지 않고 {cfg['app_user']} 계정으로 일을 실행합니다.")
        print('  지우기 · DB 고치기 · samplepcb 변경 · 설정 변경 · 밖으로 보내기는 먼저 설명하고 여쭌 뒤에 합니다.')
        print('  실행한 것 보기: sudo claude-open      먼저 닫기: sudo claude-open --close')
        return
    window = read_window()
    print(window_line(window))
    if window is not None:
        with Lock():
            done = [settle(job, cfg) for job in all_jobs() if job.get('window') == window['opened_at']]
        print(f"\n{when(window['opened_at'])} 부터 실행한 것{' — 없음' if not done else ''}")
        for job in reversed(done):
            print(f"  #{job['id']}  {when(job['started_at'])}  {STATES[job['state']]}  {how(job)}  {job['title']}")
        if done:
            print('  내용 보기: sudo claude-ops show <번호>      출력 보기: sudo claude-ops log <번호>')
        warn_login(window, cfg)
    print('\n먼저 닫기: sudo claude-open --close' if is_open(window) else f'\n{usage}')


def close_window(who, cfg):
    window = read_window()
    if not is_open(window):
        print(window_line(window))
        return
    window.update(closed_at=now())
    write_window(window)  # 먼저 닫는다 — 잠금을 기다리지 않는다
    log(f'닫음 by={who}')
    print('닫았습니다 — 이제 승인하신 요청만 실행됩니다.', flush=True)
    with Lock():
        busy = [job for job in (settle(job, cfg) for job in all_jobs()) if job['state'] == 'running']
    for job in busy:
        print(f"{job['id']}번은 실행 중이라 끝까지 돕니다. 지금 멈추려면: sudo systemctl stop {unit_of(job)}")
    warn_login(window, cfg)


def cmd_close(_args, cfg):
    """claude 도 닫을 수 있다 — 일을 마치면 남은 시간을 열어 두지 않는다."""
    close_window(cfg['claude_user'], cfg)


def cmd_status(_args, _cfg):
    window = read_window()
    print(window_line(window))
    print('일을 마치면: claude-ops close' if is_open(window) else '여는 것은 사용자가 서버에서: sudo claude-open 4h')


def need_open():
    window = read_window()
    if not is_open(window):
        raise Refused(f'{window_line(window)}. 여는 것은 사용자가 서버에서: sudo claude-open 4h (한 번만 할 일이면 request 로 올려 승인을 받습니다)')
    return window


def must_ask(fields, text, cfg):
    """먼저 여쭐 까닭 — (줄 번호, 까닭, 그 줄)."""
    found = []
    if fields['kind'] == 'sql':
        found.append((None, 'DB 고치기', f"SQL — {', '.join(fields['backup'])}"))
    elif fields['backup']:
        found.append((None, 'samplepcb DB', f"표 백업 — {', '.join(fields['backup'])}"))
    # 멈춘 맛집을 다시 켜는 것은 바로 한다 — 그 밖의 서비스는 samplepcb 의 것이다.
    found += [(None, '서비스 재시작', name) for name in fields['restart'] if name != f"pm2-{cfg['app_user']}"]
    if fields['kind'] == 'sh':
        lines = text.split('\n')
        code = re.sub(r'(?m)^[ \t]*#.*$', '', text)  # 설명 줄은 뺀다(줄 번호는 그대로)
        hits = {}
        for label, pattern in MUST_ASK:
            for match in pattern.finditer(code):
                hits.setdefault(code.count('\n', 0, match.end() - 1) + 1, label)
        found += [(number, hits[number], lines[number - 1].strip()) for number in sorted(hits)]
    return found


def cmd_do(args, cfg):
    """열어 둔 동안 — 승인을 기다리지 않고 바로 한 번 실행한다."""
    need_open()
    options = parse_options(args, ['--title', '--kind', '--backup', '--restart', '--asked'])
    asked = one_line(options['--asked'], 200, '--asked 에 사용자의 답을 그대로') if '--asked' in options else None
    fields, text = take(options, cfg)
    reasons = [] if asked is not None else must_ask(fields, text, cfg)
    if reasons:
        shown = '\n'.join(f"  {'' if number is None else str(number) + '줄':>5}  {label} — {line[:160]}" for number, label, line in reasons[:30])
        raise Refused(f"먼저 사용자에게 설명하고 여쭐 일이 {len(reasons)}곳 있어 실행하지 않았습니다.\n{shown}\n"
                      '무엇을 왜 하는지 · 실행할 명령 그대로 · 잘못되면 생길 일 · 되돌리는 방법을 적어 여쭙고, 답을 받은 뒤 --asked \'사용자의 답\' 을 붙여 다시 부르세요.')
    with Lock():
        window = need_open()
        refuse_busy([settle(job, cfg) for job in all_jobs()])
        job = add_job(fields, text, state='running', started_at=now(), approved_at=now(), approved_by=window['by'], window=window['opened_at'], asked=asked)
    log(f"바로 실행 {job_line(job)}{'' if asked is None else f' 답={asked}'}")
    print(f"#{job['id']} {how(job)} — {job['title']}", flush=True)
    launch(job, cfg)


# ── 실행 ────────────────────────────────────────────────────────────────────────────────────

def refuse_busy(jobs):
    busy = [job for job in jobs if job['state'] == 'running']
    if busy:
        raise Refused(f"{busy[0]['id']}번이 실행 중입니다 — 끝난 뒤에 실행해 주세요")


def cmd_run(args, cfg):
    if len(args) != 1:
        raise Refused('쓰는 법: claude-ops run <번호>')
    number = job_id(args[0])
    with Lock():
        refuse_busy([settle(job, cfg) for job in all_jobs()])
        job = read_job(number)
        if job['state'] == 'pending':
            raise Refused(f'{number}번은 아직 승인되지 않았습니다 — 서버에서 sudo claude-approve {number}')
        if job['state'] != 'approved':
            raise Refused(f"{number}번은 「{STATES[job['state']]}」 상태라 실행할 수 없습니다")
        read_script(job)
        job.update(state='running', started_at=now())
        write_job(job)
    log(f"실행 #{number} sha={job['sha256'][:12]}")
    launch(job, cfg)


def fence(job, cfg):
    """열어 둔 동안의 실행에 systemd 가 치는 울타리(그 실행에만 걸린다) — 고치지 못할 곳 · 보지도 못할 곳."""
    if job.get('window') is None:
        return []
    home = pwd.getpwnam(cfg['app_user']).pw_dir
    login = {f'{home}/{name}' for name in LOGIN}
    session = '/run/user'  # 사용자의 systemd 에 일을 맡기면 울타리 밖에서 돈다
    if job['asked'] is not None:
        return ['-p', path_list('ReadOnlyPaths', login), '-p', path_list('InaccessiblePaths', {session})]
    free = [f'{home}/{name}' for name in cfg['free']]  # 맛집 폴더와 그 도구가 쓰는 폴더
    shut = {f'{home}/.ssh', *cfg['secret_files'], *LOGS, session}
    if os.path.exists(DENY):
        with open(DENY, encoding='utf-8', errors='replace') as f:
            shut.update(line for line in f.read().split('\n') if line != '')
    hide = {path for path in shut if not any(path == place or path.startswith(place + '/') for place in free)}
    # 서버 전체를 읽기만 하게 두고 맛집 것만 연다 — 앱 홈에 새 파일(.bash_profile 등)을 만들지도 못한다.
    # ProtectSystem=strict 는 /home 을 빼놓으므로 앱 홈은 따로 적는다.
    return ['-p', 'ProtectSystem=strict', '-p', path_list('ReadWritePaths', {*free, '/tmp', '/var/tmp', STATE, RUN}),
            '-p', path_list('ReadOnlyPaths', ({home} | login | set(cfg['secret_files'])) - hide), '-p', path_list('InaccessiblePaths', hide)]


def path_list(name, paths):
    # 링크는 뺀다 — systemd 는 링크가 가리키는 곳을 막아 엉뚱한 곳이 닫힌다.
    return f"{name}={' '.join(cnf_value('-' + path) for path in sorted(paths) if not os.path.islink(path))}"


def launch(job, cfg):
    number = job['id']
    os.makedirs(RUN, exist_ok=True)  # 울타리 안에서는 /run 에 만들 수 없다
    output = job_dir(number) + '/output.log'
    started = subprocess.run(
        ['/usr/bin/systemd-run', f'--unit={unit_of(job)}', '--collect', '--quiet', '--service-type=exec', '-p', f"RuntimeMaxSec={cfg['run_minutes'] * 60}",
         '-p', f'StandardOutput=append:{output}', '-p', f'StandardError=append:{output}', '-p', 'UMask=0002', '-p', 'Nice=5', *fence(job, cfg),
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
    # 경로에 나오는 말(samplepcb 등)과 같은 값은 두고 — 가리면 기록을 읽을 수 없고 오히려 그 값이 드러난다.
    return sorted((value for value in found if len(value) >= 6 and value not in cfg['repo']), key=len, reverse=True)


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
        print(f"#{job['id']:<4} {STATES[job['state']]:<6} {when(job['requested_at'])}  {how(job)}  {job['title']}")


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


def as_app(cfg, command, extra=None, **more):
    user, groups = app_user(cfg)
    env = {'HOME': user.pw_dir, 'USER': user.pw_name, 'LOGNAME': user.pw_name, 'SHELL': '/bin/bash', 'LANG': 'C.UTF-8', 'PATH': cfg['app_path'],
           'CI': '1', 'GIT_TERMINAL_PROMPT': '0', 'NEEDRESTART_MODE': 'l', **(extra or {})}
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
            # 여쭙지 않은 실행은 있는 파일에 > 로 덮어쓰지 못한다(-C)
            fenced = job.get('window') is not None and job['asked'] is None
            # 울타리 안에서는 맛집 폴더와 pnpm 저장소가 다른 마운트라 pnpm 이 저장소를 새로 만들려 한다 — 자리를 알려 준다(링크 대신 복사한다)
            extra = {'npm_config_store_dir': user.pw_dir + '/.local/share/pnpm/store'} if fenced else None
            code = as_app(cfg, ['/bin/bash', '--noprofile', '--norc', '-euo', 'pipefail', *(['-C'] if fenced else []), script], extra, stdin=subprocess.DEVNULL)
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
    window = read_window()
    late = now() - job['started_at'] > 30 or (job.get('window') is not None and (not is_open(window) or window['opened_at'] != job['window']))

    def stopped(*_):
        raise Refused(f"중단됨 — 사람이 멈췄거나 {cfg['run_minutes']}분을 넘겼거나 서버가 내려갔습니다")

    signal.signal(signal.SIGTERM, stopped)
    login = login_state(cfg)
    try:
        if late:
            raise Refused('실행하지 않음 — 시작이 늦어져 그 사이 허락한 시간이 지났습니다')
        good, result = run_job(job, cfg)
    except Refused as error:
        good, result = False, str(error)
    except Exception as error:  # pylint: disable=broad-except
        good, result = False, f'{type(error).__name__}: {error}'
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    changed = login_changes(login, cfg) if job.get('window') is not None else []
    if changed:
        good, result = False, f"⚠ 로그인 설정이 바뀌었습니다: {', '.join(changed)}{'' if result is None else ' · ' + result}"
    sys.stdout.flush()
    with Lock(300):
        job = read_job(number)
        job.update(state='done' if good else 'failed', finished_at=now(), result=result)
        write_job(job)
    log(f"{'완료' if good else '실패'} #{number}{'' if result is None else ' ' + result}")


USAGE = """쓰는 법
  claude-ops request --title '무엇을 하는지' [--kind sh|sql] [--backup 표,표] [--restart 서비스,서비스] < 내용
  claude-ops run <번호>       승인된 요청을 한 번 실행하고 끝날 때까지 보여 준다
  claude-ops log <번호>       실행 기록(접속이 끊겼을 때 이어 보기)
  claude-ops show <번호> · list · cancel <번호>
열어 둔 동안(사용자가 sudo claude-open 4h)
  claude-ops status           열려 있는지
  claude-ops do --title '무엇을 하는지' [--asked '사용자의 답'] [--kind sh|sql] [--backup 표,표] [--restart 서비스,서비스] < 내용
                              승인을 기다리지 않고 바로 한 번 실행한다. 지우기 · DB 고치기 · samplepcb 변경 · 설정과 권한 · 밖으로 보내기는
                              먼저 설명하고 여쭌 뒤 --asked 로
  claude-ops close            일을 마치면 닫는다"""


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
        elif role == 'open':
            cmd_open(args, cfg)
        elif role == 'job':
            cmd_job(args, cfg)
        elif role == 'client':
            commands = {'request': cmd_request, 'run': cmd_run, 'log': cmd_log, 'show': cmd_show, 'list': cmd_list, 'cancel': cmd_cancel,
                        'status': cmd_status, 'do': cmd_do, 'close': cmd_close}
            if not args or args[0] not in commands:
                raise Refused(USAGE)
            commands[args[0]](args[1:], cfg)
        else:
            raise Refused('claude-ops · claude-approve · claude-open 으로 불러 주세요')
    except Refused as error:
        print(str(error), file=sys.stderr)
        return 1
    except BrokenPipeError:
        os.dup2(os.open(os.devnull, os.O_WRONLY), sys.stdout.fileno())
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
