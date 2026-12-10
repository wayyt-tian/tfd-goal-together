import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch, MagicMock

sys.dont_write_bytecode = True
SCRIPTS = Path(__file__).resolve().parents[1] / '.agents/skills/goal-together-release/scripts'
sys.path.insert(0, str(SCRIPTS))
import streaming


class StreamingTests(unittest.TestCase):
    def test_transfer_uses_pipe_and_checks_both_processes(self):
        producer = MagicMock()
        producer.wait.return_value = 0
        with patch.object(streaming.subprocess, 'Popen', return_value=producer) as start, patch.object(streaming.subprocess, 'run', return_value=MagicMock(returncode=0)) as receive:
            streaming.transfer('goal-together-app:fixture', ['ssh', 'host'])
            self.assertEqual(start.call_args.args[0], ['docker', 'image', 'save', 'goal-together-app:fixture'])
            self.assertIs(receive.call_args.kwargs['stdin'], producer.stdout)
        for produced, received in [(1, 0), (0, 1)]:
            producer.wait.return_value = produced
            producer.poll.return_value = None
            with patch.object(streaming.subprocess, 'Popen', return_value=producer), patch.object(streaming.subprocess, 'run', return_value=MagicMock(returncode=received)):
                with self.assertRaises(RuntimeError):
                    streaming.transfer('fixture', ['ssh'])

    def test_import_requires_matching_identity_labels_and_platform(self):
        metadata = dict(image='fixture', image_id='sha256:config', descriptor_digest='sha256:descriptor', commit='a'*40, platform='linux/amd64')
        good = {'Id':'sha256:config', 'Os':'linux', 'Architecture':'amd64', 'Config':{'Labels':{streaming.server.LABEL:streaming.server.OWNER,'org.opencontainers.image.revision':'a'*40}}}
        with patch.object(streaming.server, 'inspect_images', return_value=[good]):
            self.assertEqual(streaming.verify_image(metadata), 'sha256:config')
        for key, value in [('Id','sha256:other'),('Architecture','arm64'),('Config',{'Labels':{}})]:
            with patch.object(streaming.server, 'inspect_images', return_value=[dict(good, **{key:value})]):
                with self.assertRaises(RuntimeError):
                    streaming.verify_image(metadata)

    def test_remote_control_has_no_source_or_image_archive(self):
        command = streaming.remote_command({'host':'127.0.0.1'}, {'commit':'a'*40})
        self.assertTrue(command.startswith('python3 -c '))
        self.assertNotIn('image.tar', command)
        self.assertNotIn('POSTGRES_PASSWORD=', command)

    def test_backup_verifies_database_stream_without_dump_file(self):
        self.assertIn('backupDatabase(db', streaming.BACKUP)
        self.assertIn('readBackup(db,reference)', streaming.BACKUP)
        self.assertIn("['--file=/dev/null']", streaming.BACKUP)
        self.assertNotIn('writeFile', streaming.BACKUP)
        self.assertNotIn('createWriteStream', streaming.BACKUP)

    def test_unused_file_backup_volume_can_disappear_only_from_normalized_config(self):
        old = {'services':{'postgres':{'image':'postgres:16-alpine'}},'networks':{'default':{'name':'goal-together_default'}},'volumes':{'postgres-data':{'name':'goal-together_postgres-data'},'backups':{'name':'goal-together_backups','labels':{streaming.server.LABEL:streaming.server.OWNER}}}}
        new = json.loads(json.dumps(old))
        new['volumes'].pop('backups')
        self.assertTrue(streaming.storage_matches(old,new))
        new['volumes'].pop('postgres-data')
        self.assertFalse(streaming.storage_matches(old,new))
        new = json.loads(json.dumps(old))
        new['services']['postgres']['image']='postgres:17'
        self.assertFalse(streaming.storage_matches(old,new))

    def test_stream_release_does_not_trust_historical_archive_metadata(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            old='goal-together-app:old'
            (root/'state.json').write_text(json.dumps({'current':'goal-together-app:new','previous':old,'successful':[{'image':old,'recovery_archive':'missing/image.tar','image_archive_sha256':'a'*64}]}))
            info={'Id':'old-id','RepoTags':[old],'Config':{'Labels':{streaming.server.LABEL:streaming.server.OWNER}}}
            def run(args,**kwargs):
                if args[1:3]==['ps','-aq']:return ''
                if args[1:3]==['image','ls']:return 'old-id'
                return json.dumps(info)
            with patch.object(streaming.server,'run',side_effect=run),patch.object(streaming.server.subprocess,'run') as mutation:
                result=streaming.server.cleanup(root,1,verified_recovery_images=set())
                self.assertEqual(result['removed_images'],[])
                self.assertEqual(result['recovery_archive_pending'],[old])
                mutation.assert_not_called()

    def test_compose_retains_database_definition_and_unmounts_file_backups(self):
        compose = (SCRIPTS.parent / 'assets/compose.yaml').read_text()
        self.assertIn('postgres-data:/var/lib/postgresql/data', compose)
        self.assertIn('CHUANGLANG_IDENTITY_KEY:', compose)
        self.assertNotIn('- backups:/data/backups', compose)
        self.assertNotIn('BACKUP_DIR:', compose)


if __name__ == '__main__':
    unittest.main(verbosity=2)
