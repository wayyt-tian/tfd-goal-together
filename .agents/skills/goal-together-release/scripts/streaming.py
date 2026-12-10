import argparse
import base64
from datetime import datetime, timezone
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tarfile
import tempfile

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import release
import server

BACKUP = """
const {createDatabase}=require('./src/db/index.cjs');
const {backupDatabase,backupInfo,readBackup,postgresTool}=require('./src/db/backup.cjs');
const {pipeline}=require('node:stream/promises');
const {Readable}=require('node:stream');
(async()=>{
 const db=createDatabase({url:'postgres://goal_together:'+encodeURIComponent(process.env.POSTGRES_PASSWORD)+'@postgres:5432/goal_together'});
 try{
  const reference=await backupDatabase(db,'before-release');
  const child=postgresTool(db,'pg_restore',['--file=/dev/null']);child.stdout.resume();child.stderr.resume();
  const done=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>code===0?resolve():reject(new Error('归档校验失败')));});
  await Promise.all([pipeline(Readable.from(readBackup(db,reference)),child.stdin),done]);
  const info=await backupInfo(db,reference);console.log(JSON.stringify({reference,bytes:info.bytes}));
 }finally{await db.close();}
})().catch(()=>{console.error('数据库归档失败');process.exitCode=1;});
"""


def image_metadata(image, commit):
    info = server.inspect_images([image], platform='linux/amd64')[0]
    labels = info.get('Config', {}).get('Labels') or {}
    if labels.get(server.LABEL) != server.OWNER or labels.get('org.opencontainers.image.revision') != commit or info['Os'] + '/' + info['Architecture'] != 'linux/amd64':
        raise RuntimeError('本地镜像归属、源码或架构不匹配。')
    producer = subprocess.Popen(['docker', 'image', 'save', image], stdout=subprocess.PIPE)
    digest = None
    try:
        with tarfile.open(fileobj=producer.stdout, mode='r|') as archive:
            for member in archive:
                if not member.isfile() or member.size > 1048576:
                    continue
                try:
                    raw = archive.extractfile(member).read()
                    value = json.loads(raw)
                except (ValueError, UnicodeDecodeError):
                    continue
                if isinstance(value, dict) and value.get('os') == 'linux' and value.get('architecture') == 'amd64' and 'rootfs' in value:
                    if (value.get('config', {}).get('Labels') or {}).get('org.opencontainers.image.revision') == commit:
                        digest = 'sha256:' + hashlib.sha256(raw).hexdigest()
    finally:
        producer.stdout.close()
        code = producer.wait()
    if code or not digest:
        raise RuntimeError('无法核验镜像导出身份。')
    return {'image': image, 'image_id': digest, 'descriptor_digest': info['Id'], 'commit': commit, 'platform': 'linux/amd64', 'build_location': 'local'}


def transfer(image, command):
    producer = subprocess.Popen(['docker', 'image', 'save', image], stdout=subprocess.PIPE)
    receiver = None
    try:
        receiver = subprocess.run(command, stdin=producer.stdout)
    finally:
        producer.stdout.close()
        if (receiver is None or receiver.returncode) and producer.poll() is None:
            producer.terminate()
        code = producer.wait()
    if code or receiver.returncode:
        raise RuntimeError('镜像传输或发布失败，未宣告成功。')


def verify_image(metadata):
    info = server.inspect_images([metadata['image']])[0]
    labels = info.get('Config', {}).get('Labels') or {}
    if info['Id'] not in {metadata['image_id'], metadata['descriptor_digest']} or info['Os'] + '/' + info['Architecture'] != metadata['platform'] or labels.get(server.LABEL) != server.OWNER or labels.get('org.opencontainers.image.revision') != metadata['commit']:
        raise RuntimeError('服务器镜像身份与本地构建不一致。')
    return info['Id']


def runtime_values(file):
    return dict(line.split('=', 1) for line in file.read_text().splitlines() if line and not line.startswith('#'))


def storage_matches(current, proposed):
    old = dict(current.get('volumes') or {})
    new = proposed.get('volumes') or {}
    backup = old.get('backups')
    if 'backups' not in new and backup == {'name':'goal-together_backups','labels':{server.LABEL:server.OWNER}}:
        old.pop('backups')
    return current['services']['postgres'] == proposed['services']['postgres'] and current.get('networks') == proposed.get('networks') and old == new


def configure(root):
    file = root / 'shared/runtime.env'
    values = runtime_values(file)
    identity = runtime_values(Path('/srv/tfd-chuanglangdao/shared/runtime.env'))['CHUANGLANG_IDENTITY_KEY']
    if len(identity) < 32 or values.get('CHUANGLANG_IDENTITY_KEY', identity) != identity:
        raise RuntimeError('统一身份配置缺失或两端密钥不同。')
    values.update(CHUANGLANG_IDENTITY_KEY=identity, CHUANGLANG_ORIGIN='https://gtm.tywldx.ltd')
    temporary = file.with_suffix('.tmp')
    temporary.write_text(''.join(key+'='+value+'\n' for key, value in values.items()))
    temporary.chmod(0o600)
    temporary.replace(file)
    target = root / 'compose.yaml'
    candidate = HERE.parent / 'assets/compose.yaml'
    current = json.loads(server.compose(root, 'config', '--format', 'json'))
    proposed = json.loads(server.run(['docker', 'compose', '--project-name', 'goal-together', '--project-directory', str(root), '--env-file', str(file), '-f', str(candidate), 'config', '--format', 'json']))
    if not storage_matches(current, proposed):
        raise RuntimeError('拒绝更改现有数据库、网络或卷定义。')
    target.write_bytes(candidate.read_bytes())


def receive(config, metadata, load_image=True):
    root = Path(config['root'])
    server.preflight(config, require_space=True)
    server.owned_root(root)
    with (root / 'release.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if metadata.get('build_location') != 'local' or metadata['image'] != server.REPOSITORY+':'+metadata['release']:
            raise RuntimeError('只接受已完成本地验证的镜像。')
        if load_image:
            server.run(['docker', 'image', 'load'], capture=False)
        actual_id = verify_image(metadata)
        destination = root / 'releases' / metadata['release']
        if destination.exists():
            prior_metadata = json.loads((destination / 'source.json').read_text())
            if (destination / 'receipt.json').exists() or prior_metadata != metadata:
                raise RuntimeError('发布目录已成功或属于另一镜像，拒绝复用。')
        destination.mkdir(mode=0o700, exist_ok=True)
        server.write_json(destination / 'source.json', metadata)
        prior_env = (root / 'shared/runtime.env').read_bytes()
        prior_compose = (root / 'compose.yaml').read_bytes()
        state_file = root / 'state.json'
        state = json.loads(state_file.read_text())
        prior = state['current']
        before = server.migration_state(root)
        try:
            configure(root)
            backup = json.loads(server.run(['docker', 'run', '--rm', '--network', 'goal-together_default', '--env-file', str(root / 'shared/runtime.env'), '--entrypoint', 'node', metadata['image'], '-e', BACKUP]))
            server.write_json(destination / 'backup.json', backup)
            server.image_env(root, metadata['image'])
            server.compose(root, 'up', '-d', '--no-deps', 'app')
            server.wait_app(config)
            server.wait_app(config, public=True)
            container = server.compose(root, 'ps', '-q', 'app').strip()
            if server.run(['docker', 'inspect', '--format', '{{.Image}}', container]).strip() != actual_id:
                raise RuntimeError('运行镜像身份不一致。')
            directory_probe = "import json,pathlib,urllib.request;v=dict(l.split('=',1) for l in pathlib.Path('/srv/tfd-chuanglangdao/shared/runtime.env').read_text().splitlines() if l);r=urllib.request.urlopen(urllib.request.Request('https://goal.tywldx.ltd/formal/api/chuanglang/directory',headers={'X-Chuanglang-Key':v['CHUANGLANG_IDENTITY_KEY']}),timeout=15);d=json.load(r);assert isinstance(d['users'],list) and isinstance(d['departments'],list);print('identity_ready')"
            server.run(['python3', '-c', directory_probe])
        except Exception:
            after = server.migration_state(root)
            if before == after:
                (root / 'shared/runtime.env').write_bytes(prior_env)
                (root / 'shared/runtime.env').chmod(0o600)
                (root / 'compose.yaml').write_bytes(prior_compose)
                server.compose(root, 'up', '-d', '--no-deps', 'app')
                server.wait_app(config)
                server.wait_app(config, public=True)
            else:
                print('迁移已变化，保留新容器与数据库归档，不自动恢复数据库。', file=sys.stderr)
            raise
        entry = dict(metadata, runtime_image_id=actual_id, backup=backup['reference'], backup_bytes=backup['bytes'], migrations=server.migration_state(root))
        state['previous'], state['current'] = prior, metadata['image']
        state['successful'].append(entry)
        server.write_json(state_file, state)
        receipt = dict(entry, status='published', origin='https://'+config['domain'], identity='ready', previous=prior)
        server.write_json(destination / 'receipt.json', receipt)
        try:
            receipt.update(server.cleanup(root, config['keep_images'], verified_recovery_images=set()))
        except Exception as error:
            receipt['cleanup_error'] = type(error).__name__
        server.write_json(destination / 'receipt.json', receipt)
        print(json.dumps(receipt))


def remote_command(config, metadata, activate=False):
    files = {name: (HERE / name).read_text() for name in ['streaming.py', 'release.py', 'server.py', 'tls.py']}
    files['compose.yaml'] = (HERE.parent / 'assets/compose.yaml').read_text()
    payload = base64.b64encode(json.dumps(files).encode()).decode()
    action = 'activate' if activate else 'receive'
    program = "import base64,json,pathlib,subprocess,sys,tempfile\nwith tempfile.TemporaryDirectory(prefix='goal-stream-') as d:\n r=pathlib.Path(d);s=r/'scripts';s.mkdir();a=r/'assets';a.mkdir()\n for n,v in json.loads(base64.b64decode("+repr(payload)+")).items():(a/n if n=='compose.yaml' else s/n).write_text(v)\n raise SystemExit(subprocess.call([sys.executable,str(s/'streaming.py'),"+repr(action)+",'--config',"+repr(json.dumps(config))+",'--metadata',"+repr(json.dumps(metadata))+"],stdin=sys.stdin.buffer))"
    return 'python3 -c '+shlex.quote(program)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['deploy', 'receive', 'activate'])
    parser.add_argument('--config')
    parser.add_argument('--metadata')
    parser.add_argument('--execute', action='store_true')
    args = parser.parse_args()
    if args.action in ['receive', 'activate']:
        receive(release.validate_config(json.loads(args.config)), json.loads(args.metadata), load_image=args.action == 'receive')
        return
    project = release.find_project(Path.cwd())
    config = release.validate_config(json.loads((project / 'deploy/production.json').read_text()))
    commit = release.git(project, 'rev-parse', 'HEAD').decode().strip()
    if release.git(project, 'status', '--porcelain').strip():
        raise RuntimeError('发布必须使用已提交的干净工作区。')
    tag = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'-'+commit[:12]
    if not args.execute:
        print(json.dumps(dict(config, commit=commit, release=tag)))
        return
    logs = project / '.data/releases' / tag
    logs.mkdir(parents=True, mode=0o700)
    build_args = ['--build-arg', 'ALPINE_MIRROR='+config['alpine_mirror']]
    if server.local_build_platform():
        build_args.extend(['--build-arg', 'BUILDPLATFORM='+server.local_build_platform()])
    print('开始本地隔离容器测试。', flush=True)
    server.verify_source(project, tag, logs / 'verification.log', build_args)
    image = server.REPOSITORY+':'+tag
    print('开始本地镜像构建。', flush=True)
    with (logs / 'build.log').open('w') as output:
        server.run(['docker', 'build', *build_args, '--label', server.LABEL+'='+server.OWNER, '--label', 'org.opencontainers.image.revision='+commit, '-t', image, str(project)], stdout=output)
    metadata = dict(image_metadata(image, commit), release=tag, recovery='local-docker-image')
    server.write_json(logs / 'source.json', metadata)
    print('本地测试及构建通过，流式传输镜像。', flush=True)
    transfer(image, release.ssh_command(config)+[remote_command(config, metadata)])


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print('流式发布停止：'+str(error), file=sys.stderr)
        sys.exit(1)
