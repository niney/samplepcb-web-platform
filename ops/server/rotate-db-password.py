#!/usr/bin/env python3
"""samplepcb DB 비밀번호 교체 — DB 계정 둘과 설정 파일 여섯을 한 번에 바꾼다(root 로 실행).

    sudo python3 -I rotate-db-password.py            확인만(아무것도 바꾸지 않는다)
    sudo python3 -I rotate-db-password.py --apply    바꾼다. 도중에 실패하면 원래대로 되돌린다
    sudo python3 -I rotate-db-password.py --apply --ask   새 비밀번호를 직접 입력한다(화면에 보이지 않는다)

- 새 비밀번호는 여기서 만들고(--ask 면 직접 입력) 화면에 보이지 않는다. 필요하면 설정 파일(dbconfig.php)에서 본다.
- 계정마다 다른 비밀번호를 준다(운영 samplepcb · 개발 samplepcb_dev).
- 함께 새어 나간 그누보드 암호화 키(G5_TOKEN_ENCRYPTION_KEY)도 바꾼다 — 로그인한 사람은 다시 로그인해야 한다.
- 이전 파일은 /root/db-password-<시각>/ 에 둔다(root 만 읽는다).
"""
import fcntl
import getpass
import os
import re
import secrets
import shutil
import signal
import string
import subprocess
import sys
import time
from urllib.parse import quote, unquote

ROOT = '/home/samplepcb'
LIVE, DEV = f'{ROOT}/samplepcb-web-platform', f'{ROOT}/samplepcb-web-platform-dev'
PHP, API = 'samplepcb-web/data/dbconfig.php', 'samplepcb-web-mono-app/apps/api'
FILES = [f'{base}/{name}' for base in (LIVE, DEV) for name in (PHP, f'{API}/.env', f'{API}/.env.migration')]
ACCOUNTS = ('samplepcb', 'samplepcb_dev')
NAMES = {'samplepcb': '운영', 'samplepcb_dev': '개발'}
SHORTEST = 12
SERVICES = ('sp-api', 'sp-api-dev')
SITE = os.environ.get('ROTATE_SITE', 'https://new.samplepcb.co.kr/shop/')  # DB 를 읽는 화면
HEALTH = ('http://127.0.0.1:3333/api/health', 'http://127.0.0.1:3334/api/health')
MOVED = f'{ROOT}/moved-from-web'
# 비밀번호가 더 적힌 곳을 찾을 때 건너뛰는 폴더(설치물 · 기록 · 자료)
SKIP = {'node_modules', '.git', '.venv', 'anaconda3', '.cache', '.npm', '.local', 'niney-life-pickr-v2', 'samplepcb-db-backups', 'dist'}
DEFINE = r'''(define\(\s*(['"]){name}\2\s*,\s*)(['"])((?:\\.|(?!\3).)*)\3'''
URL = re.compile(r'(mysql://)([^:/@\s"\']+):([^@\s"\']*)@(localhost|127\.0\.0\.1)\b')


class Stop(Exception):
    pass


def say(text):
    print(text, flush=True)


def sql(statement):
    """root 소켓 접속. 비밀번호가 프로세스 목록에 보이지 않게 표준 입력으로 준다."""
    done = subprocess.run(['mysql', '--no-defaults', '-N', '-B', '-r'], input=statement, capture_output=True, text=True, timeout=30)
    if done.returncode != 0:
        # 오류 글에 문장(비밀번호)이 섞이지 않게 오류 번호만 보인다.
        raise Stop(f"DB 명령이 실패했습니다: {re.sub(r' at line.*| near .*', '', done.stderr.strip(), flags=re.S)[:120]}")
    return [line.split('\t') for line in done.stdout.splitlines()]


def text_of(value):
    return "'" + value.replace('\\', '\\\\').replace("'", "''") + "'"


def can_login(user, password):
    """설정 파일이 쓰는 두 길(소켓 · TCP) 모두 접속되는가."""
    result = []
    for host in ('localhost', '127.0.0.1'):
        done = subprocess.run(['mysql', '--no-defaults', '-u', user, '-h', host, '-N', '-e', 'SELECT 1'],
                              env={**os.environ, 'MYSQL_PWD': password}, capture_output=True, text=True, timeout=30)
        result.append(done.returncode == 0)
    return result


def define(content, name):
    match = re.search(DEFINE.replace('{name}', name), content)
    return None if match is None else re.sub(r'\\(.)', r'\1', match[4])


def read(path):
    with open(path, encoding='utf-8', newline='') as f:
        return f.read()


def weak(password, others):
    """받지 않을 까닭. 괜찮으면 빈 글."""
    if not re.fullmatch(r'[!-~]+', password):
        return '영문 · 숫자 · 기호만 됩니다(한글 · 빈칸은 안 됩니다)'
    if len(password) < SHORTEST:
        return f'{SHORTEST}자 이상이어야 합니다'
    if sum(bool(re.search(kind, password)) for kind in (r'[a-z]', r'[A-Z]', r'[0-9]', r'[^A-Za-z0-9]')) < 3 and len(password) < 20:
        return '소문자 · 대문자 · 숫자 · 기호 가운데 세 가지를 섞거나 20자 이상으로 해 주세요'
    if any(other.lower() in password.lower() or password.lower() in other.lower() for other in others):
        return '지금 비밀번호나 다른 계정의 비밀번호와 같거나 그것을 포함합니다'
    return ''


def ask(old):
    """계정마다 새 비밀번호를 두 번 받는다."""
    if not sys.stdin.isatty():
        raise Stop('--ask 는 터미널에서 직접 실행하세요')
    chosen = {}
    say(f'\n새 비밀번호를 입력하세요. 화면에는 아무것도 보이지 않습니다({SHORTEST}자 이상, 그만두려면 Ctrl+C)')
    for user in ACCOUNTS:
        for _ in range(5):
            first = getpass.getpass(f'  {NAMES[user]} 계정({user}): ')
            problem = weak(first, [*old.values(), *chosen.values()])
            if not problem and getpass.getpass('  한 번 더: ') != first:
                problem = '두 번 입력한 것이 다릅니다'
            if not problem:
                chosen[user] = first
                break
            say(f'    {problem}')
        else:
            raise Stop('다섯 번 맞지 않아 그만둡니다')
    return chosen


def plan(chosen=None):
    """지금 값을 읽고 바꿀 내용을 만든다. 예상과 하나라도 다르면 멈춘다."""
    for path in FILES:
        if os.path.islink(path) or not os.path.isfile(path):
            raise Stop(f'파일이 없거나 링크입니다: {path}')
    hosts = {}
    for user, host, plugin, old_hash in sql(
            'SELECT User, Host, plugin, authentication_string FROM mysql.user WHERE User IN ('
            + ','.join(map(text_of, ACCOUNTS)) + ')'):
        if plugin not in ('mysql_native_password', '') or not re.fullmatch(r'\*[0-9A-F]{40}', old_hash):
            raise Stop(f'{user}@{host} 의 로그인 방식이 예상과 다릅니다({plugin})')
        hosts.setdefault(user, []).append((host, old_hash))
    if set(hosts) != set(ACCOUNTS):
        raise Stop(f'DB 계정이 예상과 다릅니다: {sorted(hosts)}')

    old = {}
    for path in (f'{LIVE}/{PHP}', f'{DEV}/{PHP}'):
        content = read(path)
        user, password = define(content, 'G5_MYSQL_USER'), define(content, 'G5_MYSQL_PASSWORD')
        if user not in ACCOUNTS or not password or user in old:
            raise Stop(f'계정이나 비밀번호를 읽지 못했습니다: {path}')
        old[user] = password
    # 막힌 접속 길이 원래 있었는지 알아 두고, 바꾼 뒤 같은지 본다.
    paths = {user: can_login(user, old[user]) for user in ACCOUNTS}
    for user in ACCOUNTS:
        if not any(paths[user]):
            raise Stop(f'{user} 의 지금 비밀번호로 접속되지 않습니다 — 파일과 DB 가 이미 다릅니다')

    letters = string.ascii_letters + string.digits  # 기호가 없어 URL · PHP 어디에 넣어도 그대로다
    new = chosen or {user: ''.join(secrets.choice(letters) for _ in range(32)) for user in ACCOUNTS}
    changed, counts = {}, {}
    for path in FILES:
        content = read(path)
        if path.endswith('.php'):
            user = define(content, 'G5_MYSQL_USER')
            for name, value in (('G5_MYSQL_PASSWORD', new[user].replace('\\', '\\\\').replace("'", "\\'")), ('G5_TOKEN_ENCRYPTION_KEY', secrets.token_hex(16))):
                content, n = re.subn(DEFINE.replace('{name}', name), lambda m, v=value: f"{m[1]}'{v}'", content)
                if n != 1:
                    raise Stop(f'{name} 을 {n}곳에서 찾았습니다: {path}')
            counts[path] = 1
        else:
            seen = []

            def swap(match):
                if match[2] not in ACCOUNTS:
                    return match[0]
                # 주석으로 남긴 옛 주소도 함께 바꾼다 — 옛 비밀번호를 남기지 않는다.
                if unquote(match[3]) != old[match[2]]:
                    raise Stop(f'{path} 의 {match[2]} 비밀번호가 지금 것과 다릅니다')
                seen.append(match[2])
                return f'{match[1]}{match[2]}:{quote(new[match[2]], safe="")}@{match[4]}'

            content = URL.sub(swap, content)
            if not seen:
                raise Stop(f'바꿀 DB 주소가 없습니다: {path}')
            counts[path] = len(seen)
        for password in old.values():
            if password in content or quote(password, safe='') in content:
                raise Stop(f'바꾼 뒤에도 옛 비밀번호가 남습니다: {path}')
        changed[path] = content
    return {'hosts': hosts, 'old': old, 'new': new, 'paths': paths, 'changed': changed, 'counts': counts}


def elsewhere(old):
    """옛 비밀번호가 더 적힌 파일(이름만). 1MB 넘는 파일은 보지 않는다."""
    needles = {form.encode() for value in old.values() for form in (value, quote(value, safe=''))}
    found = []
    for top in (ROOT, '/etc', '/root', '/var/spool/cron'):
        for folder, names, files in os.walk(top):
            names[:] = [n for n in names if n not in SKIP and not n.startswith('db-password-')]
            for name in files:
                path = os.path.join(folder, name)
                try:
                    if path in FILES or os.path.islink(path) or not os.path.isfile(path) or os.path.getsize(path) > 1 << 20:
                        continue
                    with open(path, 'rb') as f:
                        data = f.read()
                except OSError:
                    continue
                if any(needle in data for needle in needles):
                    found.append(path)
    return sorted(found)


def put(path, content, like):
    """주인 · 권한 · ACL 을 그대로 둔 채 한 번에 바꿔 끼운다. 웹 폴더의 임시 파일은 .php 로 끝나야 밖에서 막힌다."""
    folder, name = os.path.split(path)
    temporary = f'{folder}/.rotate-{secrets.token_hex(4)}-{name}'
    try:
        subprocess.run(['cp', '-a', '--', like, temporary], check=True)
        with open(temporary, 'r+', encoding='utf-8', newline='') as f:
            f.write(content)
            f.truncate()
            f.flush()
            os.fsync(f.fileno())
        os.utime(temporary)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def restart():
    subprocess.run(['systemctl', 'restart', *SERVICES], check=True, timeout=120)
    subprocess.run(['systemctl', 'reload', 'php8.4-fpm'], check=True, timeout=60)


def fetch(url):
    done = subprocess.run(['curl', '-sS', '-m', '15', '-w', '\n%{http_code}', url], capture_output=True, text=True, errors='replace')
    body, _, code = done.stdout.rpartition('\n')
    return code, body


def healthy():
    """서비스와 화면이 DB 까지 닿는가. 켜지는 동안을 30초까지 기다린다."""
    problem = ''
    for _ in range(15):
        problem = ''
        for service in SERVICES:
            if subprocess.run(['systemctl', 'is-active', '--quiet', service]).returncode != 0:
                problem = f'{service} 가 켜지지 않았습니다'
        for url in HEALTH:
            if fetch(url)[0] != '200':
                problem = f'{url} 이 응답하지 않습니다'
        code, body = fetch(SITE)
        if code != '200' or len(body) < 2000 or re.search(r'(MySQL|DB) ?(Host|Connect|연결)[^<]{0,40}(Error|오류)|Access denied for user', body, re.I):
            problem = f'{SITE} 화면이 정상이 아닙니다({code})'
        if not problem:
            return ''
        time.sleep(2)
    return problem


def alter(hosts, value_of):
    for user, rows in hosts.items():
        for host, old_hash in rows:
            sql(f'ALTER USER {text_of(user)}@{text_of(host)} IDENTIFIED BY {value_of(user, old_hash)};')


def check_files(work):
    """바꿔 끼운 파일에 적힌 값 그대로 접속해 본다."""
    for path in FILES:
        content = read(path)
        if path.endswith('.php'):
            pairs = {(define(content, 'G5_MYSQL_USER'), define(content, 'G5_MYSQL_PASSWORD'))}
        else:
            pairs = {(m[2], unquote(m[3])) for m in URL.finditer(content) if m[2] in ACCOUNTS}
        for user, password in pairs:
            if can_login(user, password) != work['paths'][user]:
                raise Stop(f'새 비밀번호로 접속되지 않습니다: {path}')
    for user in ACCOUNTS:
        if any(can_login(user, work['old'][user])):
            raise Stop(f'{user} 의 옛 비밀번호가 아직 통합니다')


def apply(work):
    keep = time.strftime('/root/db-password-%Y%m%d-%H%M%S-') + secrets.token_hex(2)
    os.mkdir(keep, 0o700)
    saved = {}
    for number, path in enumerate(FILES):
        saved[path] = f'{keep}/{number}-{"dev" if path.startswith(DEV + "/") else "live"}-{os.path.basename(path)}'
        subprocess.run(['cp', '-a', '--', path, saved[path]], check=True)
    say(f'[1/4] 이전 파일을 {keep} 에 두었습니다')
    # 여기부터는 도중에 끊기면 파일과 DB 가 어긋난다 — Ctrl+C 와 접속 끊김을 무시한다.
    for number in (signal.SIGINT, signal.SIGHUP, signal.SIGTERM):
        signal.signal(number, signal.SIG_IGN)
    try:
        alter(work['hosts'], lambda user, _: text_of(work['new'][user]))
        for path in FILES:
            put(path, work['changed'][path], path)
        say('[2/4] DB 계정과 설정 파일을 바꿨습니다')
        restart()
        say('[3/4] 서비스를 다시 켰습니다. 확인하는 중…')
        check_files(work)
        problem = healthy()
        if problem:
            raise Stop(problem)
    except BaseException as error:  # noqa: BLE001 - 무엇이든 되돌린다
        reason = str(error) if isinstance(error, Stop) else type(error).__name__
        say(f'실패: {reason}\n원래대로 되돌립니다')
        failed = []
        for name, step in (
                ('DB 계정', lambda: alter(work['hosts'], lambda _, old_hash: f"PASSWORD '{old_hash}'")),
                *((path, lambda p=path: put(p, read(saved[p]), saved[p])) for path in FILES),
                ('서비스', restart)):
            try:
                step()
            except BaseException:  # noqa: BLE001
                failed.append(name)
        if failed:
            say(f'⚠ 되돌리지 못한 것: {", ".join(failed)}\n   이전 파일은 {keep} 에 있습니다')
        else:
            say('되돌렸습니다: ' + (healthy() or '서비스와 화면이 전처럼 정상입니다'))
        raise Stop('비밀번호를 바꾸지 못했습니다') from None
    say('[4/4] 끝났습니다')
    say(f'  · 새 비밀번호로 접속되고 옛 비밀번호는 막힙니다. 두 사이트의 API 와 쇼핑몰 화면이 정상입니다\n'
        f'  · 새 비밀번호를 볼 곳: {LIVE}/{PHP}\n'
        f'  · 며칠 문제가 없으면 옛 비밀번호가 적힌 것을 지우세요:\n      sudo rm -r {keep} {MOVED}')


def main():
    options = set(sys.argv[1:])
    if options not in (set(), {'--apply'}, {'--apply', '--ask'}):
        raise Stop('사용: sudo python3 -I rotate-db-password.py [--apply [--ask]]')
    if os.geteuid() != 0:
        raise Stop('sudo 로 실행하세요')
    lock = open('/run/rotate-db-password.lock', 'w')  # noqa: SIM115 - 끝날 때까지 쥔다
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise Stop('이미 실행 중입니다') from None
    if shutil.disk_usage('/root').free < 100 << 20:
        raise Stop('디스크 여유가 부족합니다')
    work = plan()
    say('바꿀 것')
    for user, rows in work['hosts'].items():
        say(f"  DB 계정 {user} ({', '.join(host for host, _ in rows)})")
    for path in FILES:
        say(f'  {path.replace(ROOT + "/", "")} — DB 비밀번호 {work["counts"][path]}곳' + (' · 암호화 키' if path.endswith('.php') else ''))
    others = [path for path in elsewhere(work['old']) if not path.startswith(MOVED + '/')]
    if others:
        say('같은 비밀번호가 더 적힌 파일(바꾸지 않습니다)')
        for path in others:
            say(f'  {path}')
    problem = healthy()
    if problem:
        raise Stop(f'시작하기 전부터 정상이 아닙니다: {problem}')
    if not options:
        say('\n확인만 했습니다. 바꾸려면 끝에 --apply 를 붙이세요')
        return
    if '--ask' in options:
        try:
            work = plan(ask(work['old']))
        except (KeyboardInterrupt, EOFError):
            raise Stop('그만두었습니다. 바뀐 것은 없습니다') from None
    apply(work)


if __name__ == '__main__':
    try:
        main()
    except Stop as error:
        say(f'멈춤: {error}')
        sys.exit(1)
    except (OSError, subprocess.SubprocessError) as error:
        # 오류 글에 값이 섞이지 않게 종류만 보인다. 바꾸기 시작한 뒤의 오류는 apply 가 되돌리고 Stop 으로 끝낸다.
        say(f'멈춤: 예상하지 못한 오류({type(error).__name__})')
        sys.exit(1)
