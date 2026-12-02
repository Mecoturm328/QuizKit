#!/usr/bin/env python3
"""Deploy or update a Docker Compose project from a git repository. Stdlib only.

Copy this file and its JSON config onto the server — nothing else is needed.
On a machine with no deployment yet it creates one; on a machine that already
runs the project it updates it in place. When it finishes, the script and the
config you ran are moved into the deployment's tools directory (deploy/ unless
target.toolsDirectory says otherwise), ready for next time: copies left next to
the project or in its root by an earlier layout are removed once the ones in
deploy/ are in place.

The tool itself knows nothing about any particular project: what to clone, what
must already be running, what to back up, what to rebuild and how to start a
fresh deployment all come from the config, so the same file can drive another
deployment by shipping a different config.

What it will never do, whatever the config says:
  * run SQL, or anything but pg_dump/pg_restore -l against the database
  * stop, recreate or remove the database service
  * remove a volume, or run `docker compose down`
  * overwrite .env, the backups directory or the local data directories
  * delete the snapshot of a previous version
  * continue past a backup that is missing, empty or the wrong size

Progress is journalled outside the deployment directory, because an update
rewrites files inside it: an interrupted run is still recoverable afterwards.

    python3 deploy.py                        # first deployment: deploy.py + deploy.config.json in the parent directory
    python3 PROJECT/deploy/deploy.py         # afterwards: update in place, using deploy/deploy.config.json
    python3 PROJECT/deploy/deploy.py --dry-run       # show what would happen, change nothing
    python3 PROJECT/deploy/deploy.py --status        # report how the last run ended
    python3 PROJECT/deploy/deploy.py --project NAME  # the deployment used `docker compose -p NAME`

A first deployment stops after placing the files so the env file can be
checked (firstDeploy.envFile); running the same deploy.py again carries on
from there. Earlier releases called the files update.py / update.config.json:
those are still read, and removed once the new names are in place.
"""
import argparse
import codecs
import datetime as dt
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import select
import shutil
import subprocess
import sys
import time
import unicodedata
import urllib.parse

PROTOCOL = 2
# States a run can legitimately end in. Anything else means it was interrupted
# and the deployment may be half-switched, so the next run must say so.
FINAL_STATES = ('complete', 'deployed', 'rolled_back', 'prepared', 'failed_before_stop', 'awaiting_review')
CONTAINER_ID = re.compile(r'\A[0-9a-fA-F]{12,64}\Z')
SECRET_MODE = 0o600
# Never taken from the repository and never overwritten in the deployment.
ALWAYS_PROTECTED = ('.env', '.git', 'backups', 'node_modules', '.data', '.qa-data')
SCRIPT_NAME = 'deploy.py'
CONFIG_NAME = 'deploy.config.json'
# Names before the rename: their configs are still read, and copies under them
# are tidied away once the deployment has the new names.
LEGACY_SCRIPT_NAMES = ('update.py',)
LEGACY_CONFIG_NAMES = ('update.config.json',)
# Recognises a copy of this script, so tidying up only ever removes our own file.
SIGNATURE = 'Deploy or update a Docker Compose project from a git repository.'
# Left in the tools directory while a first deployment is unfinished. The
# journal says the same, but it lives under $HOME: a retry with sudo (HOME=/root)
# or a failed attempt that overwrote it would otherwise lose track.
PENDING_MARKER = '.first-deploy-pending'
# How to run this script again, as shown in messages; set from the real path in main().
HINT = 'python3 deploy.py'


class UpdateError(Exception):
    """A condition the operator must resolve; printed without a traceback."""


def ensure_utf8_output():
    """Python 3.6 under LANG=C (cron, a bare SSH session) writes ASCII and
    would crash on the first Chinese message; 3.7+ coerces the C locale itself."""
    import io
    for name in ('stdout', 'stderr'):
        stream = getattr(sys, name)
        encoding = (getattr(stream, 'encoding', '') or '').lower().replace('-', '')
        if encoding != 'utf8' and hasattr(stream, 'buffer'):
            setattr(sys, name, io.TextIOWrapper(stream.buffer, encoding='utf-8', errors='replace', line_buffering=True))


def say(message):
    print(message, flush=True)


def warn(message):
    print(message, file=sys.stderr, flush=True)


def stamp():
    return dt.datetime.now().strftime('%Y%m%d-%H%M%S')


def unused(path):
    """path, or path-2, path-3… — two runs in the same second must not collide."""
    candidate, number = path, 2
    while candidate.exists():
        candidate = path.with_name(f'{path.name}-{number}')
        number += 1
    return candidate


def redact(url):
    """Hide credentials embedded in a clone URL before it reaches any output."""
    try:
        parts = urllib.parse.urlsplit(url)
    except ValueError:
        return '(地址无法解析)'
    if '@' in parts.netloc:
        host = parts.netloc.rsplit('@', 1)[1]
        return urllib.parse.urlunsplit((parts.scheme, '***@' + host, parts.path, '', ''))
    return urllib.parse.urlunsplit((parts.scheme, parts.netloc, parts.path, '', ''))


def state_directory(target):
    """Journal and lock live outside the deployment, which the update rewrites."""
    base = os.environ.get('XDG_STATE_HOME') or os.path.join(Path.home(), '.local', 'state')
    digest = hashlib.sha256(str(target).encode('utf-8')).hexdigest()[:16]
    return Path(base) / 'compose-update' / digest


def write_private_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix('.tmp')
    with open(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, SECRET_MODE), 'w', encoding='utf-8') as handle:
        json.dump(value, handle, ensure_ascii=False, indent=2)
        handle.write('\n')
        handle.flush()
        os.fsync(handle.fileno())
    temporary.replace(path)
    # Sync the directory too: without this the rename itself can be lost on
    # power failure, which is exactly when the journal has to survive.
    try:
        descriptor = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
    except OSError:
        pass


def read_journal(path):
    """A damaged journal must not brick the tool — that is when it is needed."""
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except FileNotFoundError:
        return {}
    except (OSError, json.JSONDecodeError) as error:
        warn(f'无法读取运行记录 {path}（{error}），按“没有记录”处理。')
        return {}


def remove_if_exists(path):
    """Path.unlink(missing_ok=True), which needs Python 3.8; servers may have 3.6."""
    try:
        path.unlink()
    except FileNotFoundError:
        pass


class Lock:
    """One run per deployment. O_EXCL rather than fcntl so Windows works too."""

    def __init__(self, path):
        self.path = path
        self.acquired = False

    def __enter__(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        for attempt in range(2):
            try:
                flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0)
                handle = os.open(self.path, flags, SECRET_MODE)
                os.write(handle, str(os.getpid()).encode('ascii'))
                os.close(handle)
                self.acquired = True
                return self
            except FileExistsError:
                if attempt or not self._stale():
                    raise UpdateError(f'另一个更新进程正在运行（锁文件 {self.path}）。请等待它结束，或确认该进程已退出后删除该文件。')
                remove_if_exists(self.path)
        raise UpdateError('无法获取更新锁。')

    def _stale(self):
        try:
            pid = int(self.path.read_text(encoding='ascii').strip())
        except (OSError, ValueError):
            return True
        if pid == os.getpid():
            return True
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return True
        except PermissionError:
            return False
        except OSError:
            return True
        return False

    def __exit__(self, *exception):
        if self.acquired:
            remove_if_exists(self.path)
        return False


class Runner:
    """Every subprocess goes through here, so --dry-run is honest."""

    def __init__(self, dry_run=False):
        self.dry_run = dry_run
        # Exact values to strip from anything printed. A literal replacement of
        # a value we hold, not a pattern that tries to guess what a secret
        # looks like — git can echo a URL back in its own error text.
        self.secrets = set()

    def hide(self, value):
        if value:
            self.secrets.add(value)

    def scrub(self, text):
        for secret in self.secrets:
            text = text.replace(secret, '***')
        return text

    @staticmethod
    def _environment():
        """Never inherit variables that would retarget another deployment.

        COMPOSE_FILE or COMPOSE_PROJECT_NAME left in the operator's shell would
        silently point every command at a different project.
        """
        environment = dict(os.environ)
        for name in ('COMPOSE_FILE', 'COMPOSE_PROJECT_NAME', 'COMPOSE_PROFILES', 'COMPOSE_ENV_FILES'):
            environment.pop(name, None)
        environment['COMPOSE_ANSI'] = 'never'
        environment['BUILDKIT_PROGRESS'] = 'plain'
        # Never let git stop and wait for a password on a server console.
        environment['GIT_TERMINAL_PROMPT'] = '0'
        return environment

    def run(self, command, capture=True, mutating=False, cwd=None, check=True, label=None):
        if mutating and self.dry_run:
            say('  [dry-run] ' + (label or ' '.join(command)))
            return ''
        # stdout/stderr=PIPE and an explicit encoding rather than capture_output
        # and text (3.7+): CentOS 7 / Alibaba Cloud Linux still ship Python 3.6.
        # UTF-8 regardless of the server locale, so a Chinese commit subject or
        # compose message never raises a decode error mid-update.
        pipe = subprocess.PIPE if capture else None
        try:
            completed = subprocess.run(
                command, stdout=pipe, stderr=pipe, check=False,
                universal_newlines=True, encoding='utf-8', errors='replace',
                cwd=str(cwd) if cwd else None, env=self._environment())
        except FileNotFoundError:
            raise UpdateError(f'未找到命令 {command[0]}。请先在服务器上安装它。')
        if check and completed.returncode != 0:
            detail = self.scrub((completed.stderr or '').strip()) if capture else ''
            shown = self.scrub(label or ' '.join(command))
            raise UpdateError(f'命令失败（退出码 {completed.returncode}）：{shown}' + (f'\n{detail}' if detail else ''))
        return (completed.stdout or '').strip() if capture else ''


class Docker(Runner):
    def __init__(self, project=None, dry_run=False):
        super().__init__(dry_run=dry_run)
        self.project = project

    def docker(self, arguments, **options):
        return self.run(['docker', *arguments], **options)

    def compose(self, arguments, cwd, **options):
        prefix = ['compose']
        if self.project:
            prefix += ['-p', self.project]
        return self.run(['docker', *prefix, *arguments], cwd=cwd, **options)


class Source:
    """Fetches the new version from a git repository.

    git rather than a forge-specific API: the same code works with Gitea,
    GitLab, GitHub or a bare SSH remote, and authentication is whatever the
    server already has (an SSH key, a credential helper, or a token in the URL).
    The URL is redacted wherever it is printed.
    """

    def __init__(self, settings, runner):
        self.settings = settings or {}
        self.runner = runner

    def authenticated(self, url):
        """Put the stored token into an https URL at the last moment.

        Keeping it out of `url` means the configured address stays safe to read
        out loud, and the token is registered with the runner so it cannot
        reach the terminal even if git quotes the URL back in an error.
        """
        token = self.settings.get('token')
        if not token or not url.startswith('http'):
            return url
        parts = urllib.parse.urlsplit(url)
        if '@' in parts.netloc:
            return url
        self.runner.hide(token)
        # A URL with a user name but no password makes git ask for the password
        # once the server answers 401, and GIT_TERMINAL_PROMPT=0 turns that into
        # "could not read Password". So always send both halves: with
        # source.username set, the token is the password (Gitea, GitLab,
        # GitHub); without it, the token is the user name and the password the
        # x-oauth-basic marker, which Gitea and GitHub read as "the user name
        # is the token".
        quoted = urllib.parse.quote(token, safe='')
        username = (self.settings.get('username') or '').strip()
        if username:
            credentials = f'{urllib.parse.quote(username, safe="")}:{quoted}'
        else:
            credentials = f'{quoted}:x-oauth-basic'
        self.runner.hide(quoted)
        return urllib.parse.urlunsplit((parts.scheme, f'{credentials}@{parts.netloc}', parts.path, '', ''))

    def fetch(self, stage):
        url = self.settings.get('url')
        if not url:
            raise UpdateError(f'配置里没有填写仓库地址。运行 {HINT} --configure 设置。')
        branch = self.settings.get('branch') or 'master'
        say(f'正在从 {redact(url)} 的 {branch} 分支获取新版本…')
        url = self.authenticated(url)
        command = ['git', 'clone', '--depth', '1', '--branch', branch, '--single-branch', url, str(stage)]
        try:
            self.runner.run(command, mutating=True, label=f'git clone {redact(url)} ({branch})')
        except UpdateError as error:
            # GIT_TERMINAL_PROMPT=0 means a private repository fails here
            # immediately instead of hanging on a password prompt, so this is
            # the place to say what the operator actually has to set up.
            raise UpdateError(
                f'{error}\n'
                f'取不到仓库通常是分支名写错，或者凭据不对。重新设置：{HINT} --configure\n'
                f'私有仓库二选一：\n'
                f'  · 在服务器上配好 SSH 部署密钥，地址填 git@主机:组织/仓库.git（推荐，配置里不留任何密钥）\n'
                f'  · 或填 https 地址，在询问令牌时输入访问令牌；令牌存在 source.token，文件权限 600')
        if self.runner.dry_run:
            return {'branch': branch, 'commit': '(dry-run)'}
        commit = self.runner.run(['git', 'rev-parse', 'HEAD'], cwd=stage)
        subject = self.runner.run(['git', 'log', '-1', '--pretty=%s'], cwd=stage)
        # A deployment, not a working copy: drop the history so it cannot be
        # mistaken for one and does not bloat the .old snapshot.
        shutil.rmtree(stage / '.git', ignore_errors=True)
        say(f'取得提交 {commit[:10]}：{subject}')
        return {'branch': branch, 'commit': commit, 'subject': subject}

    def root(self, stage):
        """The project may live in a subdirectory of the repository."""
        inner = self.settings.get('subdirectory')
        if not inner:
            return stage
        candidate = stage / inner
        if not candidate.is_dir():
            raise UpdateError(f'仓库里没有 source.subdirectory 指定的目录 {inner}。')
        return candidate


class Deployer:
    def __init__(self, target, config, docker, journal_path, script, config_path, dry_run=False, assume_yes=False):
        self.target = target
        self.config = config
        self.docker = docker
        self.journal_path = journal_path
        self.script = script
        self.config_path = config_path
        self.dry_run = dry_run
        # -y: an env file that already exists is taken as checked.
        self.assume_yes = assume_yes
        tools = tools_directory(config)
        self.tools = target / tools if tools else target
        self.stamp = stamp()
        self.record = {
            'protocol': PROTOCOL,
            'target': str(target),
            'name': config.get('name', 'deployment'),
            'started': dt.datetime.now().isoformat(timespec='seconds'),
            'state': 'starting',
            'composeProject': docker.project,
        }
        self.placed = dict(config)
        self.containers = {}
        self.images = {}
        self.backup_dir = None
        self.snapshot = None
        self.rollback_tags = {}
        # True only once the live services have actually been touched; a failure
        # before that leaves them running and must not trigger a restart.
        self.switched = False

    def note(self, state, **extra):
        self.record['state'] = state
        self.record['updated'] = dt.datetime.now().isoformat(timespec='seconds')
        self.record.update(extra)
        if not self.dry_run:
            write_private_json(self.journal_path, self.record)

    def protected(self):
        """Paths, relative to the project root, never taken from the repository."""
        entries = set(ALWAYS_PROTECTED) | set(self.config.get('protect', []))
        # The deployment's own config carries the repository address and any
        # token. Whatever an older config's protect list says, the repository's
        # blank template must never replace it.
        entries.add(self.own_config().relative_to(self.target).as_posix())
        return {entry.strip('/') for entry in entries if entry and entry.strip('/')}

    def own_config(self):
        return self.tools / CONFIG_NAME

    def is_protected(self, relative):
        path = PurePosixPath(Path(relative).as_posix()).as_posix()
        return any(path == entry or path.startswith(entry + '/') for entry in self.protected())

    def _snapshot_ignore(self):
        """copytree filter: single names are skipped at any depth (as before),
        paths such as deploy/update.config.json only at that exact place."""
        entries = self.protected() - {'.env'}
        names = {entry for entry in entries if '/' not in entry}
        paths = {entry for entry in entries if '/' in entry}
        root = self.target

        def ignore(directory, children):
            relative = Path(directory).relative_to(root)
            skipped = []
            for child in children:
                path = (relative / child).as_posix()
                if child in names or any(path == entry or path.startswith(entry + '/') for entry in paths):
                    skipped.append(child)
            return skipped
        return ignore

    def _single_running(self, service):
        listed = [line.strip() for line in self.docker.compose(['ps', '-q', service], cwd=self.target).splitlines() if line.strip()]
        if len(listed) != 1:
            raise UpdateError(
                f'当前 Compose 项目里没有唯一正在运行的 {service} 服务。请在原部署目录执行；'
                f'若原来用 -p 指定过项目名，请加 --project 原项目名。脚本不会新建数据库实例。')
        identifier = listed[0]
        if not CONTAINER_ID.match(identifier):
            raise UpdateError(f'{service} 的容器 ID 异常，更新中止。')
        if self.docker.docker(['inspect', '--format', '{{.State.Running}}', identifier]) != 'true':
            raise UpdateError(f'原 {service} 容器未在运行。请先启动原有部署。')
        return identifier

    # -- first deployment

    def deploy_fresh(self, stage_root):
        say(f'{self.target} 还没有部署，执行初次部署。')
        self.note('deploying')
        if self.dry_run:
            say(f'  [dry-run] 把新版本放到 {self.target}')
            new_root = stage_root
        else:
            shutil.move(str(stage_root), str(self.target))
            new_root = self.target
        self.place_self(new_root)
        self.mark_pending(True)
        self.start_first()

    def mark_pending(self, pending):
        if self.dry_run:
            return
        marker = self.tools / PENDING_MARKER
        if pending:
            marker.parent.mkdir(parents=True, exist_ok=True)
            marker.write_text('first deployment not finished; delete only if the services are running\n', encoding='utf-8')
        else:
            remove_if_exists(marker)

    def first_deploy_settings(self):
        """firstDeploy from the new version, filling gaps from the operator's config.

        The new version's command wins (an older config may name a script that
        has moved), but a setting only the operator's file has — envFile when
        the repository still ships an older template — is not lost."""
        return {**(self.config.get('firstDeploy') or {}), **(self.placed.get('firstDeploy') or {})}

    def unfinished_first_deploy(self, previous):
        """Project files present but nothing of it running: a first deployment
        that stopped for the env file to be filled in, or whose start failed.

        Only when there is evidence that a first deployment was left unfinished.
        "Nothing running" alone is not enough: an operator may have run `docker
        compose stop`, or the deployment may use `-p NAME` without --project
        here; starting it as a first deployment would then skip the update or,
        under the wrong project name, create a second, empty database next to
        the real one. Those go to the normal checks, which explain how to start
        the services.

        The evidence is the marker deploy_fresh leaves in the tools directory
        (removed once the first deployment or any later update succeeds). The
        journal is not enough on its own: it lives under $HOME, so a first
        deployment finished with sudo (another HOME) cannot clear the one an
        earlier run as the user left at awaiting_review, and that stale entry
        would restart a long finished deployment. It still counts when this run
        was started from outside the project — where a first deployment is run —
        which covers first deployments begun by a version without the marker."""
        journal_says = (previous or {}).get('state') in ('deploying', 'awaiting_review')
        started_outside = not is_inside(self.script.parent, self.target)
        if not (self.tools / PENDING_MARKER).is_file() and not (journal_says and started_outside):
            return False
        first = self.first_deploy_settings()
        if not first.get('command') or not self.config.get('require', {}).get('runningServices'):
            return False
        env = first.get('envFile')
        if env and safe_relative(env) and not (self.target / env).is_file():
            return True
        try:
            return not self.docker.compose(['ps', '-q'], cwd=self.target).strip()
        except UpdateError as error:
            # Falling through to an update would clone again, fail on the
            # missing .env and overwrite the journal; say what is wrong instead.
            raise UpdateError(
                f'{self.target} 的初次部署还没做完，但无法确认服务状态：{error}\n'
                f'请先确认 docker 可用（之前用 sudo 运行的话这次也用 sudo），再重新运行 {HINT}。')

    def resume_first_deploy(self):
        say(f'{self.target} 已有项目文件，但还没有服务在运行：继续上次未完成的初次部署（使用现有文件，不重新拉取代码）。')
        self.place_self(self.target)
        self.start_first()

    def start_first(self):
        first = self.first_deploy_settings()
        command = first.get('command')
        if not command:
            say('配置里没有 firstDeploy.command，文件已就位，请按项目文档手动启动。')
            self.note('deployed')
            self.mark_pending(False)
            self.tidy()
            return
        if not self.review_env(first):
            return
        say('正在执行初次部署命令…')
        self.note('deploying')
        self.docker.run(list(command), capture=False, cwd=self.target, mutating=True)
        self.verify(fresh=True)
        self.note('deployed')
        self.mark_pending(False)
        say(f'初次部署完成：{self.target}')
        self.tidy()
        say(f'以后更新运行：{run_hint(self.tools / SCRIPT_NAME)}')

    def review_env(self, first):
        """Make sure the env file exists, then have the operator check it.

        Returns False when the operator stops to edit it later: the deployment
        then waits in the awaiting_review state, and running the script again
        picks it up here (resume_first_deploy). Values are never printed."""
        name = first.get('envFile')
        if not name:
            return True
        if not safe_relative(name):
            raise UpdateError(f'firstDeploy.envFile 必须是项目里的相对路径：{name}')
        env = self.target / name
        if self.dry_run:
            say(f'  [dry-run] 准备 {name}（不存在时从 {first.get("envTemplate") or "模板"} 生成），并请你核对后再启动')
            return True
        created = False
        if not env.is_file():
            template = first.get('envTemplate')
            source = self.target / template if template and safe_relative(template) else None
            if not source or not source.is_file():
                raise UpdateError(f'未找到 {name}，也没有可用的模板 {template or "(未配置 envTemplate)"}。')
            shutil.copy2(source, env)
            created = True
        os.chmod(env, SECRET_MODE)
        if not interactive():
            if created:
                self.note('awaiting_review')
                raise UpdateError(f'已从模板生成 {env}（权限 600）。请填写后在终端里重新运行 {HINT}，确认后开始部署。')
            return True
        if self.assume_yes and not created:
            return True
        while True:
            action = review_prompt(env, created, first.get('reviewHint') or [], unfilled_keys(env))
            if action == 'go':
                return True
            if action == 'edit':
                open_editor(env)
                created = False
                continue
            self.note('awaiting_review')
            say(f'已暂停部署。核对 {env} 后重新运行 {HINT}，会从这一步继续。')
            return False

    # -- update

    def check_preconditions(self):
        require = self.config.get('require', {})
        hints = require.get('missingFileHint', {})
        for name in require.get('files', []):
            if not (self.target / name).is_file():
                raise UpdateError(hints.get(name, f'未找到 {name}，更新中止。'))
        self.docker.docker(['compose', 'version'])
        self.docker.docker(['info'])
        self.docker.compose(['config', '--quiet'], cwd=self.target)
        # Files in place but nothing running is the half-finished first
        # deployment (the start command stopped to have .env filled in), not a
        # broken one: say how to finish it instead of "no running service".
        command = (self.config.get('firstDeploy') or {}).get('command')
        if command and require.get('runningServices') and not self.docker.compose(['ps', '-q'], cwd=self.target).strip():
            raise UpdateError(
                f'{self.target} 已有项目文件，但没有任何服务在运行。\n'
                f'如果是已经部署过、服务被停掉了：在该目录运行 docker compose up -d 启动服务；'
                f'原来用 docker compose -p 名称 部署的，加上 --project 名称 再运行本脚本。\n'
                f'如果是初次部署、刚填好 .env，请在该目录运行：{" ".join(command)}\n'
                f'服务启动后，以后再用 {HINT} 更新。')
        for service in require.get('runningServices', []):
            self.containers[service] = self._single_running(service)
            self.images[service] = self.docker.docker(['inspect', '--format', '{{.Image}}', self.containers[service]])
        say('原有服务检查通过：' + '、'.join(f'{name} ({cid[:12]})' for name, cid in self.containers.items()))

    def back_up(self):
        settings = self.config.get('backup', {})
        say(self.config.get('messages', {}).get('backupStarting', '正在备份；备份成功后才更新程序。'))
        directory = unused(self.target / settings.get('directory', 'backups') / f'update-{self.stamp}')
        if self.dry_run:
            say(f'  [dry-run] 备份目录 {directory}')
        else:
            directory.mkdir(parents=True, exist_ok=False)
        self.backup_dir = directory
        self.record['backup'] = str(directory)

        optional = set(settings.get('optionalFiles', []))
        secrets = set(settings.get('secretFiles', []))
        for name in settings.get('files', []):
            source = self.target / name
            if not source.is_file():
                if name in optional:
                    continue
                raise UpdateError(f'缺少要备份的文件 {name}，未更新程序。')
            if not self.dry_run:
                shutil.copy2(source, directory / name)
                if name in secrets:
                    os.chmod(directory / name, SECRET_MODE)
        self._write_backup_note(directory)
        for item in settings.get('fromContainers', []):
            self._copy_from_container(item, directory)
        postgres = settings.get('postgres')
        if postgres:
            self._dump_postgres(postgres, directory)
        say(f'备份完成：{directory}')

    def _write_backup_note(self, directory):
        lines = [f'updater protocol: {PROTOCOL}',
                 f'compose project argument: {self.docker.project or "(deployment directory default)"}']
        lines += [f'{service}: {cid}' for service, cid in self.containers.items()]
        lines += [f'{service} image: {image}' for service, image in self.images.items()]
        if self.record.get('source'):
            lines.append(f'new commit: {self.record["source"].get("commit")}')
        if not self.dry_run:
            (directory / 'deployment.txt').write_text('\n'.join(lines) + '\n', encoding='utf-8')

    def _copy_from_container(self, item, directory):
        service = item['service']
        container = self.containers.get(service)
        if not container:
            raise UpdateError(f'配置要求从 {service} 容器取文件，但该服务不在 runningServices 中。')
        target = directory / item['saveAs']
        if self.dry_run:
            say(f'  [dry-run] 从 {service} 取出 {item["path"]}')
            return
        try:
            self.docker.docker(['cp', f'{container}:{item["path"]}', str(target)])
        except UpdateError:
            raise UpdateError(item.get('failHint', f'无法从 {service} 备份 {item["path"]}，未更新程序。'))
        exact = item.get('exactBytes')
        size = target.stat().st_size if target.exists() else 0
        if exact is not None and size != exact:
            raise UpdateError(f'{item["saveAs"]} 长度异常（{size} 字节，应为 {exact}），未更新程序。')
        if exact is None and size == 0:
            raise UpdateError(f'{item["saveAs"]} 为空，未更新程序。')
        if item.get('secret', True):
            os.chmod(target, SECRET_MODE)

    def _dump_postgres(self, settings, directory):
        """pg_dump only. The updater never runs SQL and never restores."""
        service = settings['service']
        container = self.containers.get(service)
        if not container:
            raise UpdateError(f'配置要求备份 {service} 的数据库，但该服务不在 runningServices 中。')
        if self.dry_run:
            say(f'  [dry-run] 备份 {service} 数据库')
            return
        user = self.docker.docker(['exec', container, 'printenv', settings['userEnv']])
        database = self.docker.docker(['exec', container, 'printenv', settings['databaseEnv']])
        if not user or not database:
            raise UpdateError('数据库参数不完整，停止更新。')
        remote = f'/tmp/compose-update-{self.stamp}.dump'
        target = directory / settings.get('saveAs', 'database.dump')
        created = False
        try:
            self.docker.docker(['exec', container, 'pg_dump', '-U', user, '-d', database, '-Fc', '-f', remote])
            created = True
            self.docker.docker(['exec', container, 'chmod', '600', remote])
            listing = self.docker.docker(['exec', container, 'pg_restore', '-l', remote])
            (directory / settings.get('listingAs', 'database-contents.txt')).write_text(listing + '\n', encoding='utf-8')
            self.docker.docker(['cp', f'{container}:{remote}', str(target)])
        finally:
            if created:
                try:
                    self.docker.docker(['exec', container, 'rm', '-f', remote], check=False)
                except UpdateError:
                    warn(f'提示：容器内的临时备份 {remote} 未清理；正式备份已保留。')
        if not target.exists() or target.stat().st_size == 0:
            raise UpdateError('数据库备份为空，未更新程序。')
        os.chmod(target, SECRET_MODE)

    def snapshot_previous(self):
        """Copy the whole deployment to a sibling <name>.old before replacing it.

        An existing snapshot is renamed aside rather than deleted: this tool
        never destroys the only copy of an earlier version. Data directories and
        the backups folder are left out so the snapshot stays small — an update
        does not replace them anyway.
        """
        snapshot = self.target.parent / (self.target.name + '.old')
        if snapshot.exists():
            retired = unused(self.target.parent / f'{self.target.name}.old.{self.stamp}')
            if self.dry_run:
                say(f'  [dry-run] 把已有的 {snapshot.name} 改名为 {retired.name}')
            else:
                snapshot.rename(retired)
            say(f'上一份快照已保留为 {retired.name}，确认不再需要后可自行删除。')
        if self.dry_run:
            say(f'  [dry-run] 把整个项目复制为 {snapshot}')
        else:
            shutil.copytree(self.target, snapshot, symlinks=True, ignore=self._snapshot_ignore())
            os.chmod(snapshot, 0o700)
        self.snapshot = snapshot
        self.record['snapshot'] = str(snapshot)
        say(f'旧版本已完整保留在 {snapshot}')

    def merge_new_version(self, stage_root):
        """Overlay the new files onto the deployment, never deleting anything.

        The same effect as merging an update package by hand, which is what the
        deployment documentation has always described — except that .env, the
        backups and the local data directories can never be touched.
        """
        protected = self.protected()
        if self.dry_run:
            say(f'  [dry-run] 把新版本合并覆盖到 {self.target}（保留 {"、".join(sorted(protected))}）')
            return
        copied = 0
        for source in sorted(stage_root.rglob('*')):
            relative = source.relative_to(stage_root)
            if self.is_protected(relative):
                continue
            destination = self.target / relative
            if source.is_dir():
                destination.mkdir(parents=True, exist_ok=True)
            else:
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, destination)
                copied += 1
        say(f'新版本已合并覆盖到 {self.target}（{copied} 个文件）。')

    def tag_rollback_images(self):
        for service in self.config.get('update', {}).get('recreate', []):
            image = self.images.get(service)
            if not image:
                continue
            tag = f'compose-update-rollback-{service}:{self.stamp}'
            self.docker.docker(['tag', image, tag], mutating=True)
            self.rollback_tags[service] = tag
        self.record['rollbackTags'] = self.rollback_tags

    def build_and_recreate(self):
        settings = self.config.get('update', {})
        messages = self.config.get('messages', {})
        build = settings.get('build', [])
        if build:
            say(messages.get('buildStarting', '正在构建新版本；此阶段原服务继续运行。'))
            self.docker.compose(['build', *build], cwd=self.target, capture=False, mutating=True)
        # Everything above leaves the running containers untouched, so this is a
        # state that owes no recovery.
        self.note('prepared')
        recreate = settings.get('recreate', [])
        if recreate:
            say('正在切换到新版本…')
            self.switched = True
            self.note('recreating')
            self.docker.compose(['up', '-d', '--no-deps', *recreate], cwd=self.target, capture=False, mutating=True)

    def verify(self, fresh=False):
        settings = self.config.get('verify', {})
        if not fresh:
            for service in settings.get('unchangedServices', []):
                if self._single_running(service) != self.containers.get(service):
                    raise UpdateError(settings.get('unchangedHint', f'{service} 实例与更新前不同，请检查原项目配置。'))
        health = settings.get('health')
        if health:
            self._await_health(health)

    def _await_health(self, settings):
        service = settings['service']
        if self.dry_run:
            say(f'  [dry-run] 等待 {service} 健康检查通过')
            return
        deadline = time.monotonic() + settings.get('timeoutSeconds', 180)
        last = ''
        while time.monotonic() < deadline:
            container = self._single_running(service)
            status = self.docker.docker(
                ['inspect', '--format', '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}', container])
            last = status
            if status == 'healthy':
                say(f'{service} 健康检查通过。')
                return
            if status == 'none':
                say(f'{service} 镜像没有定义健康检查，跳过等待。')
                return
            if status == 'unhealthy':
                raise UpdateError(f'{service} 启动后健康检查失败。')
            time.sleep(2)
        raise UpdateError(f'{service} 在限定时间内没有变为 healthy（最后状态：{last}）。')

    def roll_back(self, reason):
        """Restore the previous files and images. Data is never touched."""
        if not self.switched:
            # The old containers are still the ones running; restarting them
            # would be an unnecessary outage. Only the files need putting back.
            self._restore_files()
            self.note('failed_before_stop', error=reason)
            return False
        say('更新失败，正在回滚到更新前的版本…')
        self._restore_files()
        restored = []
        for service, tag in self.rollback_tags.items():
            try:
                self.docker.docker(['tag', tag, self._image_reference(service)], mutating=True)
                restored.append(service)
            except UpdateError as error:
                warn(f'{service} 回滚镜像失败：{error}')
        if restored:
            try:
                self.docker.compose(['up', '-d', '--no-deps', *restored], cwd=self.target, capture=False, mutating=True)
            except UpdateError as error:
                warn(f'回滚时重建服务失败：{error}')
                # Switched but not serving. Deliberately NOT a final state, so
                # the next run still reports that recovery is owed.
                self.note('rollback_failed', error=reason, rollbackError=str(error))
                warn('部署处于中间状态：新版本已切换但未能回滚。')
                warn(f'旧版本文件在 {self.snapshot}；原镜像标记为 {", ".join(self.rollback_tags.values())}；备份在 {self.backup_dir}。')
                warn('请先运行 docker compose ps 查看现状，再决定重新执行本脚本或手动用上述标记启动。')
                return False
        self.note('rolled_back', error=reason)
        say(f'已回滚。旧版本文件也已从 {self.snapshot} 还原。')
        return True

    def _restore_files(self):
        if not self.snapshot or self.dry_run or not self.snapshot.is_dir():
            return
        for source in sorted(self.snapshot.rglob('*')):
            relative = source.relative_to(self.snapshot)
            if self.is_protected(relative):
                continue
            destination = self.target / relative
            if source.is_dir():
                destination.mkdir(parents=True, exist_ok=True)
            elif source.is_file():
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, destination)
        # Files the new version added are left alone: they are inert once the old
        # code is back, and deleting by difference risks removing real data.

    def _image_reference(self, service):
        container = self.containers.get(service)
        if container:
            try:
                return self.docker.docker(['inspect', '--format', '{{.Config.Image}}', container])
            except UpdateError:
                pass
        return self.images.get(service, '')

    def placed_config(self, new_root):
        """The config to leave in the deployment: the new version's, with the operator's source.

        The deployment's config is protected from the merge (it holds the
        repository address and any token), so writing the operator's file back
        unchanged would freeze every other setting at the version first
        installed. Instead the new version's template supplies the settings and
        only what the operator chose — the source, and the directory name — is
        carried over. Without a usable template the operator's config is kept.
        """
        tools = new_root / tools_directory(self.config)
        # A new version still shipping the old file name keeps working.
        template_path = next((tools / name for name in (CONFIG_NAME, *LEGACY_CONFIG_NAMES) if (tools / name).is_file()), tools / CONFIG_NAME)
        try:
            template = load_config(template_path)
        except UpdateError:
            return dict(self.config)
        if not all(key in template for key in ('source', 'require', 'update')):
            # Not a usable description of the project (truncated, or some other
            # file); keeping the operator's config is the safe choice.
            return dict(self.config)
        placed = dict(template)
        placed['source'] = operator_source(template.get('source'), self.config.get('source'))
        directory = self.config.get('target', {}).get('directory')
        if directory:
            placed['target'] = {**(template.get('target') or {}), 'directory': directory}
        return placed

    def place_self(self, new_root):
        """Put the script and the operator's config into the tools directory.

        Written from memory rather than copied: the config may hold a source
        taken over from an older layout (adopt_legacy_source), and its other
        settings come from the new version (placed_config). The script is the
        other way round: the copy the new version ships matches the code just
        deployed, so the running one only fills a gap.
        """
        script_destination = self.tools / SCRIPT_NAME
        self.placed = self.placed_config(new_root)
        if self.dry_run:
            say(f'  [dry-run] 把 {CONFIG_NAME} 和 {SCRIPT_NAME} 放到 {self.tools}')
            return
        write_private_json(self.own_config(), self.placed)
        if not script_destination.is_file():
            shutil.copy2(self.script, script_destination)
        os.chmod(script_destination, 0o755)
        say(f'脚本与配置已归位到 {self.tools}')

    def tidy(self):
        """Finish the move into the tools directory, after a successful run only.

        Removes the copies of the script and config outside it — the ones the
        operator started from next to the project, and the ones older layouts
        kept in the project root — plus project files the config lists as moved
        or obsolete. Only our own files: a script must carry SIGNATURE, a
        config in the parent directory must describe this deployment. All of
        them are still in the .old snapshot of an update.
        """
        if self.dry_run or self.tools == self.target or not self.own_config().is_file():
            return
        removed = []

        def remove(path, shown):
            try:
                path.unlink()
                removed.append(shown)
            except OSError as error:
                warn(f'没能删除 {path}：{error}')

        tools = self.tools.resolve()
        started_from = self.script.parent.resolve()
        places = [self.target, self.target.parent]
        if started_from not in {place.resolve() for place in places} | {tools}:
            places.append(self.script.parent)
        for place in places:
            if place.resolve() == tools:
                continue
            configs = [place / name for name in (CONFIG_NAME, *LEGACY_CONFIG_NAMES)]
            ours = [config for config in configs if config.is_file() and is_our_config(config, self.target, place)]
            # Outside the project a copy of this generic script may serve another
            # deployment: remove it only when the config beside it is this
            # project's, or when it is the very copy this run was started from.
            inside = is_inside(place, self.target)
            for name in dict.fromkeys((self.script.name, SCRIPT_NAME, *LEGACY_SCRIPT_NAMES)):
                script = place / name
                if script.is_file() and is_our_script(script) and (inside or ours or place.resolve() == started_from):
                    remove(script, str(script))
            for config in ours:
                remove(config, str(config))
        # Copies in the tools directory under the names used before the rename.
        for name in LEGACY_SCRIPT_NAMES:
            old = self.tools / name
            if old.is_file() and is_our_script(old) and (self.tools / SCRIPT_NAME).is_file():
                remove(old, str(old))
        for name in LEGACY_CONFIG_NAMES:
            old = self.tools / name
            if old.is_file() and self.own_config().is_file():
                remove(old, str(old))

        settings = self.placed.get('relocate', {})
        moved = [name for name in settings.get('files', []) if safe_relative(name)]
        obsolete = [name for name in settings.get('obsolete', []) if safe_relative(name)]
        for reference in settings.get('keepIfReferencedIn', []):
            holder = self.target / reference
            if not safe_relative(reference) or not holder.is_file():
                continue
            text = holder.read_text(encoding='utf-8', errors='replace')
            still = [name for name in moved + obsolete if (self.target / name).is_file() and references(text, name)]
            if still:
                # A root file still in use may pull in others (an overlay mounts
                # a Caddyfile next to it), so every moved file stays for now.
                say(f'{reference} 仍引用根目录的 {"、".join(still)}，这些旧文件先保留，改用新位置后下次更新再清理。')
                moved = []
                obsolete = [name for name in obsolete if name not in still]
        for name in moved:
            if (self.target / name).is_file() and (self.tools / PurePosixPath(name).name).is_file():
                remove(self.target / name, name)
        for name in obsolete:
            if (self.target / name).is_file():
                remove(self.target / name, name)
        if removed:
            say(f'已删除留在旧位置的副本（新的在 {self.tools}）：' + '、'.join(removed))

    def finish(self):
        messages = self.config.get('messages', {})
        self.note('complete')
        # Services were running and an update went through: whatever first
        # deployment the marker remembered is done.
        self.mark_pending(False)
        say(messages.get('finished', '更新完成。'))
        if self.snapshot:
            say(f'旧版本：{self.snapshot}')
        if self.backup_dir:
            say(f'备份：{self.backup_dir}。' + messages.get('keepBackup', ''))


def ask(prompt, default='', secret=False, keep=None):
    """One prompt. getpass only when there is a terminal, so piped input works."""
    # A secret's current value must never be echoed as the default hint: it
    # would land on the operator's screen and in the session scrollback.
    if keep is None:
        keep = '回车保留原值' if secret else f'回车保留 {default}'
    shown = f'{prompt}' + (f'（{keep}）' if default else '') + '：'
    if secret and sys.stdin.isatty():
        import getpass
        answer = getpass.getpass(shown)
    else:
        say(shown)
        answer = sys.stdin.readline()
        if answer == '':
            raise UpdateError('输入已结束，配置未完成。')
        answer = answer.rstrip('\n')
    answer = answer.strip()
    return answer or default


def configured(config):
    return bool((config.get('source') or {}).get('url'))


def repository_host(url):
    """The host (and port) a repository address points at, lower-cased.

    Used to tell whether a stored token still belongs to the repository: a
    token is issued by one server, and must never follow the address to
    another. Understands both https://host/path and scp-like git@host:path.
    """
    url = (url or '').strip()
    if '://' in url:
        try:
            parts = urllib.parse.urlsplit(url)
            host = (parts.hostname or '').lower()
            return f'{host}:{parts.port}' if parts.port else host
        except ValueError:
            return ''
    match = re.match(r'^(?:[^@/\s]+@)?([^:/\s]+):', url)
    return match.group(1).lower() if match else ''


def configure_lines(config, config_path):
    """Ask for the repository and how to reach it, then save the config.

    Deliberately plain prompts rather than a full-screen interface: this runs
    over SSH on a server, and a prompt sequence is both testable and easy to
    script around.
    """
    source = dict(config.get('source') or {})
    say('')
    say('=== 设置代码仓库 ===')
    say('脚本从 git 仓库取新版本。私有仓库推荐用 SSH 部署密钥，服务器上不用保存任何令牌。')
    say('')
    old_host = repository_host(source.get('url', ''))
    url = ask('仓库地址（如 git@主机:组织/仓库.git 或 https://主机/组织/仓库.git）', source.get('url', ''))
    if not url:
        raise UpdateError('没有填写仓库地址，配置未完成。')
    if (source.get('token') or source.get('username')) and repository_host(url) != old_host:
        # Pressing Enter would otherwise send this server's token to the new
        # one; the user name belongs to the old host just the same.
        source.pop('token', None)
        source.pop('username', None)
        say(f'仓库主机变了（{old_host or "未知"} → {repository_host(url) or "未知"}），原来保存的令牌和用户名不会带到新主机。')
    source['url'] = url
    source['branch'] = ask('分支', source.get('branch') or 'master')

    if url.startswith('http'):
        say('')
        say('HTTPS 私有仓库需要访问令牌。令牌会保存在配置文件里（权限 600），')
        say('并且会出现在 git 进程的命令行上，同机其他用户可以看到。')
        say('改用 SSH 地址可以完全避免这两点。')
        existing = source.get('token', '')
        if existing:
            # Enter keeps the stored token, so blank cannot also mean "clear" —
            # it needs an answer of its own, one no real token would be.
            token = ask('访问令牌', existing, secret=True, keep='回车保留原值，输入 - 清除')
            if token == '-':
                source.pop('token', None)
                say('已清除保存的令牌。')
            else:
                source['token'] = token
        else:
            token = ask('访问令牌（留空表示公开仓库或已配好凭据助手）', '', secret=True)
            if token:
                source['token'] = token
            else:
                source.pop('token', None)
    else:
        source.pop('token', None)
        source.pop('username', None)
        say('')
        say('使用 SSH 地址。请确认服务器上已配置可读取该仓库的密钥，例如：')
        say('  ssh-keygen -t ed25519 -f ~/.ssh/deploy_key -N \'\'')
        say('  # 把 ~/.ssh/deploy_key.pub 加到仓库的 Deploy keys（只给读权限）')
        say('  ssh -T ' + url.split(':')[0])

    config['source'] = source
    write_private_json(config_path, config)
    say('')
    say(f'已保存到 {config_path}（权限 600）。')
    say(f'仓库：{redact(source["url"])}   分支：{source["branch"]}')
    say('')
    return config


# ── Interactive terminal UI ──────────────────────────────────────────────────
#
# Drawn inline the way Claude Code draws its prompts: a rounded box, a ❯
# pointer, an accent colour and a dim line of key hints, redrawn in place below
# the cursor instead of taking over the screen, so everything the update prints
# afterwards stays in the scrollback with it.
#
# Standard library only: termios for key-by-key input and ANSI escapes for
# drawing. That is POSIX; on Windows, through a pipe, or with TERM=dumb the
# same questions are asked line by line instead (configure_lines and
# confirm_lines), which is also what the tests drive through pipes.

ACCENT = '\x1b[38;5;173m'  # Claude's terracotta, the nearest 256-colour


def interactive():
    """A person is at the keyboard: both ends are a terminal."""
    return sys.stdin.isatty() and sys.stdout.isatty()


def tui_available():
    if os.name != 'posix' or not interactive():
        return False
    if os.environ.get('TERM', 'dumb') == 'dumb':
        return False
    try:
        import termios  # noqa: F401
        import tty  # noqa: F401
    except ImportError:
        return False
    return True


class Paint:
    """ANSI styles. NO_COLOR removes the colours but keeps bold, dim and inverse."""

    def __init__(self):
        colour = 'NO_COLOR' not in os.environ
        self.reset = '\x1b[0m'
        self.bold = '\x1b[1m'
        self.dim = '\x1b[2m'
        self.inverse = '\x1b[7m'
        self.accent = ACCENT if colour else ''
        self.green = '\x1b[32m' if colour else ''
        self.yellow = '\x1b[33m' if colour else ''


def text_width(text):
    """Columns the text occupies: CJK and other wide characters take two."""
    width = 0
    for ch in text:
        if unicodedata.combining(ch) or ch in '​‌‍️':
            continue
        width += 2 if unicodedata.east_asian_width(ch) in ('W', 'F') else 1
    return width


def clip(text, width):
    """At most `width` columns of text, marking a cut with …."""
    if width <= 0:
        return ''
    if text_width(text) <= width:
        return text
    out, used = '', 0
    for ch in text:
        w = text_width(ch)
        if used + w > width - 1:
            break
        out += ch
        used += w
    return out + '…'


def clip_left(text, width):
    """Like clip, but keeps the end: for paths, whose file name matters most."""
    if text_width(text) <= width:
        return text
    out, used = '', 0
    for ch in reversed(text):
        w = text_width(ch)
        if used + w > width - 1:
            break
        out = ch + out
        used += w
    return '…' + out


def compose(parts, width, paint):
    """Styled (style, text) parts cut to `width` columns, and the columns used.

    Every drawn line goes through here, so none is wider than the terminal:
    a line that wrapped would break the line count the redraw relies on."""
    out, used = [], 0
    for style, text in parts:
        if not text:
            continue
        piece = clip(text, width - used)
        if not piece:
            break
        used += text_width(piece)
        out.append(f'{style}{piece}{paint.reset}' if style else piece)
    return ''.join(out), used


def box(rows, width, border, paint):
    """A rounded box around rows of parts, `width` columns wide in all."""
    inner = width - 4
    lines = [f'{border}╭{"─" * (width - 2)}╮{paint.reset}']
    for parts in rows:
        body, used = compose(parts, inner, paint)
        lines.append(f'{border}│{paint.reset} {body}{" " * (inner - used)} {border}│{paint.reset}')
    lines.append(f'{border}╰{"─" * (width - 2)}╯{paint.reset}')
    return lines


class Screen:
    """A block of lines drawn below the cursor and redrawn in place."""

    def __init__(self):
        self.height = 0

    def draw(self, lines):
        out = sys.stdout
        if self.height:
            out.write(f'\x1b[{self.height}A\r')
        out.write('\x1b[J' + '\n'.join(lines) + '\n')
        out.flush()
        self.height = len(lines)

    def clear(self):
        if self.height:
            sys.stdout.write(f'\x1b[{self.height}A\r\x1b[J')
            sys.stdout.flush()
        self.height = 0


class Keys:
    """Key presses from a terminal in cbreak mode, decoded to names or characters."""

    SEQUENCES = {b'A': 'up', b'B': 'down', b'C': 'right', b'D': 'left', b'H': 'home', b'F': 'end',
                 b'1~': 'home', b'7~': 'home', b'4~': 'end', b'8~': 'end', b'3~': 'delete', b'Z': 'shift-tab'}
    CONTROL = {b'\r': 'enter', b'\n': 'enter', b'\x7f': 'backspace', b'\x08': 'backspace', b'\t': 'tab',
               b'\x01': 'home', b'\x05': 'end', b'\x15': 'kill', b'\x10': 'up', b'\x0e': 'down'}

    def __init__(self, fd):
        self.fd = fd
        self.decoder = codecs.getincrementaldecoder('utf-8')('replace')

    def _byte(self, timeout=None):
        if timeout is not None and not select.select([self.fd], [], [], timeout)[0]:
            return None
        byte = os.read(self.fd, 1)
        if not byte:
            raise UpdateError('输入已结束，配置未完成。')
        return byte

    def read(self):
        byte = self._byte()
        if byte == b'\x1b':
            # A lone Esc, or the start of an arrow-key sequence that arrives
            # in the same burst. 50 ms tells them apart.
            follow = self._byte(0.05)
            if follow is None:
                return 'esc'
            if follow not in (b'[', b'O'):
                return None
            sequence = b''
            while True:
                more = self._byte(0.05)
                if more is None:
                    break
                sequence += more
                if 0x40 <= more[0] <= 0x7e:
                    break
            return self.SEQUENCES.get(sequence)
        if byte in self.CONTROL:
            return self.CONTROL[byte]
        if byte == b'\x04':
            raise UpdateError('输入已结束，配置未完成。')
        text = self.decoder.decode(byte)
        while not text:
            text = self.decoder.decode(self._byte())
        return text if text.isprintable() else None


class RawInput:
    """Key-by-key input with the cursor hidden; always restored on the way out."""

    def __enter__(self):
        import termios
        import tty
        self.termios = termios
        self.fd = sys.stdin.fileno()
        self.saved = termios.tcgetattr(self.fd)
        tty.setcbreak(self.fd)
        sys.stdout.write('\x1b[?25l')
        sys.stdout.flush()
        return Keys(self.fd)

    def __exit__(self, *exception):
        self.termios.tcsetattr(self.fd, self.termios.TCSADRAIN, self.saved)
        sys.stdout.write('\x1b[?25h')
        sys.stdout.flush()


class Tui:
    def __init__(self):
        self.paint = Paint()

    @staticmethod
    def width():
        columns = shutil.get_terminal_size((80, 24)).columns
        return max(24, min(columns - 1, 76))

    def line(self, parts):
        return compose(parts, self.width(), self.paint)[0]

    def header(self, title, rows):
        """The fixed box at the top of a page, printed once and left in place."""
        p = self.paint
        body = [[(p.bold, '✻ ' + title)]] + [[]] * bool(rows) + rows
        for line in box(body, self.width(), p.accent, p):
            say(line)

    def choose(self, title, options, default=0, hint='↑↓ 选择 · Enter 确认 · Esc 退出',
               numbered=True, note=None, footer=None):
        """Pick one of options [(label, detail)]. Returns its index, or None on Esc."""
        p = self.paint
        index = default
        label_width = max(text_width(label) for label, _ in options)
        screen = Screen()
        with RawInput() as keys:
            while True:
                lines = [self.line([(p.bold, ' ' + title)])] if title else []
                for i, (label, detail) in enumerate(options):
                    here = i == index
                    number = f'{i + 1}. ' if numbered else ''
                    text = f' {"❯" if here else " "} {number}{label}'
                    parts = [(p.accent + p.bold if here else '', text)]
                    if detail:
                        gap = ' ' * (label_width - text_width(label) + 3)
                        parts.append((p.accent if here else p.dim, gap + detail))
                    lines.append(self.line(parts))
                for extra in footer or []:
                    lines.append(self.line([(p.dim, '   ' + extra)]))
                if note:
                    lines.append(self.line([(p.yellow, ' ' + note)]))
                lines.append('')
                lines.append(self.line([(p.dim, ' ' + hint)]))
                screen.draw(lines)
                key = keys.read()
                if key in ('up', 'shift-tab'):
                    index = (index - 1) % len(options)
                elif key in ('down', 'tab'):
                    index = (index + 1) % len(options)
                elif key == 'enter':
                    break
                elif key == 'esc':
                    index = None
                    break
                elif numbered and key and key.isdigit() and 1 <= int(key) <= len(options):
                    index = int(key) - 1
                    break
        screen.clear()
        return index

    def text_input(self, label, value='', secret=False, hint='Enter 确认 · Esc 返回', placeholder=''):
        """Edit one line of text in a Claude Code style input box.

        Returns the stripped text, or None on Esc. A secret is drawn as •, so
        it never reaches the screen or the scrollback."""
        p = self.paint
        chars = list(value)
        cursor = len(chars)
        screen = Screen()
        with RawInput() as keys:
            while True:
                width = self.width()
                field = width - 6  # '│ > ' … ' │'
                shown = ['•'] * len(chars) if secret else chars
                start = 0
                while text_width(''.join(shown[start:cursor])) > field - 2:
                    start += 1
                at = shown[cursor] if cursor < len(shown) else ' '
                if chars:
                    parts = [('', ''.join(shown[start:cursor])), (p.inverse, at), ('', ''.join(shown[cursor + 1:]))]
                else:
                    parts = [(p.inverse, ' '), (p.dim, placeholder)]
                lines = [self.line([(p.bold, ' ' + label)])]
                lines += box([[(p.accent, '> ')] + parts], width, p.dim, p)
                # A secret shows only dots, and a long one scrolls inside the box,
                # so the count is the only way to tell a paste arrived whole.
                count = f'已输入 {len(chars)} 个字符 · ' if secret and chars else ''
                lines.append(self.line([(p.dim, '  ' + count + hint)]))
                screen.draw(lines)
                key = keys.read()
                if key == 'enter':
                    result = ''.join(chars).strip()
                    break
                if key == 'esc':
                    result = None
                    break
                if key == 'backspace' and cursor:
                    del chars[cursor - 1]
                    cursor -= 1
                elif key == 'delete' and cursor < len(chars):
                    del chars[cursor]
                elif key == 'left':
                    cursor = max(0, cursor - 1)
                elif key == 'right':
                    cursor = min(len(chars), cursor + 1)
                elif key == 'home':
                    cursor = 0
                elif key == 'end':
                    cursor = len(chars)
                elif key == 'kill':
                    del chars[:cursor]
                    cursor = 0
                elif key and len(key) == 1:
                    chars.insert(cursor, key)
                    cursor += 1
        screen.clear()
        return result

    def done(self, question, answer):
        """What an answered prompt collapses to, Claude Code style."""
        p = self.paint
        say(self.line([(p.dim, ' ' + question + ' '), (p.accent, '⎿ ' + answer)]))


def describe_access(source):
    url = source.get('url', '')
    if not url:
        return '未设置'
    if url.startswith('http'):
        return 'HTTPS · 令牌已保存（不显示）' if source.get('token') else 'HTTPS · 无令牌（公开仓库或凭据助手）'
    return 'SSH 部署密钥'


def summary_rows(config, target):
    source = config.get('source') or {}
    url = source.get('url', '')
    first = not (target / marker_file(config)).is_file()
    return [('仓库', redact(url) if url else '未设置'),
            ('分支', source.get('branch') or 'master'),
            ('访问', describe_access(source)),
            ('部署', clip_left(str(target), 48) + ('（还没有部署，将执行初次部署）' if first else ''))]


def ssh_hint(url):
    host = url.split(':')[0]
    return ['请确认服务器上已配置可读取该仓库的密钥，例如：',
            "  ssh-keygen -t ed25519 -f ~/.ssh/deploy_key -N ''",
            '  # 把 ~/.ssh/deploy_key.pub 加到仓库的 Deploy keys（只给读权限）',
            '  ssh -T ' + host]


def configure_tui(config, config_path):
    """The repository settings page. Returns the saved config, or None if
    the operator left without saving."""
    tui = Tui()
    p = tui.paint
    source = dict(config.get('source') or {})
    draft = {'url': source.get('url', ''), 'branch': source.get('branch') or 'master', 'token': source.get('token', '')}
    name = config.get('name') or '项目'
    tui.header(f'{name} 更新 · 仓库配置', [
        [(p.dim, clip_left(str(config_path), tui.width() - 4))],
        [(p.dim, '私有仓库推荐 SSH 部署密钥：服务器上不保存任何令牌。')],
    ])
    index, note = 0, None
    while True:
        https = draft['url'].startswith('http')
        items = ['url', 'branch'] + (['token'] if https else []) + ['save', 'cancel']
        rows = {
            'url': ('仓库地址', redact(draft['url']) if draft['url'] else '未填写'),
            'branch': ('分支', draft['branch']),
            'token': ('访问令牌', '已设置（不显示）' if draft['token'] else '未设置 · 公开仓库或凭据助手'),
            'save': ('保存', ''),
            'cancel': ('放弃修改', ''),
        }
        footer = []
        if draft['url'] and not https:
            footer = ['使用 SSH 地址，不需要令牌。']
        elif https:
            footer = ['HTTPS 令牌保存在配置文件里（权限 600），并会短暂出现在 git 的命令行上。']
        index = min(index, len(items) - 1)
        choice = tui.choose('', [rows[item] for item in items], default=index, numbered=False, note=note,
                            footer=footer, hint='↑↓ 选择 · Enter 编辑 · Esc 放弃')
        note = None
        if choice is None or items[choice] == 'cancel':
            tui.done('仓库配置', '没有保存修改')
            return None
        index = choice
        item = items[choice]
        if item == 'url':
            value = tui.text_input('仓库地址', draft['url'], placeholder='git@主机:组织/仓库.git 或 https://主机/组织/仓库.git')
            if value == '':
                note = '仓库地址不能为空。'
            elif value is not None and value != draft['url']:
                if draft['token'] and repository_host(value) != repository_host(draft['url']):
                    draft['token'] = ''
                    note = f'仓库主机变了（{repository_host(draft["url"]) or "未知"} → {repository_host(value) or "未知"}），原来的令牌不会带到新主机。'
                draft['url'] = value
        elif item == 'branch':
            value = tui.text_input('分支', draft['branch'])
            if value is not None:
                draft['branch'] = value or 'master'
        elif item == 'token':
            if draft['token']:
                action = tui.choose('访问令牌', [('输入新令牌', ''), ('清除已保存的令牌', '改为公开仓库或凭据助手'), ('返回', '')],
                                    hint='↑↓ 选择 · Enter 确认 · Esc 返回')
                if action == 1:
                    draft['token'] = ''
                    note = '令牌已清除，保存后生效。'
                if action != 0:
                    continue
            value = tui.text_input('访问令牌', '', secret=True,
                                   hint='Enter 确认 · Esc 返回 · 输入内容显示为 •')
            if value:
                draft['token'] = value
        elif item == 'save':
            if not draft['url']:
                note = '请先填写仓库地址。'
                continue
            if not draft['url'].startswith('http') or repository_host(draft['url']) != repository_host(source.get('url', '')):
                # A user name belongs to the host it was issued for, like the token.
                source.pop('username', None)
            source['url'] = draft['url']
            source['branch'] = draft['branch']
            if draft['url'].startswith('http') and draft['token']:
                source['token'] = draft['token']
            else:
                source.pop('token', None)
            config['source'] = source
            write_private_json(config_path, config)
            tui.done('仓库配置', '已保存（文件权限 600）')
            say(tui.line([(p.dim, f'   仓库 {redact(source["url"])} · 分支 {source["branch"]} · {describe_access(source)}')]))
            if not draft['url'].startswith('http'):
                for line in ssh_hint(draft['url']):
                    say(tui.line([(p.dim, '   ' + line)]))
            say('')
            return config


def configure(config, config_path):
    """The settings page where the terminal can draw one, line prompts elsewhere.
    Returns the saved config, or None if nothing was saved."""
    if tui_available():
        return configure_tui(config, config_path)
    return configure_lines(config, config_path)


CONFIRM_OPTIONS = [('不用，按以上配置更新', ''), ('修改仓库与访问方式', ''), ('退出', '')]
CONFIRM_ACTIONS = ['go', 'edit', 'quit']


def confirm_settings(config, target):
    """Asked at every interactive start: show what will be used, offer to change it.
    Returns 'go', 'edit' or 'quit'."""
    name = config.get('name') or '项目'
    rows = summary_rows(config, target)
    if tui_available():
        tui = Tui()
        p = tui.paint
        label = max(text_width(key) for key, _ in rows)
        tui.header(f'{name} 更新', [[(p.dim, f'{key}{" " * (label - text_width(key))}   '), ('', value)] for key, value in rows])
        choice = tui.choose('是否需要修改仓库配置、账号等？', CONFIRM_OPTIONS,
                            hint='↑↓ 选择 · Enter 确认 · 数字键直接选 · Esc 退出')
        action = 'quit' if choice is None else CONFIRM_ACTIONS[choice]
        tui.done('是否需要修改仓库配置、账号等？', CONFIRM_OPTIONS[CONFIRM_ACTIONS.index(action)][0])
        return action
    return confirm_lines(name, rows)


PLACEHOLDER_MARKS = ('replace-with', 'change-me', 'changeme')


def unfilled_keys(path):
    """Keys of an env file whose value is empty or still a template placeholder.

    Only the names are returned, never a value: this is shown on screen."""
    keys = []
    for line in path.read_text(encoding='utf-8', errors='replace').splitlines():
        line = line.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        key, value = line.split('=', 1)
        value = value.strip().strip('"\'').strip()
        if not value or any(mark in value.lower() for mark in PLACEHOLDER_MARKS):
            keys.append(key.strip())
    return keys


def open_editor(path):
    """$VISUAL / $EDITOR, else nano or vi; returns when the editor exits."""
    import shlex
    configured = os.environ.get('VISUAL') or os.environ.get('EDITOR')
    command = shlex.split(configured) if configured else None
    if not command:
        found = shutil.which('nano') or shutil.which('vi')
        if not found:
            warn(f'没有找到编辑器（nano / vi），请另开一个终端编辑 {path}。')
            return
        command = [found]
    subprocess.call([*command, str(path)])


REVIEW_OPTIONS = [('已核对，开始部署', ''), ('用编辑器打开', ''), ('暂停，稍后再运行本脚本继续', '')]
REVIEW_ACTIONS = ['go', 'edit', 'quit']


def review_prompt(env, created, hints, blanks):
    """Ask whether the env file is ready. Returns 'go', 'edit' or 'quit'."""
    head = f'{"已从模板生成" if created else "已存在"}（权限 600），启动前请核对。'
    lines = [f'· {hint}' for hint in hints]
    if blanks:
        shown = '、'.join(blanks[:10]) + (f' 等 {len(blanks)} 项' if len(blanks) > 10 else '')
        lines.append(f'为空或仍是占位值（不一定都要填）：{shown}')
    question = f'{env.name} 是否已核对完成？'
    if tui_available():
        tui = Tui()
        # Only short lines go in the box, which cuts what does not fit; the
        # hints are printed below it so the terminal wraps them instead.
        tui.header('初次部署 · 核对配置', [[('', clip_left(str(env), tui.width() - 6))], [(tui.paint.dim, head)]])
        for line in lines:
            say(' ' + line)
        say('')
        choice = tui.choose(question, REVIEW_OPTIONS, hint='↑↓ 选择 · Enter 确认 · 数字键直接选 · Esc 暂停')
        action = 'quit' if choice is None else REVIEW_ACTIONS[choice]
        tui.done(question, REVIEW_OPTIONS[REVIEW_ACTIONS.index(action)][0])
        return action
    say('')
    say('=== 初次部署 · 核对配置 ===')
    say(f'  {env}：{head}')
    for line in lines:
        say(f'  {line}')
    say(question)
    for i, (label, _) in enumerate(REVIEW_OPTIONS, 1):
        say(f'  {i}. {label}')
    while True:
        say('请输入序号：')
        answer = sys.stdin.readline()
        if answer == '':
            return 'quit'
        answer = answer.strip()
        if answer in ('1', '2', '3'):
            return REVIEW_ACTIONS[int(answer) - 1]
        say('请输入 1、2 或 3。')


def confirm_lines(name, rows):
    say('')
    say(f'=== {name} 更新 ===')
    for key, value in rows:
        say(f'  {key}：{value}')
    say('是否需要修改仓库配置、账号等？')
    for i, (label, _) in enumerate(CONFIRM_OPTIONS, 1):
        say(f'  {i}. {label}')
    while True:
        say('请输入序号（回车默认 1）：')
        answer = sys.stdin.readline()
        if answer == '':
            raise UpdateError('输入已结束，未执行更新。')
        answer = answer.strip() or '1'
        if answer in ('1', '2', '3'):
            return CONFIRM_ACTIONS[int(answer) - 1]
        say('请输入 1、2 或 3。')


def load_config(path):
    try:
        text = path.read_text(encoding='utf-8')
    except FileNotFoundError:
        raise UpdateError(f'未找到配置文件 {path}。请把它和脚本放在一起。')
    except PermissionError:
        # Earlier runs under sudo leave a root-owned config with mode 600.
        raise UpdateError(f'无法读取 {path}（权限不足）。上次是用 sudo 运行的话，这次也用 sudo。')
    try:
        config = json.loads(text)
    except json.JSONDecodeError as error:
        raise UpdateError(f'配置文件 {path} 不是合法 JSON：{error}')
    if not isinstance(config, dict):
        raise UpdateError(f'配置文件 {path} 的顶层必须是一个对象。')
    return config


def marker_file(config):
    return (config.get('require', {}).get('files') or ['compose.yaml'])[0]


def tools_directory(config):
    """Where the script and its config live inside the deployment; '' is the project root."""
    value = (config.get('target', {}).get('toolsDirectory', 'deploy') or '').strip().strip('/')
    if value and not safe_relative(value):
        raise UpdateError(f'target.toolsDirectory 必须是项目里的相对路径：{value}')
    return value


def safe_relative(name):
    path = PurePosixPath(name)
    return bool(name) and not path.is_absolute() and '..' not in path.parts and '\\' not in name


def resolve_target(script_directory, config):
    """Next to the script on a first run, or the project the script lives in."""
    if (script_directory / marker_file(config)).is_file():
        return script_directory  # an older layout kept the script in the project root
    tools = tools_directory(config)
    if tools:
        depth = len(PurePosixPath(tools).parts)
        if len(script_directory.parents) >= depth:
            project = script_directory.parents[depth - 1]
            if project / tools == script_directory and (project / marker_file(config)).is_file():
                return project
    name = config.get('target', {}).get('directory') or config.get('name', 'deployment')
    return script_directory / name


def describes(config, target):
    """Whether a config found next to a project is the one for that project."""
    name = config.get('target', {}).get('directory') or config.get('name', 'deployment')
    return name == target.name


def is_our_script(path):
    try:
        return SIGNATURE in path.read_text(encoding='utf-8', errors='replace')[:4000]
    except OSError:
        return False


def is_inside(place, target):
    place, target = place.resolve(), target.resolve()
    return place == target or target in place.parents


def is_our_config(path, target, place):
    try:
        config = load_config(path)
    except UpdateError:
        return False
    # Inside the project any update.config.json is ours; next to it, only one
    # that names this project (another deployment may sit in the same place).
    return is_inside(place, target) or describes(config, target)


def references(text, name):
    """Whether an env file uses this root-level path as a value (COMPOSE_FILE=compose.yaml:compose.https.yaml).

    Only the values of KEY=VALUE lines count, split into path entries;
    comments and deploy/<name> do not.
    """
    wanted = {name, './' + name}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        value = line.split('=', 1)[1].strip().strip('"\'')
        if wanted & set(re.split(r'[:;,\s]+', value)):
            return True
    return False


def adopt_legacy_source(config, config_path, target):
    """Take over the repository settings from where earlier versions kept them.

    Older layouts kept the operator's config in the project root, and the one
    the operator started from sits next to the project. After an update the
    repository's blank template may be all there is in deploy/, so without
    this the next run would ask for the repository address and token again.
    Only the source section is taken; everything else follows the new version.
    """
    if configured(config):
        return None
    tools = tools_directory(config)
    candidates = []
    for name in (CONFIG_NAME, *LEGACY_CONFIG_NAMES):
        candidates += [target / name, target.parent / name]
        if tools:
            candidates.append(target / tools / name)
    for candidate in candidates:
        if not candidate.is_file() or candidate.resolve() == config_path.resolve():
            continue
        if not os.access(candidate, os.R_OK):
            raise UpdateError(f'无法读取 {candidate}（权限不足），里面可能有仓库地址和令牌。上次是用 sudo 运行的话，这次也用 sudo。')
        if not is_our_config(candidate, target, candidate.parent):
            continue
        other = load_config(candidate)
        if configured(other):
            config['source'] = operator_source(config.get('source'), other['source'])
            say(f'沿用 {candidate} 里的仓库配置。')
            return candidate
    return None


SOURCE_FIELDS = ('url', 'branch', 'subdirectory', 'username', 'token')


def operator_source(template, operator):
    """The template's source section with the operator's own choices filled in.

    Only the fields the operator sets are carried over; the explanatory
    comment comes from the new version, so it never points at old paths.
    """
    merged = dict(template or {})
    for key in SOURCE_FIELDS:
        merged.pop(key, None)
        if operator and key in operator:
            merged[key] = operator[key]
    return merged


def find_legacy_config(script_directory):
    """For a script in deploy/ whose own config is missing (a hand-merged update package).

    Earlier layouts kept the config in the project root, with another copy
    next to the project. Returns the first readable one that belongs here.
    """
    target = resolve_target(script_directory, {})
    if target.parent != script_directory.parent and target != script_directory.parent:
        return None
    names = (CONFIG_NAME, *LEGACY_CONFIG_NAMES)
    for candidate in [place / name for name in names for place in (target, target.parent)]:
        if not candidate.is_file():
            continue
        if not os.access(candidate, os.R_OK):
            raise UpdateError(f'无法读取 {candidate}（权限不足），里面可能有仓库地址和令牌。上次是用 sudo 运行的话，这次也用 sudo。')
        if is_our_config(candidate, target, candidate.parent):
            return candidate
    return None


def run_hint(script):
    """The command to run a script again, relative to where the operator is when that is shorter."""
    try:
        shown = os.path.relpath(script)
    except ValueError:  # another drive on Windows
        shown = str(script)
    if shown.startswith('..'):
        shown = str(script)
    return f'python3 {shown}'


def report_status(journal_path):
    record = read_journal(journal_path)
    if not record:
        say('这个部署还没有用本脚本运行过，或记录不可读。')
        return 0
    say(f'上次运行：{record.get("updated", record.get("started", "?"))}  状态：{record.get("state")}')
    for key, label in (('snapshot', '旧版本'), ('backup', '备份'), ('error', '错误')):
        if record.get(key):
            say(f'{label}：{record[key]}')
    if record.get('state') not in FINAL_STATES:
        say('上次运行没有正常结束，部署可能停在中途。请检查 docker compose ps 后再重新运行本脚本。')
        return 2
    return 0


def main(argv=None):
    ensure_utf8_output()
    parser = argparse.ArgumentParser(description='从 git 仓库部署或更新一个 Docker Compose 项目。')
    parser.add_argument('--config', help=f'配置文件路径，默认为脚本同目录的 {CONFIG_NAME}')
    parser.add_argument('--project', help='原部署使用的 Compose 项目名（原来用 docker compose -p 时需要）')
    parser.add_argument('--dry-run', action='store_true', help='只显示会执行的操作，不做任何改动')
    parser.add_argument('--status', action='store_true', help='报告上次运行的结果并退出')
    parser.add_argument('--configure', action='store_true', help='重新设置代码仓库地址与访问方式')
    parser.add_argument('-y', '--yes', action='store_true', help='不询问是否修改配置，直接按现有配置更新')
    arguments = parser.parse_args(argv)

    global HINT
    script = Path(__file__).resolve()
    HINT = run_hint(script)
    config_path = Path(arguments.config).resolve() if arguments.config else script.parent / CONFIG_NAME

    try:
        if not arguments.config and not config_path.exists():
            # A hand-merged update package brings deploy/deploy.py but not the
            # config: use the one an older layout left, and it gets placed in
            # deploy/ (and the old copies tidied) after a successful run.
            # The same directory under the name used before the rename comes
            # first: /opt/update.config.json next to a new /opt/deploy.py.
            beside = [script.parent / name for name in LEGACY_CONFIG_NAMES if (script.parent / name).is_file()]
            legacy = beside[0] if beside else find_legacy_config(script.parent)
            if legacy is None:
                raise UpdateError(
                    f'未找到配置文件 {config_path}，项目根目录和上一级目录里也没有可用的 {CONFIG_NAME}。'
                    f'请把 {CONFIG_NAME} 放进这个目录。')
            config = load_config(legacy)
            say(f'沿用 {legacy} 里的配置。')
        else:
            config = load_config(config_path)
        target = resolve_target(script.parent, config).resolve()
        adopt_legacy_source(config, config_path, target)
        state = state_directory(target)
        journal = state / 'journal.json'
        if arguments.status:
            return report_status(journal)

        if arguments.configure:
            if arguments.dry_run:
                raise UpdateError('--configure 要把配置写进磁盘，和 --dry-run 的「不改动任何文件」相抵。去掉其中一个。')
            configure(config, config_path)
            return 0
        if not configured(config):
            # First run: ask instead of making the operator hand-edit JSON.
            # Asking would end in a write, so --dry-run must refuse here rather
            # than prompt: its whole promise is that nothing on disk changes.
            if arguments.dry_run:
                raise UpdateError(
                    '还没有设置代码仓库，而 --dry-run 不会写配置文件。'
                    f'请先运行 {HINT} --configure，或直接编辑 {config_path} 的 source.url 和 source.branch。')
            # Without a terminal there is nobody to ask, so fail rather than
            # hang — this may be running from cron or a provisioning script.
            if not interactive():
                raise UpdateError(
                    f'还没有设置代码仓库。请在终端里运行 {HINT} --configure，'
                    f'或直接编辑 {config_path} 的 source.url 和 source.branch。')
            config = configure(config, config_path)
            if config is None:
                raise UpdateError('没有保存仓库配置，未执行更新。')
        elif arguments.dry_run:
            # Nothing may be written, so there is nothing to offer; just say
            # which settings the dry run is using.
            for key, value in summary_rows(config, target):
                say(f'{key}：{value}')
        elif interactive() and not arguments.yes:
            # Every interactive run starts by showing what it will use and
            # offering to change it. Cron and pipes are never asked: there is
            # nobody to answer, and a question would hang them.
            while True:
                action = confirm_settings(config, target)
                if action == 'go':
                    break
                if action == 'quit':
                    say('已退出，未执行更新。')
                    return 0
                config = configure(config, config_path) or config

        previous = read_journal(journal)
        if previous.get('state') and previous['state'] not in FINAL_STATES:
            warn(f'上一次运行停在 {previous["state"]} 状态，可能被中断。')
            warn('请先运行 docker compose ps 确认服务状态，必要时参考：' + str(previous.get('snapshot') or previous.get('backup') or '(无)'))

        with Lock(state / 'update.lock'):
            docker = Docker(project=arguments.project, dry_run=arguments.dry_run)
            deployer = Deployer(target, config, docker, journal, script, config_path,
                                dry_run=arguments.dry_run, assume_yes=arguments.yes)
            stage = target.parent / f'.{target.name}.incoming-{deployer.stamp}'
            try:
                # A first deployment that stopped for the env file (or whose
                # start failed) carries on from there, with the files already in
                # place, instead of being taken for an update with nothing running.
                if (target / marker_file(config)).is_file() and deployer.unfinished_first_deploy(previous):
                    deployer.resume_first_deploy()
                    return 0

                deployer.note('fetching')
                source = Source(config.get('source'), docker)
                deployer.record['source'] = source.fetch(stage)
                stage_root = source.root(stage) if not arguments.dry_run else stage

                if not (target / marker_file(config)).is_file():
                    deployer.deploy_fresh(stage_root)
                    return 0

                deployer.note('checking')
                deployer.check_preconditions()
                deployer.back_up()
                deployer.snapshot_previous()
                deployer.merge_new_version(stage_root)
                deployer.place_self(stage_root)
                deployer.tag_rollback_images()
                try:
                    deployer.build_and_recreate()
                    deployer.verify()
                except UpdateError as error:
                    deployer.roll_back(str(error))
                    raise
                deployer.finish()
                deployer.tidy()
            finally:
                if stage.exists():
                    shutil.rmtree(stage, ignore_errors=True)
        return 0
    except UpdateError as error:
        warn(str(error))
        return 1
    except KeyboardInterrupt:
        warn(f'已中断。请运行 {HINT} --status 查看停在哪一步。')
        return 130


if __name__ == '__main__':
    sys.exit(main())
