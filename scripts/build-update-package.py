"""Package application files only; never distribute deployment data or credentials."""
from pathlib import Path, PurePosixPath
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
from hashlib import sha256
import json
import tempfile

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))['version']
OUT = ROOT / 'update'
# ASCII only: GitHub normalises non-ASCII release asset names.
ARCHIVE = OUT / f'QuizKit-{VERSION}-update.zip'
TOP_FILES = [
    'Dockerfile', '.dockerignore', '.gitignore', 'index.html', 'vite.config.js',
    'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'README.md',
    'deploy/deploy.py', '更新说明.txt', 'scripts/dev.mjs',
    'scripts/format.mjs', 'CLAUDE.md',
    'deploy/start.sh', 'deploy/start.ps1',
    # HTTPS lives in its own compose file precisely because this package leaves
    # compose.yaml alone: the overlay, its Caddyfile and the switch all ship here.
    'deploy/compose.https.yaml', 'deploy/Caddyfile', 'deploy/enable-https.sh',
]
# deploy/deploy.config.json is deliberately left out: in a deployment it holds
# the operator's repository address and token, and the blank template would
# overwrite them when this package is merged over the project by hand. The
# name used before the rename (update.config.json) is kept out for the same reason.
APP_DIRS = ['src', 'server', 'public', 'dist', 'tests']
PROTECTED = {'.env', '.data', '.qa-data', 'data', 'backups', 'node_modules',
             'compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml',
             'deploy.config.json', 'update.config.json'}

def digest(data):
    return sha256(data).hexdigest()

files = [ROOT / name for name in TOP_FILES]
for folder in APP_DIRS:
    files += sorted(p for p in (ROOT / folder).rglob('*') if p.is_file())
entries = {}
for path in files:
    assert path.is_file() and not path.is_symlink(), path
    name = path.relative_to(ROOT).as_posix()
    parts = PurePosixPath(name).parts
    assert not (set(parts) & PROTECTED), name
    assert '..' not in parts and not name.startswith('/'), name
    assert path.name != '.DS_Store' and path.suffix not in {'.key', '.dump', '.zip'}, name
    entries[name] = path.read_bytes()
assert 'dist/index.html' in entries and 'src/PracticeSidebar.jsx' in entries
assert 'src/PracticeAccuracy.jsx' in entries and 'server/practice.mjs' in entries

manifest = {
    'version': VERSION,
    'kind': 'application-only-overlay',
    'instructions': 'Merge over the existing project directory. The original .env, Compose configuration, database and volumes are left untouched.',
    'files': [{'path': name, 'bytes': len(data), 'sha256': digest(data)}
              for name, data in sorted(entries.items())],
}
entries['update-manifest.json'] = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode()
OUT.mkdir(exist_ok=True)
with ZipFile(ARCHIVE, 'w', compression=ZIP_DEFLATED, compresslevel=9) as z:
    for name, data in sorted(entries.items()):
        info = ZipInfo(name)
        info.date_time = (2026, 11, 8, 0, 0, 0)
        info.create_system = 3
        info.external_attr = (0o100755 if name.endswith('.sh') or name.endswith('deploy/deploy.py') else 0o100644) << 16
        info.compress_type = ZIP_DEFLATED
        z.writestr(info, data)

# Verify real overlay extraction preserves every protected fixture byte-for-byte.
with tempfile.TemporaryDirectory(prefix='quizkit-overlay-check-') as directory:
    target = Path(directory)
    sentinels = ['.env', 'compose.yaml', 'compose.override.yaml', '.data/master.key',
                 'deploy/deploy.config.json', 'deploy/update.config.json',
                 '.data/postgres/PG_VERSION', 'data/master.key', 'backups/previous.dump',
                 'node_modules/local-placeholder']
    before = {}
    for name in sentinels:
        path = target / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(('KEEP EXISTING ' + name).encode())
        before[name] = digest(path.read_bytes())
    for name in ['src/main.jsx', 'dist/index.html']:
        path = target / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text('old application file')
    with ZipFile(ARCHIVE) as z:
        assert z.testzip() is None
        assert len(z.namelist()) == len(entries)
        z.extractall(target)
    for name, expected in before.items():
        assert digest((target / name).read_bytes()) == expected, name
    for name, data in entries.items():
        assert (target / name).read_bytes() == data, name

checksum = digest(ARCHIVE.read_bytes())
ARCHIVE.with_suffix('.sha256').write_text(f'{checksum}  {ARCHIVE.name}\n')
print(json.dumps({'archive': str(ARCHIVE), 'files': len(entries), 'bytes': ARCHIVE.stat().st_size,
                  'sha256': checksum, 'overlay_preservation': 'passed'}, ensure_ascii=False))
