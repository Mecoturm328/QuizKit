"""Build a complete release: the app plus the scripts needed to deploy it and to
move its data. Never package local deployment data or credentials.

Unlike the update package (an overlay for an existing deployment, which deliberately leaves
compose.yaml and .env alone) this is what someone unpacks on a fresh machine:

    unzip QuizKit-<版本>-release.zip && cd QuizKit && ./deploy/start.sh

    python3 scripts/build-release-package.py
"""
from pathlib import Path, PurePosixPath
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
from hashlib import sha256
from datetime import date
import json
import tempfile

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))['version']
OUT = ROOT / 'release'
# ASCII only: GitHub normalises non-ASCII release asset names, and the
# Chinese names all collapsed to the same thing and collided on upload.
ARCHIVE = OUT / f'QuizKit-{VERSION}-release.zip'
PREFIX = 'QuizKit/'

# Deployment: what a first install needs. deploy/start.sh / deploy/start.ps1
# generate .env (in the project root) with a fresh database password, so .env
# itself is never shipped. Every operations script lives in deploy/.
DEPLOY_FILES = [
    'Dockerfile', '.dockerignore', 'compose.yaml', '.env.example',
    'deploy/start.sh', 'deploy/start.ps1',
    # Optional HTTPS front end, switched on by deploy/enable-https.sh.
    'deploy/compose.https.yaml', 'deploy/Caddyfile', 'deploy/enable-https.sh',
]
# Updating an existing install in place.
UPDATE_FILES = ['deploy/deploy.py', 'deploy/deploy.config.json', '更新说明.txt']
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
             'release', 'update', 'aws-migration'}
BANNED_SUFFIXES = {'.key', '.dump', '.zip', '.sha256'}

STAMP = (date.today().year, date.today().month, date.today().day, 0, 0, 0)


def digest(data):
    return sha256(data).hexdigest()


sources = [ROOT / name for name in DEPLOY_FILES + UPDATE_FILES + BUILD_FILES + DOC_FILES]
for folder in APP_DIRS + MIGRATION_DIRS:
    directory = ROOT / folder
    assert directory.is_dir(), f'missing directory {folder}; run pnpm build first'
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
for required in ['dist/index.html', 'compose.yaml', 'deploy/start.sh', 'deploy/start.ps1',
                 'deploy/deploy.py', 'deploy/deploy.config.json',
                 'server/index.mjs', 'server/schema.sql',
                 'migration/Export-QuizKitMigration.ps1',
                 'migration/Restore-QuizKitMigration.sh',
                 'migration/counts.sql', 'migration/AWS迁移指南.md']:
    assert PREFIX + required in entries, f'release package is missing {required}'

manifest = {
    'version': VERSION,
    'kind': 'full-release',
    'containsUserData': False,
    'instructions': 'Unpack, enter the QuizKit directory, then run ./deploy/start.sh on Linux/macOS or '
                    '.\\deploy\\start.ps1 on Windows. The first start writes a random database password '
                    'to .env in the project root. To bring data over from an existing deployment, see '
                    'migration/AWS迁移指南.md.',
    'deployment': DEPLOY_FILES,
    'migration': sorted(name[len(PREFIX):] for name in entries if name.startswith(PREFIX + 'migration/')),
    'files': [{'path': name, 'bytes': len(data), 'sha256': digest(data)}
              for name, data in sorted(entries.items())],
}
entries['release-manifest.json'] = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode()

OUT.mkdir(exist_ok=True)
with ZipFile(ARCHIVE, 'w', compression=ZIP_DEFLATED, compresslevel=9) as z:
    for name, data in sorted(entries.items()):
        info = ZipInfo(name, date_time=STAMP)
        info.create_system = 3
        info.external_attr = (0o100755 if name.endswith('.sh') or name.endswith('deploy/deploy.py') else 0o100644) << 16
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
            if name.endswith('.sh') or name.endswith('deploy/deploy.py'):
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
