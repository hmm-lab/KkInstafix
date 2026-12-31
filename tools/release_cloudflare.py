"""Deploy a tested Worker version, verify Telegram delivery and guard code rollback."""
import argparse
from hashlib import sha256
import json
import os
import re
import secrets
import sys
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

if __package__:
    from .d1_release import SchemaError, contracts, migrate
else:
    from d1_release import SchemaError, contracts, migrate

ROOT = Path(__file__).resolve().parent.parent
CLOUDFLARE = ROOT / 'cloudflare'
REQUIRED_SECRETS = {'ALLOWED_CHAT_IDS', 'ADMIN_HASH', 'CONFIG_KEY', 'RELEASE_CHAT_ID', 'WEBHOOK_SECRET'}


class ReleaseError(Exception):
    pass


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Client:
    def __init__(self, token, admin, config, legacy_admin=None):
        self.token, self.admin, self.config = token, admin, config
        self.legacy_admin = legacy_admin or admin
        self.opener = build_opener(NoRedirects())

    def request(self, method, path, body=None, content_type='application/json', public=False, legacy=False, *, proof=None):
        endpoint = self.config['url'] + path if public else 'https://api.cloudflare.com/client/v4' + path
        credential = (self.legacy_admin if legacy else self.admin) if public else self.token
        headers = {'Content-Type': content_type, 'User-Agent': 'KkInstafix-release'}
        if proof is not None:
            if not public or path != '/admin/release-test' or method != 'POST':
                raise ReleaseError('Invalid release check target')
            credential = proof
        if not public or method != 'GET':
            headers['Authorization'] = 'Bearer ' + credential
        if body is not None and not isinstance(body, bytes):
            body = json.dumps(body).encode()
        try:
            with self.opener.open(Request(endpoint, data=body, headers=headers, method=method), timeout=90 if proof is not None else 30) as response:
                data = json.loads(response.read(1024 * 1024))
        except (HTTPError, URLError, TimeoutError, ValueError):
            raise ReleaseError(f'{method} {path.split("?")[0]}: request failed') from None
        if public:
            return data
        if not data.get('success'):
            raise ReleaseError(f'{method} {path}: API rejected request')
        return data['result']

    @property
    def script(self):
        return f"/accounts/{self.config['account_id']}/workers/scripts/{self.config['worker']}"

    def current(self):
        deployments = self.request('GET', self.script + '/deployments')['deployments']
        if not deployments:
            raise ReleaseError('An existing Worker deployment is required')
        return deployments[0]

    def query(self, sql):
        path = f"/accounts/{self.config['account_id']}/d1/database/{self.config['database_id']}/query"
        results = self.request('POST', path, {'sql': sql})
        if not results or any(result.get('success') is not True for result in results):
            raise ReleaseError('D1 did not confirm all statements')
        return [result.get('results', []) for result in results]

    def check_settings(self):
        items = self.request('GET', self.script + '/schedules')['schedules']
        if {item['cron'] for item in items} != {self.config['cron']}:
            raise ReleaseError('The target Worker cron differs from deployment configuration')
        settings = self.request('GET', self.script + '/script-settings')
        observability = settings.get('observability') or {}
        traces = observability.get('traces') or {}
        if observability.get('enabled') and traces.get('enabled') and traces.get('head_sampling_rate', 1) != 0:
            raise ReleaseError('Disable sampled Worker traces before releasing to protect Telegram token URLs')

    def check_inherited_bindings(self):
        # Strict inheritance resolves against the latest upload, even if it serves no traffic.
        versions = self.request('GET', self.script + '/versions?per_page=1')['items']
        if not versions:
            raise ReleaseError('No uploaded Worker version to inherit bindings from')
        version = self.request('GET', self.script + '/versions/' + versions[0]['id'])
        secret_names = {binding['name'] for binding in version['resources']['bindings']
                        if binding['type'] == 'secret_text'}
        missing = REQUIRED_SECRETS - secret_names
        if missing:
            raise ReleaseError('Missing secret bindings on the latest upload: ' + ', '.join(sorted(missing)))
        return 'SETUP_HASH' in secret_names


def validate_config(config):
    url = urlsplit(config['url'])
    if (url.scheme != 'https' or not url.hostname or url.port or url.username or url.password or
            url.path or url.query or url.fragment):
        raise ReleaseError('Deployment URL must be an HTTPS origin')
    if config.get('usage_model') != 'standard' or config.get('limits'):
        raise ReleaseError('Free-tier policy forbids custom CPU limits or legacy usage models')
    if not re.fullmatch(r'[0-9a-f]{32}', config['account_id']) or not re.fullmatch(r'[a-z0-9-]+', config['worker']):
        raise ReleaseError('Invalid Cloudflare account or Worker name')
    if not re.fullmatch(r'[0-9a-f-]{36}', config['database_id']) or len(config['cron'].split()) != 5:
        raise ReleaseError('Invalid D1 database ID or cron schedule')
    if 'media_bucket' in config and not re.fullmatch(r'[a-z0-9][a-z0-9-]{1,62}[a-z0-9]', config['media_bucket']):
        raise ReleaseError('Invalid R2 media bucket name')


def deployment_config(target, staging_override=None):
    production = json.loads((CLOUDFLARE / 'deployment.json').read_text())
    if target == 'production':
        return production
    try:
        staging = json.loads(staging_override or (CLOUDFLARE / 'staging-deployment.json').read_text())
    except json.JSONDecodeError:
        raise ReleaseError('The staging deployment configuration must be valid JSON') from None
    required = {'account_id', 'worker', 'url', 'database_id', 'compatibility_date', 'usage_model', 'cron'}
    if not isinstance(staging, dict) or required - staging.keys() or any(
            not isinstance(staging[key], str) for key in required):
        raise ReleaseError('The staging configuration must include the Worker, URL, D1, compatibility and cron fields')
    if (staging['account_id'], staging['worker']) == (production['account_id'], production['worker']) or any(
            staging[key] == production[key] for key in ('url', 'database_id')):
        raise ReleaseError('Staging must use its own Worker, URL and D1 database')
    if staging['compatibility_date'] != production['compatibility_date']:
        raise ReleaseError('Staging must use the production compatibility date')
    bucket = staging.get('media_bucket')
    if production.get('media_bucket') and (not isinstance(bucket, str) or not bucket or bucket == production['media_bucket']):
        raise ReleaseError('Staging must use its own R2 media bucket')
    return staging


def metadata(config, build, *, keep_setup=False, drill=None):
    validate_config(config)
    inherited = sorted(REQUIRED_SECRETS | ({'SETUP_HASH'} if keep_setup else set()))
    bindings = [{'type': 'inherit', 'name': name} for name in inherited]
    if drill:
        bindings.append({'type': 'plain_text', 'name': 'RELEASE_DRILL', 'text': drill})
    # Retain bucket identifiers for migration checks only. The Worker has no media access.
    return {'main_module': 'worker.js', 'compatibility_date': config['compatibility_date'],
            'usage_model': config['usage_model'],
            'bindings': [{'type': 'd1', 'name': 'DB', 'database_id': config['database_id']},
                         *bindings,
                         {'type': 'plain_text', 'name': 'WEBHOOK_URL', 'text': config['url'] + '/webhook'},
                         {'type': 'plain_text', 'name': 'RELEASE_BUILD', 'text': build}]}


def upload_body(config, bundle, build, *, keep_setup=False, drill=None):
    boundary = 'kkinstafix-release-' + secrets.token_hex(16)
    parts = []
    for name, content, kind, filename in [('metadata', json.dumps(metadata(config, build, keep_setup=keep_setup, drill=drill)), 'application/json', ''),
                                           ('worker.js', bundle, 'application/javascript+module', '; filename="worker.js"')]:
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"{filename}\r\nContent-Type: {kind}\r\n\r\n{content}\r\n')
    return (''.join(parts) + f'--{boundary}--\r\n').encode(), 'multipart/form-data; boundary=' + boundary


def verify_bot_identity(client, status):
    # /admin/status uses Telegram getMe. Read the intended database independently
    # so a Worker pointing at the wrong D1 cannot validate itself.
    bot = status.get('bot')
    reported = bot.get('id') if isinstance(bot, dict) else None
    if type(reported) is not int or reported <= 0:
        raise ReleaseError('Telegram did not confirm the bot identity')
    rows = client.query('SELECT bot_id FROM runtime_config WHERE id=1 AND activated=1')
    if rows != [[{'bot_id': reported}]]:
        raise ReleaseError('Telegram bot does not match the activated bot in the target database')


def verify(client, version, build=None):
    health = client.request('GET', '/health', public=True)
    status = client.request('POST', '/admin/status', {}, public=True, legacy=build is None)
    if health.get('version') != version or not status.get('active'):
        raise ReleaseError('Deployment readiness/version verification failed')
    if build is not None and (health.get('build') != build or status.get('build') != build or not status.get('bindings_ready')):
        raise ReleaseError('Deployment build/bindings verification failed')
    webhook = status.get('webhook', {})
    if webhook.get('url') != client.config['url'] + '/webhook':
        raise ReleaseError('Webhook target verification failed')
    verify_bot_identity(client, status)
    if health.get('mode') == 'automatic-official-links' and (
            type(health.get('approved_groups')) is not int or health['approved_groups'] not in (1, 2)):
        raise ReleaseError('The automatic Worker has no valid approved group configuration')
    return {'version': version, 'build': build, 'active': True, 'pending_updates': webhook.get('pending_update_count')}


def deployment_versions(version_id):
    return [{'version_id': version_id, 'percentage': 100}]


def check_ownership(client, expected):
    current = client.current()
    if current.get('id') != expected['id'] or current.get('versions') != expected['versions']:
        raise ReleaseError('The active deployment or version changed')


def rollback(client, state):
    check_ownership(client, state['candidate'])
    versions = state['previous']['versions']
    deployment = client.request('POST', client.script + '/deployments',
                                {'strategy': 'percentage', 'versions': versions})
    restored = {'id': deployment['id'], 'versions': versions}
    verify_deployment(client, restored, state['previous_version'], state.get('previous_build'))
    return restored


def verify_deployment(client, deployment, version, build):
    for attempt in range(3):
        check_ownership(client, deployment)
        try:
            result = verify(client, version, build)
        except ReleaseError:
            if attempt == 2:
                raise
            time.sleep(2)
        else:
            check_ownership(client, deployment)
            return result


def telegram_check(client, candidate, build, timeout):
    nonce = secrets.token_hex(16)
    print(f'Send /releasecheck {nonce} from the configured Telegram release chat.', flush=True)
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        check_ownership(client, candidate)
        try:
            receipt = client.request('POST', '/admin/status?release_check=' + nonce, {}, public=True)
        except ReleaseError:
            receipt = {}
        if receipt.get('confirmed') and receipt.get('build') == build:
            return
        time.sleep(5)
    raise ReleaseError('The expected build did not confirm a Telegram webhook update')


def automatic_check(client, candidate, build, drill):
    check_ownership(client, candidate)
    if not re.fullmatch(r'[a-f0-9]{40,64}', build):
        raise ReleaseError('Invalid release check build')
    proof = secrets.token_hex(32)
    digest = sha256(proof.encode()).hexdigest()
    client.query("INSERT INTO release_checks VALUES "
                 f"('verify-release:{digest}', '{build}', unixepoch())")
    # Never replay an ambiguous request. A failed check rolls back the owned deployment.
    receipt = client.request('POST', '/admin/release-test', {}, public=True, proof=proof)
    if receipt != {'ok': True, 'build': build, 'mode': 'staging' if drill else 'silent'}:
        raise ReleaseError('Automatic Telegram check failed')
    check_ownership(client, candidate)
    return receipt['mode']


def staging_drill(client, candidate, build, drill, timeout, check='clean'):
    if check == 'clean':
        print('In the approved staging release group send /clean with a public post URL.', flush=True)
    elif check != 'tested':
        raise ReleaseError('Invalid staging verification mode')
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        check_ownership(client, candidate)
        [rows] = client.query(
            f"SELECT nonce, ts FROM release_checks WHERE build='{build}' "
            f"AND nonce IN ('{check}:{drill}', 'cron:{drill}')"
        )
        if {row['nonce'] for row in rows} == {f'{check}:{drill}', f'cron:{drill}'}:
            return {('clean' if row['nonce'].startswith(check + ':') else 'cron'): row['ts'] for row in rows}
        time.sleep(15)
    raise ReleaseError('Staging did not confirm link cleaning and scheduled work')


def preflight(client, schema, migrations):
    before = client.current()
    if len(before.get('versions', [])) != 1 or before['versions'][0].get('percentage') != 100:
        raise ReleaseError('A single 100% current deployment is required for safe rollback')
    client.check_settings()
    keep_setup = client.check_inherited_bindings()
    old_health = client.request('GET', '/health', public=True)
    verify(client, old_health['version'], old_health.get('build'))
    plan = migrate(client.query, schema, migrations, plan_only=True)
    check_ownership(client, before)
    return before, old_health, keep_setup, plan


def deploy(client, bundle, version, build, schema, migrations, artifact, canary_timeout, *, drill_timeout=None, manual=False):
    before, old_health, keep_setup, _ = preflight(client, schema, migrations)
    drill = secrets.token_hex(16) if drill_timeout is not None else None
    state = {'previous': before, 'previous_version': old_health['version'], 'previous_build': old_health.get('build')}
    artifact.write_text(json.dumps(state, indent=2))
    body, content_type = upload_body(client.config, bundle, build, keep_setup=keep_setup, drill=drill)
    version_id = client.request('POST', client.script + '/versions?bindings_inherit=strict', body, content_type)['id']
    check_ownership(client, before)
    migrate(client.query, schema, migrations)
    check_ownership(client, before)
    versions = deployment_versions(version_id)
    try:
        deployment = client.request('POST', client.script + '/deployments', {'strategy': 'percentage', 'versions': versions})
    except ReleaseError:
        # A lost response cannot establish deployment ownership.
        raise ReleaseError('Activation outcome uncertain; inspect Cloudflare deployment history before retrying') from None
    candidate = {'id': deployment['id'], 'versions': versions}
    state['candidate'] = candidate
    artifact.write_text(json.dumps(state, indent=2))
    try:
        result = verify_deployment(client, candidate, version, build)
        client.check_settings()
        if manual:
            telegram_check(client, candidate, build, canary_timeout)
            result['telegram_check'] = 'manual'
        else:
            result['telegram_check'] = automatic_check(client, candidate, build, drill)
        if drill:
            result['staging_checks'] = staging_drill(client, candidate, build, drill, drill_timeout,
                                                     'clean' if manual else 'tested')
        check_ownership(client, candidate)
    except ReleaseError:
        # Ownership is rechecked by rollback before it sends any write.
        rollback(client, state)
        raise
    if drill:
        result['staging_rollback'] = rollback(client, state)
    result['bundle_sha256'] = sha256(bundle.encode()).hexdigest()
    state['verification'] = result
    artifact.write_text(json.dumps(state, indent=2))
    print(json.dumps({'deployment': candidate['id'], **result}), flush=True)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dry-run', action='store_true')
    parser.add_argument('--preflight', action='store_true', help='Check the live target without deploying or migrating')
    parser.add_argument('--rollback', type=Path, help='Restore the previous version from a rollback artifact')
    parser.add_argument('--artifact', type=Path, default=Path('release-rollback.json'))
    parser.add_argument('--target', choices=('production', 'staging'), default='production')
    parser.add_argument('--build', default=os.environ.get('GITHUB_SHA'))
    parser.add_argument('--manual-telegram', action='store_true', help='Require human Telegram messages for troubleshooting')
    parser.add_argument('--canary-timeout', type=int, default=360)
    parser.add_argument('--staging-drill-timeout', type=int, help='Require live link cleaning, cron and rollback on staging')
    args = parser.parse_args()
    if args.staging_drill_timeout is not None and (args.target != 'staging' or args.staging_drill_timeout < 1):
        parser.error('--staging-drill-timeout requires staging and a positive duration')
    if sum(map(bool, [args.dry_run, args.preflight, args.rollback])) > 1:
        parser.error('Choose only one of --dry-run, --preflight or --rollback')
    config = deployment_config(args.target, os.environ.get('KKINSTAFIX_STAGING_CONFIG'))
    validate_config(config)
    version = re.search(r"VERSION='([^']+)'", (CLOUDFLARE / 'src/version.js').read_text())[1]
    migrations = sorted((CLOUDFLARE / 'migrations').glob('*.sql'))
    schema = (CLOUDFLARE / 'schema.sql').read_text()
    bundle = '' if args.rollback or args.preflight else (CLOUDFLARE / 'dist/worker.js').read_bytes().decode()
    if not args.rollback and not args.preflight and version not in bundle:
        raise ReleaseError('Build the current Worker before releasing')
    build = args.build or sha256(bundle.encode()).hexdigest()
    if not re.fullmatch(r'[a-f0-9]{40,64}', build):
        raise ReleaseError('Invalid build identity')
    if args.dry_run:
        contracts(schema, migrations)
        upload_body(config, bundle, build)
        print(json.dumps({'version': version, 'build': build, 'worker': config['worker'],
                          'migrations': len(migrations), 'network_requests': 0}))
        return
    credentials = {key: os.environ.get(key) for key in ('CLOUDFLARE_API_TOKEN', 'KKINSTAFIX_ADMIN_KEY')}
    missing = [key for key, value in credentials.items() if not value]
    if missing:
        raise ReleaseError(f'Missing {args.target} release secrets: ' + ', '.join(missing))
    token, admin = credentials.values()
    client = Client(token, admin, config, os.environ.get('KKINSTAFIX_LEGACY_ADMIN_KEY'))
    if args.rollback:
        state = json.loads(args.rollback.read_text())
        if 'candidate' not in state:
            raise ReleaseError('The artifact does not identify an owned deployment')
        rollback(client, state)
    elif args.preflight:
        deployment, _, _, plan = preflight(client, schema, migrations)
        print(json.dumps({'deployment': deployment, 'migration_plan': plan}), flush=True)
    else:
        deploy(client, bundle, version, build, schema, migrations,
               args.artifact, args.canary_timeout, drill_timeout=args.staging_drill_timeout, manual=args.manual_telegram)


if __name__ == '__main__':
    try:
        main()
    except (ReleaseError, SchemaError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
