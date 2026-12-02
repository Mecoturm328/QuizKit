"""Build a migration toolkit, never a backup of the developer's local data."""
from pathlib import Path, PurePosixPath
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
from hashlib import sha256
import json

root = Path(__file__).resolve().parents[1]
VERSION = json.loads((root / 'package.json').read_text(encoding='utf-8'))['version']
out = root / 'aws-migration'
out.mkdir(exist_ok=True)
entries = {}

def add(source, target):
    assert source.is_file() and not source.is_symlink(), source
    parts = PurePosixPath(target).parts
    assert not set(parts).intersection({'.env', '.data', '.qa-data', 'node_modules', 'backups', 'release', 'update', 'aws-migration'}), target
    assert source.suffix not in {'.dump', '.key', '.zip'} and source.name != '.DS_Store', source
    entries[target] = source.read_bytes()

top = ['Dockerfile', '.dockerignore', '.gitignore', '.env.example', 'compose.yaml',
       'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'index.html',
       'vite.config.js', 'README.md', 'CLAUDE.md', '更新说明.txt',
       'deploy/start.sh', 'deploy/start.ps1', 'deploy/deploy.py', 'deploy/deploy.config.json',
       'deploy/compose.https.yaml', 'deploy/Caddyfile', 'deploy/enable-https.sh']
for name in top:
    add(root / name, 'aws/QuizKit/' + name)
for folder in ['src', 'server', 'public', 'dist', 'tests', 'migration']:
    for p in sorted((root / folder).rglob('*')):
        if p.is_file():
            add(p, 'aws/QuizKit/' + p.relative_to(root).as_posix())
# package.json is shipped and declares both scripts, so both files must come too.
for name in ['dev.mjs', 'format.mjs']:
    add(root / 'scripts' / name, 'aws/QuizKit/scripts/' + name)
for name in ['Export-QuizKitMigration.ps1', 'counts.sql']:
    add(root / 'migration' / name, 'windows/' + name)
add(root / 'migration/AWS迁移指南.md', 'AWS迁移指南.md')
manifest = {'version': VERSION, 'containsUserData': False,
            'files': [{'path': name, 'bytes': len(data), 'sha256': sha256(data).hexdigest()}
                      for name, data in sorted(entries.items())]}
entries['migration-manifest.json'] = (json.dumps(manifest, ensure_ascii=False, indent=2)+'\n').encode()
# ASCII only: GitHub normalises non-ASCII release asset names.
archive = out / f'QuizKit-{VERSION}-aws-migration.zip'
with ZipFile(archive, 'w', compression=ZIP_DEFLATED, compresslevel=9) as z:
    for name, data in sorted(entries.items()):
        info = ZipInfo(name, date_time=(2026, 11, 8, 0, 0, 0))
        info.create_system = 3
        info.external_attr = (0o100755 if name.endswith('.sh') or name.endswith('deploy/deploy.py') else 0o100644) << 16
        info.compress_type = ZIP_DEFLATED
        z.writestr(info, data)
with ZipFile(archive) as z:
    assert z.testzip() is None
    assert z.read('windows/Export-QuizKitMigration.ps1').startswith(b'\xef\xbb\xbf')
    assert all(z.read(name) == data for name, data in entries.items())
archive.with_suffix('.sha256').write_text(sha256(archive.read_bytes()).hexdigest()+'  '+archive.name+'\n')
print(json.dumps({'archive': str(archive), 'files': len(entries), 'bytes': archive.stat().st_size,
                  'contains_user_data': False, 'verified': True}, ensure_ascii=False))
