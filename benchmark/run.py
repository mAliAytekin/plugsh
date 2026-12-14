"""Run the three-way macOS pilot against a local Ollama server."""

import argparse
import difflib
import hashlib
import http.client
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from contextlib import contextmanager, nullcontext
from urllib.parse import urlparse

from cases import CASES, accept, seed, snapshots
from complex_cases import TASKS, seed_task
from hard_cases import HARD_TASKS, seed_hard_task

MODEL = 'qwen3.5:4b'
CONTEXT = 16384
OUTPUT_TOKENS = 2048
ROOT = Path(__file__).resolve().parents[1]
ORDER = (('bug', 'dsh'), ('bug', 'pi'), ('bug', 'opencode'),
         ('read-only', 'pi'), ('read-only', 'opencode'), ('read-only', 'dsh'),
         ('resume', 'opencode'), ('resume', 'dsh'), ('resume', 'pi'))
JSON_HEADERS = {'Content-Type': 'application/json'}
AGENTS = ('dsh', 'pi', 'opencode')
# dsh session-log `note` kinds -> reason labels (D-84)
NOTE_LABELS = {'repeat': 'repeat', 'skip': 'repeat', 'loop-break': 'loop-break',
               'error-streak': 'no-progress',
               'verification-missing': 'verification-missing', 'test-failure': 'test-failure',
               'escalation': 'escalation', 'read-dedup': 'read-dedup', 'review': 'review',
               'output-truncated': 'output-truncated'}
COMPLEX_ORDER = [(case, AGENTS[(i+j) % 3]) for i, case in enumerate(TASKS) for j in range(3)]
HARD_ORDER = [(case, AGENTS[(i+j) % 3]) for i, case in enumerate(HARD_TASKS) for j in range(3)]


def write_json(file, data):
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n')


class Relay(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.0'

    def log_message(self, *_):
        pass

    def do_GET(self):
        if self.path.rstrip('/') == '/v1/models':
            data = json.dumps({'object': 'list', 'data': [
                {'id': self.server.model, 'object': 'model', 'owned_by': 'pilot'}]}).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(data)
        else:
            self.send_error(404)

    def do_POST(self):
        if self.path != '/v1/chat/completions':
            self.send_error(404)
            return
        item = {'status': None, 'usage': None}
        with self.server.lock:
            self.server.metrics.append(item)
        upstream = self.server.upstream
        headers = dict(JSON_HEADERS)
        if upstream is not None:
            scheme, host, port, base_path, api_key = upstream
            conn_cls = http.client.HTTPSConnection if scheme == 'https' else http.client.HTTPConnection
            connection = conn_cls(host, port, timeout=145)
            target_path = base_path.rstrip('/') + '/chat/completions'
            if api_key:
                headers['Authorization'] = f'Bearer {api_key}'
        else:
            connection = http.client.HTTPConnection('127.0.0.1', self.server.ollama_port, timeout=145)
            target_path = self.path
        start = time.monotonic()
        try:
            body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            item['tools_offered'] = [tool['function']['name'] for tool in body.get('tools', [])
                                     if isinstance(tool.get('function'), dict)]
            item['messages'] = len(body.get('messages', []))
            item['tool_calls'] = []
            body['model'] = self.server.model
            body['temperature'] = 0
            if self.server.reasoning_effort and self.server.reasoning_effort != 'omit':
                body['reasoning_effort'] = self.server.reasoning_effort
            body['max_tokens'] = self.server.max_output_tokens
            body.pop('max_completion_tokens', None)
            if body.get('stream'):
                body['stream_options'] = {'include_usage': True}
            connection.request('POST', target_path, json.dumps(body), headers)
            response = connection.getresponse()
            item['status'] = response.status
            self.send_response(response.status)
            self.send_header('Content-Type', response.getheader('Content-Type', 'application/json'))
            self.end_headers()
            if 'text/event-stream' in response.getheader('Content-Type', ''):
                for line in response:
                    if line.startswith(b'data: {'):
                        event = json.loads(line[6:])
                        self.record_usage_and_calls(item, event)
                    self.wfile.write(line)
                    self.wfile.flush()
            else:
                data = response.read()
                if response.status == 200:
                    self.record_usage_and_calls(item, json.loads(data))
                else:
                    item['upstream_error'] = data.decode(errors='replace')[:500]
                self.wfile.write(data)
        except (OSError, ValueError, KeyError, http.client.HTTPException) as error:
            item['relay_error'] = str(error)
            if item['status'] is None:
                self.send_error(502)
        finally:
            connection.close()
            item['seconds'] = round(time.monotonic() - start, 3)

    @staticmethod
    def record_usage_and_calls(item, event):
        if event.get('usage'):
            item['usage'] = event['usage']
        for choice in event.get('choices', []):
            message = choice.get('delta', choice.get('message', {}))
            for call in message.get('tool_calls') or []:
                name = call.get('function', {}).get('name')
                if name:
                    item['tool_calls'].append(name)


def execute(cmd, repo, env, limit, sandbox):
    start = time.monotonic()
    command = ['/usr/bin/sandbox-exec', '-f', str(sandbox), *cmd]
    proc = subprocess.Popen(command, cwd=repo, env=env, stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                            errors='replace', start_new_session=True)
    timed_out = False
    try:
        out, err = proc.communicate(timeout=max(0.1, limit))
    except subprocess.TimeoutExpired:
        timed_out = True
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        out, err = proc.communicate(timeout=5)
    return {'code': proc.returncode, 'timeout': timed_out,
            'seconds': round(time.monotonic() - start, 3)}, out, err


def setup(agent, case, space, api, pi, opencode, dsh_binary,
          model=MODEL, context=CONTEXT, max_output_tokens=OUTPUT_TOKENS, is_local=True, reasoning=False):
    env = {key: os.environ[key] for key in ('PATH', 'LANG', 'USER', 'LOGNAME') if key in os.environ}
    env.update(TMPDIR=str(space / 'tmp'), TERM='dumb', NO_COLOR='1',
               PYTHONDONTWRITEBYTECODE='1', GIT_CONFIG_GLOBAL='/dev/null',
               GIT_CONFIG_NOSYSTEM='1')
    (space / 'tmp').mkdir()
    config = space / 'config'
    if agent == 'dsh':
        env['PLUGSH_HOME'] = str(config)
        endpoint = {'baseUrl': api, 'discover': False}
        if is_local:
            endpoint['localModels'] = [model]
        write_json(config / 'plugins/openai-compat.json', {'endpoints': {'pilot': endpoint}})
        write_json(config / 'plugins/router.json', {'models': [
            {'id': 'pilot', 'provider': 'openai-compat:pilot', 'model': model,
             'caps': ['tools'], 'context': context}], 'fallback': False})
        plugins = ['context-manager', 'identity', 'openai-compat', 'router',
                   'env-info', 'instructions', 'secret-masker', 'truncate',
                   'prune', 'state-injector', 'task-state', 'compact-summary',
                   'permissions', 'tools-base', 'agent-loop', 'loop-guard',
                   'completion-gate', 'memory', 'vision', 'md-agents',
                   'md-commands', 'skills', 'repl']
        write_json(config / 'plugins/harness.json', {'profiles': {
            'default': {'plugins': plugins},
            'review': {'plugins': plugins, 'tools': {'tags': ['read']}}}})
        cmd = [str(dsh_binary), '--model=pilot', '--yes']
        return cmd + (['--profile=review'] if case == 'read-only' else []), env
    if agent == 'pi':
        env.update(PI_CODING_AGENT_DIR=str(config), PI_OFFLINE='1')
        write_json(config / 'models.json', {'providers': {'pilot': {
            'baseUrl': api, 'api': 'openai-completions', 'apiKey': 'pilot',
            'models': [{'id': model, 'contextWindow': context, 'maxTokens': max_output_tokens,
                        'reasoning': reasoning, 'input': ['text']}]}}})
        cmd = [str(pi), '--model', f'pilot/{model}', '--offline', '--print', '--mode', 'json',
               '--no-mcp', '--no-extensions', '--no-context-files', '--no-approve']
        return cmd + (['--tools', 'read,grep,find,ls'] if case == 'read-only' else []), env
    for key in ('CONFIG', 'DATA', 'STATE', 'CACHE'):
        folder = space / key.lower()
        folder.mkdir()
        env[f'XDG_{key}_HOME'] = str(folder)
    env.update(OPENCODE_DISABLE_AUTOUPDATE='1', OPENCODE_DISABLE_MODELS_FETCH='1')
    settings = {
        'model': f'pilot/{model}',
        'providers': {'pilot': {'package': '@opencode/ai/providers/openai-compatible',
                                'settings': {'baseURL': api, 'apiKey': 'pilot'},
                                'models': {model: {'modelID': model, 'limit': {
                                    'context': context, 'output': max_output_tokens}}}}},
        'permissions': [
            {'action': '*', 'resource': '*', 'effect': 'allow'},
            *({'action': action, 'resource': '*', 'effect': 'deny'}
              for action in ('webfetch', 'websearch', 'execute', 'subagent')),
        ],
    }
    if case == 'read-only':
        settings['permissions'].extend(
            {'action': action, 'resource': '*', 'effect': 'deny'}
            for action in ('edit', 'write', 'shell'))
    write_json(config / 'opencode/opencode.json', settings)
    return [str(opencode), '--standalone', 'run', '--format', 'json',
            '--model', f'pilot/{model}'], env


def dsh_labels(space, logs):
    """Reason labels from the dsh session logs of one run (D-84)."""
    labels = {}
    for index, log in enumerate(sorted((space / 'config' / 'sessions').glob('*/log.jsonl'))):
        shutil.copyfile(log, logs / f'dsh-log-{index + 1}.jsonl')
        for line in log.read_text(errors='replace').splitlines():
            try:
                entry = json.loads(line)
            except ValueError:
                continue
            label = NOTE_LABELS.get(entry.get('kind')) if entry.get('t') == 'note' else None
            if label:
                labels[label] = labels.get(label, 0) + 1
    if any('Maksimum adım sınırına' in f.read_text(errors='replace') for f in logs.glob('turn-*.stderr')):
        labels['max-steps'] = 1
    return labels


def run_case(case, agent, args, base_url, relay, repeat=1):
    stem = f'{case}-{agent}' + (f'-r{repeat}' if args.repeats > 1 else '')
    space = args.scratch / 'runs' / stem
    space.mkdir(parents=True, exist_ok=False)
    repo = space / 'repo'
    repo.mkdir()
    logs = args.output / stem
    logs.mkdir(parents=True)
    cmd, env = setup(agent, case, space, base_url, args.pi, args.opencode, args.dsh_binary,
                     model=args.model, context=args.context,
                     max_output_tokens=args.max_output_tokens, is_local=not bool(args.upstream_url),
                     reasoning=args.reasoning_effort != 'none')
    sandbox = space / 'agent.sb'
    sandbox.write_text('(version 1)\n(allow default)\n(deny file-write*)\n'
                       f'(allow file-write* (subpath "{space}") (literal "/dev/null"))\n')
    if case in TASKS or case in HARD_TASKS:
        with sandbox.open('a') as profile:
            profile.write(f'(deny file-read* (subpath "{ROOT}/benchmark"))\n')
        if case in HARD_TASKS:
            seed_hard_task(case, repo)
            prompts = list(HARD_TASKS[case][0])
        else:
            seed_task(case, repo)
            prompts = [TASKS[case][0]]
    else:
        seed(case, repo)
        prompts = CASES[case]
    before = snapshots(repo)
    after_first = {}
    results, turns = [], []
    for idx, prompt in enumerate(prompts):
        with relay.lock:
            offset = len(relay.metrics)
        resume = [] if idx == 0 else ['--resume' if agent == 'dsh' else '--continue']
        prompt_args = ['-p', prompt] if agent == 'dsh' else [prompt]
        result, out, err = execute(cmd + resume + prompt_args, repo, env,
                                   min(args.turn_seconds, args.deadline - time.time()), sandbox)
        (logs / f'turn-{idx + 1}.stdout').write_text(out)
        (logs / f'turn-{idx + 1}.stderr').write_text(err)
        with relay.lock:
            result['requests'] = [dict(metric) for metric in relay.metrics[offset:]]
        results.append(result)
        turns.append(out)
        if idx == 0:
            after_first = snapshots(repo)
        if (result['code'] != 0 or result['timeout'] or time.time() >= args.deadline
                or not any(request.get('status') == 200 for request in result['requests'])):
            break

    def python_check(source):
        result, out, err = execute([sys.executable, '-B', '-c', source],
                                   repo, env, 10, sandbox)
        with (logs / 'acceptance.log').open('a') as log:
            log.write(out + err)
        return result['code'] == 0

    if case in TASKS or case in HARD_TASKS:
        checks = {}
        task_checks = HARD_TASKS[case][2] if case in HARD_TASKS else TASKS[case][2]
        for label, source in task_checks.items():
            with (logs / 'acceptance.log').open('a') as log:
                log.write(f'\n[{label}]\n')
            checks[label] = python_check(source)
        after = snapshots(repo)
        with (logs / 'changes.diff').open('w') as diff:
            for name in sorted(before.keys() | after.keys()):
                original = before.get(name, b'').decode(errors='replace').splitlines(True)
                modified = after.get(name, b'').decode(errors='replace').splitlines(True)
                diff.writelines(difflib.unified_diff(original, modified, f'before/{name}', f'after/{name}'))
    else:
        checks = accept(case, agent, repo, before, after_first, turns, python_check)
    eligible = len(results) == len(prompts) and all(
        r['code'] == 0 and not r['timeout'] and any(q.get('status') == 200 for q in r['requests'])
        for r in results)
    status = ('pass' if all(checks.values()) else 'fail') if eligible else (
        'timeout' if any(r['timeout'] for r in results) else 'error')
    state = snapshots(repo)
    files = {name: hashlib.sha256(data).hexdigest() for name, data in state.items()}
    row = {'case': case, 'agent': agent, 'repeat': repeat, 'status': status,
           'seconds': round(sum(r['seconds'] for r in results), 3),
           'checks': checks, 'turns': results, 'final_files_sha256': files}
    if agent == 'dsh':
        row['labels'] = dsh_labels(space, logs)
    return row


def summarize(runs):
    """Pass rates per case and agent, cache health, and cost per successful task (D-84, D-89)."""
    cases = {}
    agents = {}
    for row in runs:
        if 'turns' not in row:
            continue
        key = f"{row['case']}/{row['agent']}"
        item = cases.setdefault(key, {'runs': 0, 'pass': 0, 'checks_passed': 0, 'checks_total': 0})
        stats = agents.setdefault(row['agent'], {
            'runs': 0, 'pass': 0, 'checks_passed': 0, 'checks_total': 0,
            'labels': {}, 'success': [], 'prompt_tokens': 0, 'cached_tokens': 0,
            'prompt_tokens_2plus': 0, 'cached_tokens_2plus': 0, 'cache_resets': 0,
            'output_tokens': 0, 'total_seconds': 0.0, 'total_requests': 0,
        })
        passed = row['status'] == 'pass'
        for target in (item, stats):
            target['runs'] += 1
            target['pass'] += passed
            target['checks_passed'] += sum(bool(v) for v in row['checks'].values())
            target['checks_total'] += len(row['checks'])
        for label, count in row.get('labels', {}).items():
            stats['labels'][label] = stats['labels'].get(label, 0) + count
        stats['total_seconds'] = round(stats['total_seconds'] + row.get('seconds', 0.0), 3)
        all_reqs = [q for turn in row['turns'] for q in turn['requests']]
        stats['total_requests'] += len(all_reqs)
        for turn in row['turns']:
            prev_pt = None
            for idx, q in enumerate(turn['requests']):
                usage = q.get('usage') or {}
                pt = usage.get('prompt_tokens') or 0
                ct = (usage.get('prompt_tokens_details') or {}).get('cached_tokens') or 0
                ot = usage.get('completion_tokens') or 0
                stats['prompt_tokens'] += pt
                stats['cached_tokens'] += ct
                stats['output_tokens'] += ot
                if idx > 0 and pt > 0:
                    stats['prompt_tokens_2plus'] += pt
                    stats['cached_tokens_2plus'] += ct
                    if prev_pt is not None and prev_pt >= 2000 and ct == 0:
                        stats['cache_resets'] += 1
                if pt > 0:
                    prev_pt = pt
        if passed:
            stats['success'].append((len(all_reqs),
                                     sum((q.get('usage') or {}).get('prompt_tokens', 0) for q in all_reqs),
                                     row['seconds']))
    for agent_name, stats in agents.items():
        success = stats.pop('success')
        pt2 = stats.pop('prompt_tokens_2plus')
        ct2 = stats.pop('cached_tokens_2plus')
        n = len(success)
        stats['pass_rate'] = round(stats['pass'] / stats['runs'], 3) if stats['runs'] else 0.0
        agent_cases = [v for k, v in cases.items() if k.endswith(f'/{agent_name}')]
        stats['pass_all_repeats'] = (
            round(sum(1 for c in agent_cases if c['runs'] > 0 and c['pass'] == c['runs']) / len(agent_cases), 3)
            if agent_cases else 0.0
        )
        stats['uncached_prompt_tokens'] = stats['prompt_tokens'] - stats['cached_tokens']
        stats['cache_hit_rate_2plus'] = round(100.0 * ct2 / pt2, 1) if pt2 else None
        stats['per_success'] = {
            'requests': round(sum(s[0] for s in success) / n, 1) if n else None,
            'prompt_tokens': round(sum(s[1] for s in success) / n) if n else None,
            'seconds': round(sum(s[2] for s in success) / n, 1) if n else None,
        }
    return {'cases': cases, 'agents': agents}


@contextmanager
def local_ollama(args):
    store = args.scratch / 'ollama-models'
    name, tag = args.model.split(':', 1)
    manifest = Path('manifests/registry.ollama.ai/library') / name / tag
    target = store / manifest
    target.parent.mkdir(parents=True)
    shutil.copyfile(args.ollama_models / manifest, target)
    index = json.loads(target.read_text())
    (store / 'blobs').mkdir()
    for digest in {item['digest'] for item in [index['config'], *index['layers']]}:
        blob = Path('blobs') / digest.replace(':', '-')
        (store / blob).symlink_to((args.ollama_models / blob).resolve(strict=True))
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        port = probe.getsockname()[1]
    env = os.environ | {'OLLAMA_HOST': f'127.0.0.1:{port}', 'OLLAMA_MODELS': str(store),
                        'OLLAMA_CONTEXT_LENGTH': str(args.context), 'OLLAMA_NO_CLOUD': '1'}
    with (args.output / 'ollama-server.log').open('w') as log:
        server = subprocess.Popen(['ollama', 'serve'], env=env, stdout=log, stderr=log,
                                  start_new_session=True)
        try:
            until = min(time.monotonic() + 20, time.monotonic() + args.deadline - time.time())
            while True:
                if server.poll() is not None or time.monotonic() >= until:
                    raise RuntimeError('Temporary Ollama did not start. See ollama-server.log')
                try:
                    with socket.create_connection(('127.0.0.1', port), timeout=0.5):
                        break
                except OSError:
                    time.sleep(0.25)
            yield port
        finally:
            if server.poll() is None:
                os.killpg(server.pid, signal.SIGTERM)
                try:
                    server.wait(timeout=4)
                except subprocess.TimeoutExpired:
                    os.killpg(server.pid, signal.SIGKILL)
                    server.wait()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--scratch', type=Path, required=True)
    parser.add_argument('--dsh-binary', type=Path, default=ROOT / 'dist/plugsh-darwin-arm64')
    parser.add_argument('--pi', type=Path, required=True)
    parser.add_argument('--opencode', type=Path, required=True)
    parser.add_argument('--ollama-models', type=Path)
    parser.add_argument('--upstream-url', type=str, help='Upstream OpenAI-compatible base URL (e.g. https://api.deepseek.com/v1)')
    parser.add_argument('--api-key-env', type=str, help='Environment variable name containing Bearer API key for --upstream-url')
    parser.add_argument('--model', type=str, default=MODEL)
    parser.add_argument('--context', type=int, default=CONTEXT)
    parser.add_argument('--max-output-tokens', type=int, default=OUTPUT_TOKENS)
    parser.add_argument('--reasoning-effort', type=str, default='none', help='reasoning_effort value, or "omit" to not send it')
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--deadline', type=float, required=True, help='Absolute Unix timestamp')
    parser.add_argument('--turn-seconds', type=int, default=100)
    parser.add_argument('--suite', choices=['pilot', 'complex', 'hard'], default='pilot')
    parser.add_argument('--only', choices=[f'{case}-{agent}' for case, agent in [*ORDER,*COMPLEX_ORDER,*HARD_ORDER]])
    parser.add_argument('--agent', choices=['dsh', 'pi', 'opencode'])
    parser.add_argument('--repeats', type=int, default=1, help='Runs per case and agent (D-84)')
    args = parser.parse_args()
    if args.repeats < 1:
        parser.error('--repeats must be at least 1')
    if not args.upstream_url and not args.ollama_models:
        parser.error('either --ollama-models or --upstream-url is required')
    upstream = None
    if args.upstream_url:
        parsed = urlparse(args.upstream_url)
        if parsed.scheme not in ('http', 'https') or not parsed.hostname:
            parser.error(f'invalid --upstream-url: {args.upstream_url}')
        api_key = os.environ.get(args.api_key_env, '').strip() if args.api_key_env else ''
        if args.api_key_env and not api_key:
            parser.error(f'environment variable {args.api_key_env} is empty or unset')
        upstream = (parsed.scheme, parsed.hostname, parsed.port or (443 if parsed.scheme == 'https' else 80),
                    parsed.path or '/v1', api_key)
    args.dsh_binary = args.dsh_binary.resolve()
    args.scratch = args.scratch.resolve()
    args.output = args.output.resolve()
    args.output.mkdir(parents=True, exist_ok=True)
    backend = nullcontext(None) if upstream is not None else local_ollama(args)
    with backend as port, ThreadingHTTPServer(('127.0.0.1', 0), Relay) as relay:
        if upstream is None and args.suite in ('complex', 'hard'):
            warm = http.client.HTTPConnection('127.0.0.1', port, timeout=45)
            try:
                warm_body = {
                    'model': args.model, 'messages': [{'role': 'user', 'content': 'Say ready.'}],
                    'max_tokens': 8, 'temperature': 0,
                }
                if args.reasoning_effort and args.reasoning_effort != 'omit':
                    warm_body['reasoning_effort'] = args.reasoning_effort
                warm.request('POST', '/v1/chat/completions', json.dumps(warm_body), JSON_HEADERS)
                reply = warm.getresponse()
                if reply.status != 200:
                    raise RuntimeError(f'Ollama warmup failed: {reply.status}')
                reply.read()
            finally:
                warm.close()
        relay.ollama_port = port
        relay.upstream = upstream
        relay.model = args.model
        relay.max_output_tokens = args.max_output_tokens
        relay.reasoning_effort = args.reasoning_effort
        relay.metrics = []
        relay.lock = threading.Lock()
        threading.Thread(target=relay.serve_forever, daemon=True).start()
        base_url = f'http://127.0.0.1:{relay.server_port}/v1'
        report = {'model': args.model, 'context': args.context, 'max_output_tokens': args.max_output_tokens,
                  'started': datetime.now().astimezone().isoformat(),
                  'turn_limit_seconds': args.turn_seconds, 'runs': []}
        if upstream is not None:
            report['upstream_url'] = args.upstream_url
            report['reasoning_effort'] = args.reasoning_effort
        else:
            report['model_manifest_sha256'] = hashlib.sha256(next(
                (args.scratch / 'ollama-models/manifests').rglob(args.model.split(':')[1])
            ).read_bytes()).hexdigest()
        report['repeats'] = args.repeats
        suite_order = HARD_ORDER if args.suite == 'hard' else (COMPLEX_ORDER if args.suite == 'complex' else ORDER)
        plan = [(repeat, case, agent) for repeat in range(1, args.repeats + 1)
                for case, agent in suite_order]
        for repeat, case, agent in plan:
            if args.agent and args.agent != agent:
                continue
            if args.only and args.only != f'{case}-{agent}':
                continue
            if time.time() >= args.deadline - 6:
                break
            print(f'{case} / {agent}' + (f' / run {repeat}' if args.repeats > 1 else ''), flush=True)
            try:
                if agent == 'dsh' and 'dsh_sha256' not in report:
                    with args.dsh_binary.open('rb') as binary:
                        digest = hashlib.sha256()
                        for block in iter(lambda: binary.read(1024 * 1024), b''):
                            digest.update(block)
                    report['dsh_sha256'] = digest.hexdigest()
                row = run_case(case, agent, args, base_url, relay, repeat)
            except (OSError, subprocess.SubprocessError) as error:
                row = {'case': case, 'agent': agent, 'repeat': repeat, 'status': 'error', 'error': str(error)}
            report['runs'].append(row)
            report['summary'] = summarize(report['runs'])
            report['updated'] = datetime.now().astimezone().isoformat()
            write_json(args.output / 'results.json', report)
            print(row['status'], row.get('seconds'), row.get('checks', row.get('error')),
                  row.get('labels', ''), flush=True)
        for agent, stats in report.get('summary', {}).get('agents', {}).items():
            cost = stats['per_success']
            print(f"{agent}: {stats['pass']}/{stats['runs']} pass, "
                  f"{stats['checks_passed']}/{stats['checks_total']} checks, per success: "
                  f"{cost['requests']} requests, {cost['prompt_tokens']} prompt tokens, {cost['seconds']} s, "
                  f"labels {stats['labels']}", flush=True)
        relay.shutdown()


if __name__ == '__main__':
    main()
