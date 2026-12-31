"""Test the release protocol and migration contract with local fixtures."""
import json
import sqlite3
from pathlib import Path

import pytest

from tools import release_cloudflare as release
from tools.d1_release import LEDGER, SchemaError, migrate

CLOUDFLARE = Path(__file__).parent / 'cloudflare'
CONFIG = json.loads((CLOUDFLARE / 'deployment.json').read_text())
SCHEMA = (CLOUDFLARE / 'schema.sql').read_text()
MIGRATIONS = sorted((CLOUDFLARE / 'migrations').glob('*.sql'))
BUILD = 'a' * 40
OLD = {'id': 'old-deployment', 'versions': release.deployment_versions('old-version')}
NEW = {'id': 'new-deployment', 'versions': release.deployment_versions('new-version')}
RESTORED = {'id': 'rollback', 'versions': OLD['versions']}
COMPETING = {'id': 'competing-deployment', 'versions': release.deployment_versions('competing-version')}


class LocalD1:
    def __init__(self, sql):
        self.db = sqlite3.connect(':memory:')
        self.db.row_factory = sqlite3.Row
        self.db.executescript(sql)
        self.calls = []

    def query(self, sql):
        self.calls.append(sql)
        with self.db:
            return [[dict(row) for row in self.db.execute(statement)] for statement in sql.split(';') if statement.strip()]


def test_staging_configuration_uses_a_separate_checked_in_target():
    staging = release.deployment_config('staging', '')
    release.validate_config(staging)
    for key in ('worker', 'url', 'database_id', 'media_bucket'):
        assert staging[key] != CONFIG[key]
    assert release.deployment_config('production', 'invalid override') == CONFIG
    overridden = {**staging, 'worker': 'another-staging-worker'}
    assert release.deployment_config('staging', json.dumps(overridden)) == overridden


@pytest.mark.parametrize('key', ['worker', 'url', 'database_id', 'media_bucket'])
def test_staging_override_cannot_reuse_production_resources(key):
    staging = {**release.deployment_config('staging'), key: CONFIG[key]}
    with pytest.raises(release.ReleaseError, match='Staging must use its own'):
        release.deployment_config('staging', json.dumps(staging))


def test_staging_configuration_reports_malformed_override_without_echoing_it():
    with pytest.raises(release.ReleaseError, match='must be valid JSON'):
        release.deployment_config('staging', 'invalid override')


def before_migration(*paths):
    return SCHEMA[: -sum(len(path.read_text()) + 1 for path in paths)]


class FakeClient:
    config = CONFIG
    script = '/test-worker'

    def __init__(self):
        self.active = OLD
        self.db = LocalD1(before_migration(MIGRATIONS[-1]))
        self.db.db.execute("INSERT INTO runtime_config VALUES (1, 'fixture', 7654321, 'ExampleBot', 1)")
        self.db.db.commit()
        self.bot = {'id': 7654321}
        self.health = {}
        self.query = self.db.query
        self.calls = []
        self.competing = False
        self.unknown = False
        self.upload_fails = False
        self.receipt = {'confirmed': True, 'build': BUILD}
        self.build = BUILD
        self.probe = {'ok': True, 'build': BUILD, 'mode': 'silent'}

    def current(self):
        return self.active

    def check_settings(self):
        self.calls.append(('CHECK', 'settings', None))

    def check_inherited_bindings(self):
        return True

    def request(self, method, path, body=None, content_type=None, public=False, legacy=False, *, proof=None):
        self.calls.append((method, path, body))
        if path == '/health':
            return {'version': '2.4.1', **self.health, **({'build': self.build} if self.active == NEW else {})}
        if path == '/admin/status':
            assert legacy == (self.active['versions'] == OLD['versions'])
            return {'active': True, 'bindings_ready': True, 'bot': self.bot,
                    'build': self.build if self.active == NEW else None,
                    'webhook': {'url': CONFIG['url'] + '/webhook', 'pending_update_count': 0}}
        if path == '/admin/release-test':
            assert public and method == 'POST' and proof and len(proof) == 64
            digest = release.sha256(proof.encode()).hexdigest()
            assert self.query(f"SELECT build FROM release_checks WHERE nonce='verify-release:{digest}'") == [[{'build': BUILD}]]
            return self.probe
        if path.startswith('/admin/status?release_check='):
            return self.receipt
        if method == 'POST' and path.endswith('/versions?bindings_inherit=strict'):
            assert not any('CREATE ' in sql or 'INSERT ' in sql for sql in self.db.calls)
            if self.upload_fails:
                raise release.ReleaseError('Upload failed')
            return {'id': 'new-version'}
        if method == 'POST' and path.endswith('/deployments'):
            assert body['strategy'] == 'percentage'
            if body['versions'] == OLD['versions']:
                self.active = RESTORED
                return {'id': 'rollback'}
            assert body['versions'] == NEW['versions']
            self.active = COMPETING if self.competing else NEW
            if self.unknown:
                raise release.ReleaseError('response lost')
            return {'id': NEW['id']}
        raise AssertionError((method, path))


@pytest.fixture(autouse=True)
def no_real_waits(monkeypatch):
    monkeypatch.setattr(release.time, 'sleep', lambda _: None)


def deploy(client, tmp_path, *, timeout=5):
    return release.deploy(client, 'bundle', '2.4.1', BUILD, SCHEMA, MIGRATIONS,
                          tmp_path / 'rollback.json', timeout)


def test_release_records_the_returned_ids_and_requires_a_telegram_receipt(tmp_path):
    client = FakeClient()
    result = deploy(client, tmp_path)
    artifact = json.loads((tmp_path / 'rollback.json').read_text())
    assert result['build'] == BUILD
    assert artifact['previous'] == OLD
    assert artifact['candidate'] == NEW
    assert result['telegram_check'] == 'silent'
    assert sum(path == '/admin/release-test' for _, path, _ in client.calls) == 1
    assert not any(path.startswith('/admin/status?release_check=') for _, path, _ in client.calls)
    assert client.query(f'SELECT COUNT(*) AS n FROM {LEDGER}')[0][0]['n'] == len(MIGRATIONS)
    assert '7654321' not in json.dumps(artifact)


@pytest.mark.parametrize('bot', [None, {}, {'id': True}, {'id': -10}, {'id': '7654321'}, {'id': 1234567}])
def test_wrong_or_missing_bot_stops_before_upload_without_disclosing_ids(tmp_path, bot):
    client = FakeClient()
    client.bot = bot
    with pytest.raises(release.ReleaseError, match='Telegram') as exc:
        deploy(client, tmp_path)
    assert '7654321' not in str(exc.value) and '1234567' not in str(exc.value)
    assert not any('/versions' in path for _, path, _ in client.calls)
    assert not (tmp_path / 'rollback.json').exists()


def test_unactivated_target_cannot_pass_with_another_workers_healthy_webhook(tmp_path):
    client = FakeClient()
    client.query('UPDATE runtime_config SET activated=0')
    with pytest.raises(release.ReleaseError, match='target database'):
        deploy(client, tmp_path)
    assert client.active == OLD


def test_wrong_bot_after_activation_restores_the_previous_version(tmp_path):
    client = FakeClient()
    request = client.request

    def swapped_bot(method, path, *args, **kwargs):
        response = request(method, path, *args, **kwargs)
        if path == '/admin/status' and client.active == NEW:
            response['bot'] = {'id': 1234567}
        return response

    client.request = swapped_bot
    with pytest.raises(release.ReleaseError, match='target database'):
        deploy(client, tmp_path)
    assert client.active == RESTORED


@pytest.mark.parametrize('count', [None, False, True, 0, '1', 3])
def test_automatic_delivery_requires_valid_group_configuration(tmp_path, count):
    client = FakeClient()
    client.health = {'mode': 'automatic-official-links', 'approved_groups': count}
    with pytest.raises(release.ReleaseError, match='approved group'):
        deploy(client, tmp_path)
    assert client.active == OLD


@pytest.mark.parametrize('count', [1, 2])
def test_separate_test_and_live_group_counts_are_supported(tmp_path, count):
    client = FakeClient()
    client.health = {'mode': 'automatic-official-links', 'approved_groups': count}
    assert deploy(client, tmp_path)['active']


def test_release_never_rolls_back_the_other_deployment_seen_after_activation(tmp_path):
    client = FakeClient()
    client.competing = True
    with pytest.raises(release.ReleaseError, match='active deployment or version changed'):
        deploy(client, tmp_path)
    assert client.active == COMPETING
    assert json.loads((tmp_path / 'rollback.json').read_text())['candidate'] == NEW
    assert sum(path.endswith('/deployments') for _, path, _ in client.calls) == 1


def test_manual_rollback_requires_the_owned_version_inside_the_deployment():
    client = FakeClient()
    client.active = {'id': NEW['id'], 'versions': COMPETING['versions']}
    with pytest.raises(release.ReleaseError, match='active deployment or version changed'):
        release.rollback(client, {'candidate': NEW, 'previous': OLD})
    assert not client.calls


def test_release_does_not_infer_ownership_after_an_ambiguous_activation(tmp_path):
    client = FakeClient()
    client.unknown = True
    with pytest.raises(release.ReleaseError, match='outcome uncertain'):
        deploy(client, tmp_path)
    assert 'candidate' not in json.loads((tmp_path / 'rollback.json').read_text())
    assert sum(path.endswith('/deployments') for _, path, _ in client.calls) == 1


def test_matching_semver_with_wrong_build_rolls_back_the_owned_candidate(tmp_path):
    client = FakeClient()
    client.build = 'b' * 40
    with pytest.raises(release.ReleaseError, match='build/bindings'):
        deploy(client, tmp_path)
    assert client.active == RESTORED


def test_missing_telegram_receipt_rolls_back_the_owned_candidate(tmp_path):
    client = FakeClient()
    client.receipt = {}
    with pytest.raises(release.ReleaseError, match='Telegram webhook update'):
        release.deploy(client, 'bundle', '2.4.1', BUILD, SCHEMA, MIGRATIONS, tmp_path / 'manual.json', 0, manual=True)
    assert client.active == RESTORED


def test_failed_version_upload_leaves_d1_untouched(tmp_path):
    client = FakeClient()
    client.upload_fails = True
    with pytest.raises(release.ReleaseError, match='Upload failed'):
        deploy(client, tmp_path)
    assert client.active == OLD
    assert not any('CREATE ' in sql or 'INSERT ' in sql for sql in client.db.calls)


def test_staging_artifact_records_checks_digest_and_verified_rollback(tmp_path, monkeypatch):
    client = FakeClient()
    client.probe['mode'] = 'staging'
    evidence = {'clean': 123, 'cron': 124}
    monkeypatch.setattr(release, 'staging_drill', lambda *args: evidence)
    path = tmp_path / 'staging.json'
    result = release.deploy(client, 'bundle', '2.4.1', BUILD, SCHEMA, MIGRATIONS, path, 5, drill_timeout=1)
    assert result['staging_checks'] == evidence
    assert result['staging_rollback'] == client.active == RESTORED
    assert result['bundle_sha256'] == release.sha256(b'bundle').hexdigest()
    assert json.loads(path.read_text())['verification'] == result


def test_only_release_proof_requests_get_extended_timeout(monkeypatch):
    from unittest.mock import MagicMock
    client = release.Client('api-key', 'admin-key', CONFIG)
    opener = MagicMock()
    opener.open.return_value.__enter__.return_value.read.return_value = b'{"ok":true}'
    monkeypatch.setattr(client, 'opener', opener)
    assert client.request('GET', '/health', public=True) == {'ok': True}
    assert opener.open.call_args.kwargs['timeout'] == 30
    assert client.request('POST', '/admin/release-test', {}, public=True, proof='a'*64) == {'ok': True}
    assert opener.open.call_args.kwargs['timeout'] == 90
    with pytest.raises(release.ReleaseError, match='Invalid release check target'):
        client.request('POST', '/wrong', {}, public=True, proof='a'*64)
    assert opener.open.call_count == 2


def test_inherited_bindings_checked_against_latest_upload(monkeypatch):
    client = release.Client('api-key', 'admin-key', CONFIG)
    bindings = [{'name': name, 'type': 'secret_text'} for name in release.REQUIRED_SECRETS | {'SETUP_HASH'}]
    responses = {'versions?per_page=1': {'items': [{'id': 'latest'}]},
                 'latest': {'resources': {'bindings': bindings}}}
    monkeypatch.setattr(client, 'request', lambda method, path: responses[path.rsplit('/', 1)[-1]])
    assert client.check_inherited_bindings()
    bindings[:] = [binding for binding in bindings if binding['name'] != 'ADMIN_HASH']
    with pytest.raises(release.ReleaseError, match='Missing secret bindings.*ADMIN_HASH'):
        client.check_inherited_bindings()


def test_release_rejects_a_split_traffic_baseline(tmp_path):
    client = FakeClient()
    client.active = {'id': 'split', 'versions': [{'version_id': 'one', 'percentage': 50},
                                                 {'version_id': 'two', 'percentage': 50}]}
    with pytest.raises(release.ReleaseError, match='100%'):
        deploy(client, tmp_path)
    assert not client.calls


@pytest.mark.parametrize('initial_schema', [SCHEMA, before_migration(MIGRATIONS[-1])])
def test_schema_migration_preserves_data_and_runs_once(initial_schema):
    fixture = LocalD1(initial_schema)
    fixture.query("INSERT INTO chat_settings(chat_id, rate_limit) VALUES (71, 11)")
    migrate(fixture.query, SCHEMA, MIGRATIONS)
    assert fixture.query("SELECT rate_limit FROM chat_settings WHERE chat_id=71") == [[{'rate_limit': 11}]]
    assert fixture.query(f"SELECT COUNT(*) AS n FROM {LEDGER}") == [[{'n': len(MIGRATIONS)}]]
    fixture.calls.clear()
    migrate(fixture.query, SCHEMA, MIGRATIONS)
    assert not any('CREATE ' in sql or 'INSERT ' in sql for sql in fixture.calls)


def test_release_stops_on_incompatible_existing_schema_before_upload(tmp_path):
    client = FakeClient()
    client.query('DROP TABLE free_daily_usage; CREATE TABLE free_daily_usage (invalid TEXT)')
    with pytest.raises(SchemaError, match='Incompatible D1 schema: free_daily_usage'):
        deploy(client, tmp_path)
    assert not any(path.endswith('/versions?bindings_inherit=strict') for _, path, _ in client.calls)


def test_migration_rejects_an_altered_ledgered_file():
    fixture = LocalD1(SCHEMA)
    migrate(fixture.query, SCHEMA, MIGRATIONS)
    fixture.query(f"UPDATE {LEDGER} SET sha256='incorrect' WHERE name='{MIGRATIONS[-1].name}'")
    with pytest.raises(SchemaError, match='Previously applied migration changed'):
        migrate(fixture.query, SCHEMA, MIGRATIONS)


def test_release_multipart_preserves_required_bindings_and_attests_to_build():
    meta = release.metadata(CONFIG, BUILD)
    assert {b['name'] for b in meta['bindings'] if b['type'] == 'inherit'} == {
        'ALLOWED_CHAT_IDS', 'ADMIN_HASH', 'CONFIG_KEY', 'RELEASE_CHAT_ID', 'WEBHOOK_SECRET'}
    assert {b['type'] for b in meta['bindings']} == {'d1', 'inherit', 'plain_text'}
    assert not any(b['name'] == 'MEDIA_BUCKET' for b in meta['bindings'])
    assert 'limits' not in meta
    assert meta['usage_model'] == 'standard'
    body, kind = release.upload_body(CONFIG, 'export default {};', BUILD)
    assert kind.startswith('multipart/form-data; boundary=')
    for value in ['name="metadata"', 'filename="worker.js"', 'export default {};', BUILD]:
        assert value.encode() in body


def test_release_settings_rejects_cron_drift_and_sampled_traces(monkeypatch):
    client = release.Client('api-key', 'admin-key', CONFIG)
    responses = {'schedules': {'schedules': [{'cron': CONFIG['cron']}]},
                 'script-settings': {'observability': {'enabled': True, 'traces': {'enabled': True, 'head_sampling_rate': 0}}}}
    monkeypatch.setattr(client, 'request', lambda method, path: responses[path.rsplit('/', 1)[-1]])
    client.check_settings()
    responses['script-settings']['observability']['traces']['head_sampling_rate'] = 0.1
    with pytest.raises(release.ReleaseError, match='sampled Worker traces'):
        client.check_settings()
    responses['schedules']['schedules'] = []
    with pytest.raises(release.ReleaseError, match='cron'):
        client.check_settings()


def test_release_version_guard_catches_missing_documentation(tmp_path, monkeypatch):
    from tools import check_release
    (tmp_path / 'cloudflare/src').mkdir(parents=True)
    (tmp_path / 'cloudflare/src/version.js').write_text("export const VERSION='2.2.0';")
    (tmp_path / 'README.md').write_text('version 2.1.0')
    monkeypatch.setattr(check_release, 'ROOT', tmp_path)
    with pytest.raises(SystemExit, match='must document Worker 2.2.0'):
        check_release.check()


def test_release_rejects_an_accidental_paid_size_cpu_allowance():
    with pytest.raises(release.ReleaseError, match='Free-tier policy'):
        release.metadata({**CONFIG, 'limits': {'cpu_ms': 30000}}, BUILD)


@pytest.mark.parametrize('bad', [{}, {'ok': False}, {'build': 'b' * 40}, {'mode': 'staging'}])
def test_bad_automated_receipt_rolls_back_without_reposting(tmp_path, bad):
    client = FakeClient()
    client.probe = {**client.probe, **bad} if bad else {}
    with pytest.raises(release.ReleaseError, match='Automatic Telegram check failed'):
        deploy(client, tmp_path)
    assert client.active == RESTORED
    assert sum(path == '/admin/release-test' for _, path, _ in client.calls) == 1


def test_staging_waits_for_bot_test_and_cron_for_this_build():
    client = FakeClient()
    client.active = NEW
    drill = 'f' * 32
    client.query(f"INSERT INTO release_checks VALUES ('tested:{drill}','{BUILD}',111),('cron:{drill}','{BUILD}',112)")
    assert release.staging_drill(client, NEW, BUILD, drill, 5, 'tested') == {'clean': 111, 'cron': 112}
