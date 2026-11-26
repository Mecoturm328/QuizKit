"""Build a complete release: the app plus the scripts needed to deploy it and to
move its data. Never package local deployment data or credentials.

Unlike 更新包 (an overlay for an existing deployment, which deliberately leaves
compose.yaml and .env alone) this is what someone unpacks on a fresh machine:

    unzip QuizKit_发布包.zip && cd QuizKit && ./start.sh

    python3 scripts/build-release-package.py
"""
from pathlib import Path, PurePosixPath
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
from hashlib import sha256
from datetime import date
import json
import tempfile

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / '发布包'
ARCHIVE = OUT / 'QuizKit_发布包.zip'
PREFIX = 'QuizKit/'

# Deployment: what a first install needs. start.sh / start.ps1 generate .env
# with a fresh database password, so .env itself is never shipped.
DEPLOY_FILES = [
    'Dockerfile', '.dockerignore', 'compose.yaml', '.env.example',
    'start.sh', 'start.ps1',
]
# Updating an existing install in place.
UPDATE_FILES = ['update.sh', 'update.ps1', '更新说明.txt']
# Building and running from source.
BUILD_FILES = [
    'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'index.html',
    'vite.config.js', '.gitignore', 'scripts/dev.mjs', 'scripts/format.mjs',
]
DOC_FILES = ['README.md', 'CLAUDE.md']
# Application code, the built front end, and the tests that verify a deployment.
APP_DIRS = ['src', 'server', 'public', 'dist', 'tests']
# Data migration: export on the old host, restore on the new one.
MIGRATION_DIRS = ['migration']

# Nothing under these names may ever enter the archive.
PROTECTED = {'.env', '.data', '.qa-data', 'data', 'backups', 'node_modules',
             '更新包', '迁移到AWS', '发布包'}
BANNED_SUFFIXES = {'.key', '.dump', '.zip', '.sha256'}

VERSION = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))['version']
STAMP = (date.today().year, date.today().month, date.today().day, 0, 0, 0)


def digest(data):
    return sha256(data).hexdigest()


sources = [ROOT / name for name in DEPLOY_FILES + UPDATE_FILES + BUILD_FILES + DOC_FILES]
for folder in APP_DIRS + MIGRATION_DIRS:
    directory = ROOT / folder
    assert directory.is_dir(), f'缺少目录 {folder}，请先运行 pnpm build'
    sources += sorted(p for p in directory.rglob('*') if p.is_file())

entries = {}
for path in sources:
    assert path.is_file() and not path.is_symlink(), path
    name = path.relative_to(ROOT).as_posix()
    parts = PurePosixPath(name).parts
    assert not (set(parts) & PROTECTED), name
    assert '..' not in parts and not name.startswith('/'), name
    assert path.name != '.DS_Store' and path.suffix not in BANNED_SUFFIXES, name
    entries[PREFIX + name] = path.read_bytes()

# A release is only usable if the front end was built and both halves of the
# migration tooling are present.
for required in ['dist/index.html', 'compose.yaml', 'start.sh', 'start.ps1',
                 'server/index.mjs', 'server/schema.sql',
                 'migration/Export-QuizKitMigration.ps1',
                 'migration/Restore-QuizKitMigration.sh',
                 'migration/counts.sql', 'migration/AWS迁移指南.md']:
    assert PREFIX + required in entries, f'发布包缺少 {required}'

manifest = {
    'version': VERSION,
    'kind': 'full-release',
    'containsUserData': False,
    'instructions': '解压后进入 QuizKit 目录，Linux/macOS 运行 ./start.sh，Windows 运行 .\\start.ps1。'
                    '首次启动会生成随机数据库密码并写入 .env。迁移已有数据见 migration/AWS迁移指南.md。',
    'deployment': DEPLOY_FILES,
    'migration': sorted(name[len(PREFIX):] for name in entries if name.startswith(PREFIX + 'migration/')),
    'files': [{'path': name, 'bytes': len(data), 'sha256': digest(data)}
              for name, data in sorted(entries.items())],
}
entries['发布清单.json'] = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode()

OUT.mkdir(exist_ok=True)
with ZipFile(ARCHIVE, 'w', compression=ZIP_DEFLATED, compresslevel=9) as z:
    for name, data in sorted(entries.items()):
        info = ZipInfo(name, date_time=STAMP)
        info.create_system = 3
        info.external_attr = (0o100755 if name.endswith('.sh') else 0o100644) << 16
        info.compress_type = ZIP_DEFLATED
        z.writestr(info, data)

# Verify by unpacking: every file must arrive byte-for-byte and no credential
# or local data may appear. The executable bit is checked on the archive entry
# rather than on the extracted file, because zipfile.extractall does not apply
# stored permissions — unzip(1) and Docker builds do.
with tempfile.TemporaryDirectory(prefix='quizkit-release-check-') as directory:
    target = Path(directory)
    with ZipFile(ARCHIVE) as z:
        assert z.testzip() is None
        assert len(z.namelist()) == len(entries)
        for name in entries:
            if name.endswith('.sh'):
                assert (z.getinfo(name).external_attr >> 16) & 0o111, f'{name} 未标记为可执行'
        z.extractall(target)
    for name, data in entries.items():
        assert (target / name).read_bytes() == data, name
    for forbidden in ['QuizKit/.env', 'QuizKit/.data', 'QuizKit/.qa-data',
                      'QuizKit/node_modules', 'QuizKit/master.key']:
        assert not (target / forbidden).exists(), forbidden

checksum = digest(ARCHIVE.read_bytes())
ARCHIVE.with_suffix('.sha256').write_text(f'{checksum}  {ARCHIVE.name}\n')
print(json.dumps({'archive': str(ARCHIVE), 'version': VERSION,
                  'files': len(entries), 'bytes': ARCHIVE.stat().st_size, 'sha256': checksum,
                  'contains_user_data': False, 'verified': True}, ensure_ascii=False))
