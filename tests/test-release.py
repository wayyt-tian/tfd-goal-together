#!/usr/bin/env python3
"""发布工具的行为验证；临时 Git 仓库及模拟容器，绝不操作正式服务。"""
import importlib.util
import io
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch, Mock

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / '.agents/skills/goal-together-release/scripts'
sys.path.insert(0, str(SCRIPTS))
import release
import server
import tls

CONFIG = json.loads((ROOT / 'deploy/production.json').read_text())


class ReleaseTests(unittest.TestCase):
    def test_platform_inspection_resolves_docker29_manifest_index_to_config_identity(self):
        reference = 'goal-together-app:fixture'
        index = {'Id': 'sha256:manifest-index', 'Os': '', 'Architecture': ''}
        actual = {'Id': 'sha256:amd64-config', 'Os': 'linux', 'Architecture': 'amd64'}
        with patch.object(server, 'run', side_effect=[json.dumps(index), json.dumps(actual)]) as command:
            self.assertEqual(server.inspect_images([reference], platform='linux/amd64'), [actual])
        self.assertEqual(command.call_count, 2)
        self.assertEqual(command.call_args_list[0].args[0], ['docker', 'image', 'inspect', '--format', server.IMAGE_FIELDS, reference])
        self.assertEqual(command.call_args_list[1].args[0], ['docker', 'image', 'inspect', '--platform', 'linux/amd64', '--format', server.IMAGE_FIELDS, reference])

    def test_native_inspection_and_old_server_calls_keep_the_original_command(self):
        reference = 'goal-together-app:fixture'
        native = {'Id': 'sha256:native-config', 'Os': 'linux', 'Architecture': 'arm64'}
        for requested in [None, 'linux/amd64']:
            with self.subTest(platform=requested), patch.object(server, 'run', return_value=json.dumps(native)) as command:
                self.assertEqual(server.inspect_images([reference], platform=requested), [native])
                command.assert_called_once_with(['docker', 'image', 'inspect', '--format', server.IMAGE_FIELDS, reference])
        index = {'Id': 'sha256:manifest-index', 'Os': None, 'Architecture': None}
        with patch.object(server, 'run', return_value=json.dumps(index)) as command:
            self.assertEqual(server.inspect_images([reference]), [index])
            self.assertEqual(command.call_count, 1)
            self.assertNotIn('--platform', command.call_args.args[0])

    def test_portable_archive_uses_commit_not_private_or_uncommitted_files(self):
        with tempfile.TemporaryDirectory(prefix='换机器 发布 ') as temporary:
            project = Path(temporary)
            subprocess.run(['git', 'init', '-q', str(project)], check=True)
            (project / 'package.json').write_text('{"name":"goal-together"}')
            (project / 'app.txt').write_text('committed')
            subprocess.run(['git', '-C', str(project), 'add', '.'], check=True)
            subprocess.run(['git', '-C', str(project), '-c', 'user.name=测试', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture'], check=True)
            commit = release.git(project, 'rev-parse', 'HEAD').decode().strip()
            (project / '.env').write_text('DO_NOT_SHIP=private')
            (project / 'app.txt').write_text('uncommitted')
            destination = project / 'bundle.tar.gz'
            release.make_bundle(project, commit, CONFIG, {'commit': commit, 'release': 'fixture'}, destination, source=True)
            with tarfile.open(destination) as archive:
                self.assertNotIn('source/.env', archive.getnames())
                self.assertEqual(archive.extractfile('source/app.txt').read(), b'committed')
                self.assertIn('control/scripts/server.py', archive.getnames())
                self.assertIn('control/scripts/tls.py', archive.getnames())
                self.assertIn('control/assets/compose.yaml', archive.getnames())
                payload = archive.extractfile('control/target.json').read()
                self.assertNotIn(b'/home/tian', payload)
            self.assertEqual(release.find_project(project), project)

    def test_unsafe_or_private_source_paths_are_rejected(self):
        for name in ['../escape', '/tmp/escape', '.env', '.env.production', '.data/secret', 'x/runtime.env', 'x/private.pem', 'x/backup.dump', 'node_modules/x', 'web/dist/a.js']:
            self.assertFalse(release.safe_source_path(name), name)
        for name in ['.env.example', '.agents/skills/goal-together-release/SKILL.md', 'src/server.cjs']:
            self.assertTrue(release.safe_source_path(name), name)

    def test_receiver_rejects_symlinks_and_traversal_before_running_server(self):
        for name, kind in [('../escape', tarfile.REGTYPE), ('source/link', tarfile.SYMTYPE)]:
            data = io.BytesIO()
            with tarfile.open(fileobj=data, mode='w:gz') as archive:
                member = tarfile.TarInfo(name)
                member.type = kind
                member.linkname = '/tmp/unowned'
                archive.addfile(member)
            result = subprocess.run([sys.executable, '-c', release.BOOTSTRAP, 'check'], input=data.getvalue(), stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('拒绝不安全', result.stderr.decode())

    def test_ssh_has_no_developer_identity_or_disabled_host_verification(self):
        args = release.ssh_command(CONFIG)
        self.assertIn('StrictHostKeyChecking=yes', args)
        for option in ['BatchMode=yes', 'PasswordAuthentication=no', 'KbdInteractiveAuthentication=no', 'ForwardAgent=no', 'ClearAllForwardings=yes']:
            self.assertIn(option, args)
        self.assertNotIn('-i', args)
        self.assertNotIn('/home/tian', ' '.join(args))

    def test_bad_targets_are_rejected(self):
        for changes in [{'domain': 'goal.test; touch /tmp/pwn'}, {'user': 'ubuntu\nroot'}, {'root': '/srv'}, {'root': '/srv/../etc'}, {'keep_images': 0}, {'alpine_mirror': 'http://mirror.example/alpine'}, {'alpine_mirror': 'https://mirror.example/alpine|x'}, {'alpine_mirror': 'https://user:password@mirror.example/alpine'}]:
            with self.assertRaises((ValueError, KeyError)):
                release.validate_config(dict(CONFIG, **changes))

    def test_image_cleanup_keeps_current_previous_and_all_container_references(self):
        def image(identifier, tags, owner=server.OWNER):
            return {'Id': identifier, 'RepoTags': tags, 'Config': {'Labels': {server.LABEL: owner}}}
        images = [
            image('active', ['goal-together-app:current', 'goal-together-app:alias']),
            image('old', ['goal-together-app:previous']),
            image('stopped-container', ['goal-together-app:ancient']),
            image('unused', ['goal-together-app:expired', 'unrelated-app:same-id']),
            image('foreign', ['goal-together-app:foreign'], owner='someone-else'),
            {'Id': 'null-labels', 'RepoTags': ['goal-together-app:null'], 'Config': {'Labels': None}},
            image('similar-prefix', ['goal-together-app-other:old'])]
        plan = server.cleanup_plan(images, {'active', 'stopped-container'}, {'goal-together-app:current', 'goal-together-app:previous'})
        self.assertEqual(plan, ['goal-together-app:expired'])

    def test_cleanup_uses_individual_non_force_removals(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / 'state.json').write_text(json.dumps({'current': 'goal-together-app:new', 'previous': 'goal-together-app:old', 'successful': [{'image': 'goal-together-app:old'}, {'image': 'goal-together-app:new'}]}))
            def fake_run(args, **kwargs):
                if args[1:3] == ['ps', '-aq']: return 'stopped\n'
                if args[1] == 'inspect': return 'in-use-id\n'
                if args[1:3] == ['image', 'ls']: return 'expired-id\nin-use-id\n'
                if '{{.Id}}' in args: return 'expired-id'
                return '\n'.join(json.dumps(item) for item in [{'Id': 'expired-id', 'RepoTags': ['goal-together-app:expired'], 'Config': {'Labels': {server.LABEL: server.OWNER}}}, {'Id': 'in-use-id', 'RepoTags': ['goal-together-app:in-use'], 'Config': {'Labels': {server.LABEL: server.OWNER}}}])
            with patch.object(server, 'run', side_effect=fake_run), patch.object(server.subprocess, 'run', return_value=Mock(returncode=0)) as mutate:
                result = server.cleanup(root, 1)
                self.assertEqual(result['removed_images'], ['goal-together-app:expired'])
                self.assertEqual(result['recovery_archive_pending'], ['goal-together-app:old'])
                self.assertEqual(mutate.call_args.args[0], ['docker', 'image', 'rm', 'goal-together-app:expired'])
            with self.assertRaises(RuntimeError): server.cleanup(root, 0)

    def test_cleanup_after_rollback_releases_archived_previous_but_protects_races(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            old = 'goal-together-app:old'
            # 历史最后一项不是 current，模拟人工回退后的状态。
            (root / 'state.json').write_text(json.dumps({'current': 'goal-together-app:new', 'previous': old, 'successful': [{'image': 'goal-together-app:new'}, {'image': old, 'recovery_archive': '.data/releases/old/image.tar', 'image_archive_sha256': 'a' * 64}]}))
            for raced in ['none', 'reference', 'retag']:
                inventories = iter(['', 'created-after-plan' if raced == 'reference' else ''])
                def fake_run(args, **kwargs):
                    if args[1:3] == ['ps', '-aq']: return next(inventories)
                    if args[1] == 'inspect': return 'old-id'
                    if args[1:3] == ['image', 'ls']: return 'old-id'
                    if '{{.Id}}' in args: return 'new-id' if raced == 'retag' else 'old-id'
                    return json.dumps({'Id': 'old-id', 'RepoTags': [old], 'Config': {'Labels': {server.LABEL: server.OWNER}}})
                with patch.object(server, 'run', side_effect=fake_run), patch.object(server.subprocess, 'run', return_value=Mock(returncode=0)) as mutate:
                    result = server.cleanup(root, 1)
                    self.assertEqual(result['recovery_archive_pending'], [])
                    self.assertEqual(result['removed_images'], [old] if raced == 'none' else [])
                    self.assertEqual(result['skipped_images'], [] if raced == 'none' else [old])
                    self.assertEqual(mutate.call_count, 1 if raced == 'none' else 0)

    def test_independent_cleanup_requires_running_recorded_version_and_both_origins(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / 'state.json').write_text(json.dumps({'current': 'goal-together-app:current'}))
            config = dict(CONFIG, root=str(root))
            for status, image in [('exited', 'current'), ('running', 'candidate'), ('running', 'current')]:
                with patch.object(server, 'compose', return_value='app-id'), patch.object(server, 'run', side_effect=[status, 'goal-together-app:' + image]), patch.object(server, 'wait_app') as verify:
                    if status == 'running' and image == 'current':
                        server.verify_cleanup_ready(config)
                        self.assertEqual(verify.call_count, 2)
                        self.assertEqual(verify.call_args_list[0].args, (config,))
                        self.assertEqual(verify.call_args_list[1].kwargs, {'public': True})
                    else:
                        with self.assertRaises(RuntimeError):
                            server.verify_cleanup_ready(config)
                        verify.assert_not_called()

    def test_image_save_uses_platform_only_when_explicit_and_supported(self):
        references = ['goal-together-app:fixture', 'postgres:16-alpine']
        destination = Path('/tmp/fixture image.tar')
        for platform, help_text, expected in [('linux/amd64', 'Options:\n --platform string', ['--platform', 'linux/amd64']), ('linux/amd64', 'Options:\n -o, --output string', []), (None, 'Options:\n --platform string', [])]:
            with self.subTest(platform=platform, supports_platform='--platform' in help_text), patch.object(server, 'run', return_value=help_text) as command:
                self.assertEqual(release.image_save_command(destination, references, platform=platform), ['docker', 'image', 'save', *expected, '-o', str(destination), *references])
                if platform:
                    command.assert_called_once_with(['docker', 'image', 'save', '--help'])
                else:
                    command.assert_not_called()

    def test_local_image_archive_survives_transfer_temporary_directory(self):
        with tempfile.TemporaryDirectory() as temporary:
            project = Path(temporary)
            subprocess.run(['git', 'init', '-q', str(project)], check=True)
            (project / 'infra/postgres').mkdir(parents=True)
            (project / 'infra/postgres/init.sql').write_text('SELECT 1;')
            subprocess.run(['git', '-C', str(project), 'add', '.'], check=True)
            subprocess.run(['git', '-C', str(project), '-c', 'user.name=测试', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture'], check=True)
            commit = release.git(project, 'rev-parse', 'HEAD').decode().strip()
            metadata = {'release': 'fixture', 'commit': commit}
            def fake_run(args, **kwargs):
                if args[1:4] == ['image', 'save', '--help']:
                    return 'Options:\n --platform string'
                if args[1:3] == ['image', 'save']:
                    Path(args[args.index('-o') + 1]).write_bytes(b'recoverable-image')
                if args[1:3] == ['image', 'inspect']:
                    return json.dumps({'Id': 'sha256:fixture', 'Os': 'linux', 'Architecture': 'amd64'})
                return ''
            with tempfile.TemporaryDirectory() as transfer, patch.object(server, 'verify_source'), patch.object(server, 'run', side_effect=fake_run) as commands, patch.dict(release.os.environ, {'DOCKER_DEFAULT_PLATFORM': 'linux/amd64'}), patch.object(server, 'inspect_images', wraps=server.inspect_images) as inspect:
                artifacts, _ = release.build_local(project, commit, CONFIG, metadata, transfer)
                inspect.assert_called_once_with(['goal-together-app:fixture'], platform='linux/amd64')
                save = next(call.args[0] for call in commands.call_args_list if call.args[0][1:4] == ['image', 'save', '--platform'])
                self.assertEqual(save[3:5], ['--platform', 'linux/amd64'])
                saved = artifacts['image.tar']
            self.assertEqual(saved.read_bytes(), b'recoverable-image')
            self.assertEqual(saved.stat().st_mode & 0o777, 0o600)
            self.assertEqual(project / metadata['recovery_archive'], saved)
            self.assertEqual(metadata['image_archive_sha256'], hashlib.sha256(saved.read_bytes()).hexdigest())
            self.assertEqual(json.loads((saved.parent / 'source.json').read_text()), metadata)

    def test_local_build_options_reach_build_and_verification_only_when_configured(self):
        cases = [({}, []),
                 ({'GOAL_RELEASE_GODEBUG': 'asyncpreemptoff=1', 'GOAL_RELEASE_GOMAXPROCS': '1'}, ['--build-arg', 'GODEBUG=asyncpreemptoff=1', '--build-arg', 'GOMAXPROCS=1']),
                 ({'GOAL_RELEASE_BUILD_PLATFORM': 'linux/arm64'}, ['--build-arg', 'BUILDPLATFORM=linux/arm64'])]
        for environment, expected in cases:
            with self.subTest(configuration=list(environment)), tempfile.TemporaryDirectory() as temporary:
                project = Path(temporary)
                subprocess.run(['git', 'init', '-q', str(project)], check=True)
                (project / 'fixture.txt').write_text('committed')
                subprocess.run(['git', '-C', str(project), 'add', '.'], check=True)
                subprocess.run(['git', '-C', str(project), '-c', 'user.name=测试', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture'], check=True)
                commit = release.git(project, 'rev-parse', 'HEAD').decode().strip()
                config = dict(CONFIG)
                config.pop('alpine_mirror', None)
                def fake_run(args, **kwargs):
                    if args[1:3] == ['image', 'save']:
                        Path(args[args.index('-o') + 1]).write_bytes(b'fixture image')
                    if args[1:3] == ['image', 'inspect']:
                        return json.dumps({'Id': 'sha256:fixture', 'Os': 'linux', 'Architecture': 'amd64'})
                    return ''
                with tempfile.TemporaryDirectory() as transfer, patch.dict(release.os.environ, environment, clear=True), patch.object(server, 'verify_source') as verify, patch.object(server, 'run', side_effect=fake_run) as commands:
                    release.build_local(project, commit, config, {'release': 'fixture'}, transfer)
                self.assertEqual(verify.call_args.args[3], expected)
                build = next(call.args[0] for call in commands.call_args_list if call.args[0][1] == 'build')
                self.assertEqual(build[2:2 + len(expected)], expected)
                if not expected:
                    self.assertNotIn('--build-arg', build)

    def test_native_build_platform_reaches_verification_image_without_changing_test_architecture(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            build_args = ['--build-arg', 'BUILDPLATFORM=linux/arm64']
            with patch.dict(server.os.environ, {}, clear=True), patch.object(server, 'run', return_value='') as commands, patch.object(server.subprocess, 'run', return_value=Mock(returncode=0)):
                server.verify_source(root, 'fixture', root / 'verification.log', build_args)
            self.assertEqual(commands.call_args_list[0].args[0][2:4], build_args)
            for call in commands.call_args_list:
                if call.args[0][1] == 'run':
                    self.assertNotIn('--platform', call.args[0])
                    self.assertNotIn('BUILDPLATFORM', call.args[0])

    def test_native_esbuild_is_lockfile_matched_and_absent_from_production_runtime(self):
        dockerfile = (ROOT / 'Dockerfile').read_text()
        prefix, build, runtime = dockerfile.split('FROM ', 2)
        self.assertIn('ARG BUILDPLATFORM=linux/amd64', prefix)
        self.assertIn('ARG TARGETPLATFORM=linux/amd64', prefix)
        self.assertTrue(build.startswith('--platform=$BUILDPLATFORM node:24-alpine AS build'))
        self.assertTrue(runtime.startswith('--platform=$TARGETPLATFORM node:24-alpine'))
        verify = (server.ASSETS / 'verify.Dockerfile').read_text()
        _, tools, validation = verify.split('FROM ', 2)
        self.assertTrue(tools.startswith('--platform=$BUILDPLATFORM node:24-alpine AS build-tools'))
        self.assertIn('COPY package.json package-lock.json ./', tools)
        self.assertIn('RUN npm ci', tools)
        self.assertIn('node_modules/@esbuild/linux-$(node -p process.arch)/bin/esbuild', tools)
        self.assertTrue(validation.startswith('--platform=$TARGETPLATFORM node:24-alpine'))
        self.assertIn('RUN npm ci', validation)
        self.assertIn('COPY --from=build-tools /native-esbuild /usr/local/libexec/esbuild', validation)
        self.assertIn('ENV ESBUILD_BINARY_PATH=/usr/local/libexec/esbuild', validation)
        self.assertIn('CMD ["npm", "test"]', validation)
        for marker in ['ESBUILD_BINARY_PATH', 'native-esbuild', '/usr/local/libexec/esbuild']:
            self.assertNotIn(marker, runtime)

    def test_native_build_platform_accepts_only_supported_linux_architectures(self):
        for value in [None, '', 'linux/amd64', 'linux/arm64']:
            with self.subTest(value=value), patch.dict(server.os.environ, {} if value is None else {'GOAL_RELEASE_BUILD_PLATFORM': value}, clear=True):
                self.assertEqual(server.local_build_platform(), value or None)
        for value in ['darwin/arm64', 'linux/x64', 'linux/arm64\ninvalid', 'linux/arm64/v8']:
            with self.subTest(value=value), patch.dict(server.os.environ, {'GOAL_RELEASE_BUILD_PLATFORM': value}, clear=True):
                with self.assertRaisesRegex(RuntimeError, 'GOAL_RELEASE_BUILD_PLATFORM'):
                    server.local_build_platform()

    def test_local_go_options_only_enter_the_isolated_test_container(self):
        for configured in [False, True]:
            with self.subTest(configured=configured), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                environment = {'GOAL_RELEASE_GODEBUG': 'asyncpreemptoff=1', 'GOAL_RELEASE_GOMAXPROCS': '1'} if configured else {}
                with patch.dict(server.os.environ, environment, clear=True), patch.object(server, 'run', return_value='') as commands, patch.object(server.subprocess, 'run', return_value=Mock(returncode=0)):
                    server.verify_source(root, 'fixture', root / 'verification.log')
                app = next(call for call in commands.call_args_list if call.args[0][1:4] == ['run', '--rm', '--name'])
                postgres = next(call for call in commands.call_args_list if call.args[0][1:3] == ['run', '-d'])
                for name, value in [('GODEBUG', 'asyncpreemptoff=1'), ('GOMAXPROCS', '1')]:
                    self.assertEqual(name in app.args[0], configured)
                    if configured:
                        self.assertEqual(app.kwargs['env'][name], value)
                    else:
                        self.assertNotIn(name, app.kwargs['env'])
                    self.assertNotIn(name, postgres.args[0])

    def test_go_options_do_not_persist_in_application_runtime(self):
        _, build, runtime = (ROOT / 'Dockerfile').read_text().split('FROM ', 2)
        for name in ['GODEBUG', 'GOMAXPROCS']:
            self.assertIn('ARG ' + name, build)
            self.assertLess(build.index('RUN npm ci'), build.index('ARG ' + name))
            self.assertLess(build.index('ARG ' + name), build.index('RUN npm run build'))
            self.assertNotIn(name, runtime)
            verify = (server.ASSETS / 'verify.Dockerfile').read_text()
            self.assertIn('ARG ' + name, verify)
            self.assertNotRegex(verify, r'(?m)^ENV .*' + name)

    def test_invalid_local_go_options_are_rejected_before_container_operations(self):
        for name, value in [('GODEBUG', 'asyncpreemptoff=1\ninvalid'), ('GOMAXPROCS', '0'), ('GOMAXPROCS', '-1')]:
            with self.subTest(name=name, value=value), patch.dict(server.os.environ, {'GOAL_RELEASE_' + name: value}, clear=True), patch.object(server, 'run') as commands:
                with self.assertRaisesRegex(RuntimeError, 'GOAL_RELEASE_' + name):
                    server.local_go_environment()
                commands.assert_not_called()

    def test_nginx_holding_page_and_scoped_renewal_hook(self):
        content = tls.render_site(CONFIG['domain'], CONFIG['app_port'], tls=True)
        self.assertIn('return 503', content)
        self.assertNotIn('proxy_pass', content)
        active = tls.render_site(CONFIG['domain'], CONFIG['app_port'], tls=True, activate=True)
        self.assertIn('proxy_pass http://127.0.0.1:4182;', active)
        self.assertIn('proxy_buffering off;', active)
        hook = tls.deploy_hook(CONFIG['domain'])
        result = subprocess.run(['sh', '-c', hook], env={'RENEWED_DOMAINS': 'unrelated.example'}, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout, b'')

    def check_failure_rollback(self, changed):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / 'releases').mkdir()
            old = {'current': 'goal-together-app:old', 'successful': [{'image': 'goal-together-app:old'}]}
            (root / 'state.json').write_text(json.dumps(old))
            config = dict(CONFIG, root=str(root))
            metadata = {'commit': 'a' * 40, 'release': 'fixture'}
            with patch.object(server, 'initialize'), patch.object(server, 'load_artifact'), patch.object(server, 'run'), patch.object(server, 'compose', return_value=''), patch.object(server, 'migration_state', side_effect=[['001'], ['001', '002'] if changed else ['001']]), patch.object(server, 'backup', return_value='fixture.dump'), patch.object(server, 'image_env') as select_image, patch.object(server, 'wait_app', side_effect=[None, RuntimeError('HTTPS check failed'), None, None]), patch.object(server.tls, 'configure'), patch.object(server, 'cleanup') as cleanup:
                with self.assertRaises(RuntimeError): server.deploy(config, root, metadata)
                images = [call.args[1] for call in select_image.call_args_list]
                self.assertEqual(images, ['goal-together-app:fixture'] if changed else ['goal-together-app:fixture', 'goal-together-app:old'])
                cleanup.assert_not_called()
                self.assertEqual(json.loads((root / 'state.json').read_text()), old)

    def test_failed_release_rolls_back_only_with_unchanged_migrations(self):
        self.check_failure_rollback(False)

    def test_failed_migration_release_keeps_backup_and_does_not_rollback_database(self):
        self.check_failure_rollback(True)

    def test_success_is_recorded_before_cleanup_and_survives_cleanup_failure(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / 'releases').mkdir()
            config = dict(CONFIG, root=str(root))
            metadata = {'commit': 'a' * 40, 'release': 'fixture', 'image_id': 'sha256:' + '1' * 64}
            def command_result(args, **kwargs):
                return metadata['image_id'] if '{{.Image}}' in args else 'goal-together-app:fixture'
            def failed_cleanup(*args):
                state = json.loads((root / 'state.json').read_text())
                receipt = json.loads((root / 'releases/fixture/receipt.json').read_text())
                self.assertEqual(state['current'], 'goal-together-app:fixture')
                self.assertEqual(receipt['status'], 'published')
                raise OSError('docker unavailable during cleanup')
            with patch.object(server, 'initialize'), patch.object(server, 'load_artifact'), patch.object(server, 'run', side_effect=command_result) as commands, patch.object(server, 'compose', return_value=''), patch.object(server, 'migration_state', return_value=['001']), patch.object(server, 'backup', return_value='fixture.dump'), patch.object(server, 'image_env'), patch.object(server, 'wait_app'), patch.object(server.tls, 'configure'), patch.object(server, 'cleanup', side_effect=failed_cleanup):
                server.deploy(config, root, metadata)
                self.assertFalse(any(call.args[0][:2] == ['docker', 'build'] for call in commands.call_args_list))
            receipt = json.loads((root / 'releases/fixture/receipt.json').read_text())
            self.assertEqual(receipt['status'], 'published')
            self.assertEqual(receipt['cleanup_error'], 'OSError')

    def test_image_checksum_failure_stops_before_docker_load(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / 'image.tar').write_bytes(b'changed during transfer')
            metadata = {'build_location': 'local', 'release': 'fixture', 'image': 'goal-together-app:fixture', 'image_archive_sha256': hashlib.sha256(b'original').hexdigest()}
            with patch.object(server, 'run') as command:
                with self.assertRaisesRegex(RuntimeError, '归档校验失败'):
                    server.load_artifact(metadata, root, root)
                command.assert_not_called()

    def test_import_rejects_image_from_another_commit(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / 'image.tar').write_bytes(b'fixture image')
            metadata = {'build_location': 'local', 'release': 'fixture', 'image': 'goal-together-app:fixture', 'image_archive_sha256': hashlib.sha256(b'fixture image').hexdigest(), 'image_id': 'sha256:fixture', 'platform': 'linux/amd64', 'commit': 'expected'}
            imported = {'Id': 'sha256:fixture', 'Os': 'linux', 'Architecture': 'amd64', 'Config': {'Labels': {server.LABEL: server.OWNER, 'org.opencontainers.image.revision': 'another-commit'}}}
            with patch.object(server.platform, 'machine', return_value='x86_64'), patch.object(server, 'run', side_effect=['', json.dumps(imported)]):
                with self.assertRaisesRegex(RuntimeError, '源码提交校验失败'):
                    server.load_artifact(metadata, root, root)

    def test_deploy_bundle_contains_images_logs_and_init_sql_without_source(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            image = root / 'image.tar'
            image.write_bytes(b'fixture image')
            sql = root / 'init.sql'
            sql.write_text('SELECT 1;')
            bundle = root / 'release.tar.gz'
            release.make_bundle(ROOT, 'fixture', CONFIG, {}, bundle, artifacts={'image.tar': image}, init_sql=sql)
            with tarfile.open(bundle) as archive:
                names = archive.getnames()
                self.assertIn('artifacts/image.tar', names)
                self.assertIn('source/infra/postgres/init.sql', names)
                self.assertNotIn('source/src/server.cjs', names)


if __name__ == '__main__':
    unittest.main(verbosity=2)
