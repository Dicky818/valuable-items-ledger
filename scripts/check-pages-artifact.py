"""Check the two Pages entry points and local asset URLs, without serving the site."""
import json
import sys
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin, urlsplit


class Resources(HTMLParser):
    def __init__(self):
        super().__init__()
        self.refs = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'script' and attrs.get('src'):
            self.refs.append(('script', attrs['src']))
        if tag == 'link' and attrs.get('rel') in {'stylesheet', 'modulepreload', 'icon', 'manifest'}:
            self.refs.append((attrs['rel'], attrs.get('href', '')))


def require(condition, reason):
    if not condition:
        raise SystemExit(reason)


root = Path(sys.argv[1]).resolve()
base = sys.argv[2]
require(base.startswith('/') and base.endswith('/') and not base.startswith('//'), 'invalid Pages base path')


def asset(page, ref):
    result = urlsplit(urljoin('https://pages.invalid' + base + page, ref))
    require(result.netloc == 'pages.invalid' and result.path.startswith(base), f'asset outside Pages site: {ref}')
    path = (root / result.path[len(base):]).resolve()
    require(path.is_relative_to(root) and path.is_file() and path.stat().st_size, f'missing asset: {ref}')
    return path


for entry in ('index.html', 'recycle/index.html', 'auth/index.html', 'private/index.html'):
    html = (root / entry).read_text()
    require('%VITE_' not in html and '/manus-storage/' not in html and '/__manus__/' not in html, f'unresolved host dependency: {entry}')
    parser = Resources()
    parser.feed(html)
    for kind in ('script', 'stylesheet'):
        require(any(t == kind for t, _ in parser.refs), f'no {kind} in {entry}')
    for kind, ref in parser.refs:
        if kind == 'icon' and ref.startswith('data:image/'):
            continue
        resource = asset(entry, ref)
        if kind == 'manifest':
            doc = json.loads(resource.read_text())
            for icon in doc.get('icons', []):
                asset(resource.relative_to(root).as_posix(), icon['src'])

for f in root.rglob('*'):
    names = f.relative_to(root).parts
    require(not f.is_symlink() and not any(n in {'.git', '.github', 'server', 'node_modules', 'drizzle', '__manus__'} or n.startswith('.env') for n in names), f'unexpected artifact entry: {f}')
    require(not any(n.lower() in {'attachments', 'ledger.json', 'migration-status.json', '.dev.vars', '.wrangler'} for n in names), f'private vault file in public build: {f}')
    require(f.suffix.lower() not in {'.map', '.sql', '.pem', '.key', '.db', '.sqlite', '.ts', '.tsx', '.zip', '.csv'}, f'non-public file: {f}')
print(f'Pages artifact OK: home, recycle, private, auth callback, public assets ({base})')
