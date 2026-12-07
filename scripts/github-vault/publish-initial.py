#!/usr/bin/env python3
"""First import only. Validate before creating a private, single-commit Git snapshot."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

import vault

REPOSITORY = 'Dicky818/valuable-items-ledger-data'
REPO_ID, OWNER_ID = 1487713996, 285134635
BASELINE = '051db218a75135184b1e4d3d22482604ad15477f'
REMOTE = 'https://github.com/' + REPOSITORY + '.git'
SOURCE_TREE = Path(__file__).resolve().parents[2]


def ensure(value, reason):
    if not value:
        raise ValueError(reason)


def command(args, cwd=None):
    env = {**os.environ, 'GIT_TERMINAL_PROMPT':'0', 'GIT_CONFIG_NOSYSTEM':'1', 'GIT_CONFIG_GLOBAL':os.devnull,
           'GIT_LFS_SKIP_SMUDGE':'1', 'GIT_TRACE':'0', 'GIT_TRACE_CURL':'0', 'GIT_CURL_VERBOSE':'0'}
    result = subprocess.run(args, cwd=cwd, env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=300, check=False)
    ensure(result.returncode == 0, 'Git/GitHub operation failed; no force push or automatic retry. Check permissions and remote state.')
    return result.stdout.decode('utf-8')


def api(suffix):
    return json.loads(command(['gh','api','--hostname','github.com',suffix]))


def verify_target():
    r = 'repos/' + REPOSITORY
    meta = api(r)
    ensure(meta.get('id') == REPO_ID and meta.get('owner',{}).get('id') == OWNER_ID and meta.get('full_name') == REPOSITORY
           and meta.get('private') is True and meta.get('visibility')=='private' and meta.get('has_pages') is False
           and meta.get('archived') is False and meta.get('default_branch') == 'main', 'Repository identity, visibility, or Pages settings changed.')
    ensure(api('user').get('id') == OWNER_ID, 'Expected GitHub owner session required.')
    ensure([x.get('id') for x in api(r+'/collaborators?per_page=100')] == [OWNER_ID], 'Unexpected collaborators.')
    ensure(not api(r+'/invitations?per_page=100'), 'Repository has pending invitations.')
    ensure(api(r+'/git/ref/heads/main')['object']['sha'] == BASELINE, 'Refusing to overwrite an existing or changed vault.')


def load(root, owner, uuid):
    ensure(root != SOURCE_TREE and SOURCE_TREE not in root.parents, 'Use a new, private export directory outside the public source checkout.')
    location, doc = vault.load_document(root)
    ensure(len((json.dumps(doc,ensure_ascii=False,separators=(',',':'),allow_nan=False)+'\n').encode('utf-8')) <= 4*1024*1024, 'JSON exceeds the current Pages reader limit; do not switch.')
    refs = vault.validate(doc,owner,uuid)
    vault.check_attachments(location,refs)
    ensure(len(doc['tables']['users']) == 1 and len(doc['tables']['items']) > 0, 'Refusing to migrate an empty or ownerless ledger.')
    for name, digest in refs.items():
        ensure(re.fullmatch(r'attachments/[a-f0-9]{64}\.[a-z0-9]{2,5}',name) and Path(name).stem == digest, 'First import requires digest-addressed private attachments.')
    return doc, refs


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('directory',type=Path)
    p.add_argument('--owner-id',required=True,type=int,help='confirmed old application ID, not GitHub account ID')
    p.add_argument('--ledger-id',required=True,help='UUID assigned to the export; never derived from its contents')
    p.add_argument('--confirm-target',choices=[REPOSITORY],help='omitting this option is a read-only preflight, including GitHub permission checks')
    args = p.parse_args()
    root = vault.reject_symlink_components(args.directory.absolute())
    doc, refs = load(root,args.owner_id,args.ledger_id)
    verify_target()
    summary = {'items':len(doc['tables']['items']),'trashed':sum(row['deletedAt'] is not None for row in doc['tables']['items']),
               'receipts':len(doc['tables']['receiptDocuments']),'attachmentFiles':len(refs)}
    if not args.confirm_target:
        print(json.dumps({'status':'preflight-only','counts':summary})); return
    git = ['git','-c','core.hooksPath=/dev/null','-c','credential.helper=',
           '-c','credential.https://github.com.helper=!gh auth git-credential','-c','commit.gpgsign=false']
    with tempfile.TemporaryDirectory(prefix='private-ledger-import-') as tmp:
        base = Path(tmp)/'checkout'
        command(git+['clone','--single-branch','--branch','main','--',REMOTE,str(base)])
        ensure(command(git+['rev-parse','HEAD'],base).strip()==BASELINE,'Remote baseline changed.')
        ensure(command(git+['ls-files'],base).splitlines()==['migration-status.json'],'Unexpected destination files.')
        # Serialize exactly the object we validated instead of copying a possibly changed file.
        (base/'ledger.json').write_text(json.dumps(doc,ensure_ascii=False,separators=(',',':'),allow_nan=False)+'\n',encoding='utf-8')
        (base/'attachments').mkdir(mode=0o700)
        for name, digest in refs.items():
            origin = vault.reject_symlink_components(root/name)
            dest = base/name
            ensure(origin.stat().st_size <= 10*1024*1024,'Attachment exceeds the initial import limit.')
            shutil.copyfile(origin,dest)
            with dest.open('rb') as f:
                h = hashlib.file_digest(f,'sha256').hexdigest()
            ensure(h == digest,'Attachment changed during copy; not pushed.')
        (base/'migration-status.json').write_text('{"schemaVersion":1,"status":"owner-export-imported","containsLedgerRecords":true}\n',encoding='utf-8')
        command(git+['add','--','ledger.json','migration-status.json'],base)
        if refs: command(git+['add','--','attachments/'],base)
        command(git+['-c','user.name=Dicky818','-c','user.email=285134635+Dicky818@users.noreply.github.com',
                     'commit','-m','Import verified owner ledger and private attachments'],base)
        verify_target()
        command(git+['push','origin','HEAD:refs/heads/main'],base)
        head=command(git+['rev-parse','HEAD'],base).strip()
        ensure(api('repos/'+REPOSITORY+'/git/ref/heads/main')['object']['sha']==head,'Push acknowledgement does not match remote; inspect before retrying.')
        print(json.dumps({'status':'imported','commit':head,'counts':summary}))


if __name__=='__main__':
    os.umask(0o077)
    try: main()
    except (ValueError, OSError, RuntimeError, subprocess.SubprocessError) as e:
        print(str(e) if isinstance(e, ValueError) else 'Private import failed; see configuration and inspect the remote before retrying.',file=sys.stderr)
        sys.exit(1)
