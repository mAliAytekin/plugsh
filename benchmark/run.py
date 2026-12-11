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
from contextlib import contextmanager

from cases import CASES, accept, seed, snapshots
from complex_cases import TASKS, seed_task

MODEL = 'qwen3.5:4b'
CONTEXT = 16384
OUTPUT_TOKENS = 2048
ROOT = Path(__file__).resolve().parents[1]
ORDER = (('bug', 'dsh'), ('bug', 'pi'), ('bug', 'opencode'),
         ('read-only', 'pi'), ('read-only', 'opencode'), ('read-only', 'dsh'),
         ('resume', 'opencode'), ('resume', 'dsh'), ('resume', 'pi'))
JSON_HEADERS = {'Content-Type': 'application/json'}
AGENTS = ('dsh', 'pi', 'opencode')
COMPLEX_ORDER = [(case, AGENTS[(i+j) % 3]) for i, case in enumerate(TASKS) for j in range(3)]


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
                {'id': MODEL, 'object': 'model', 'owned_by': 'ollama'}]}).encode()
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
        connection = http.client.HTTPConnection('127.0.0.1', self.server.ollama_port, timeout=145)
        start = time.monotonic()
        try:
            body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            item['tools_offered'] = [tool['function']['name'] for tool in body.get('tools', [])
                                     if isinstance(tool.get('function'), dict)]
            item['messages'] = len(body.get('messages', []))
            item['tool_calls'] = []
            body['model'] = MODEL
            body['temperature'] = 0
            body['reasoning_effort'] = 'none'
            body['max_tokens'] = OUTPUT_TOKENS
            body.pop('max_completion_tokens', None)
            if body.get('stream'):
                body['stream_options'] = {'include_usage': True}
            connection.request('POST', self.path, json.dumps(body), JSON_HEADERS)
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


def setup(agent, case, space, api, pi, opencode, dsh_binary):
    env = {key: os.environ[key] for key in ('PATH', 'LANG', 'USER', 'LOGNAME') if key in os.environ}
    env.update(TMPDIR=str(space / 'tmp'), TERM='dumb', NO_COLOR='1',
               PYTHONDONTWRITEBYTECODE='1', GIT_CONFIG_GLOBAL='/dev/null',
               GIT_CONFIG_NOSYSTEM='1')
    (space / 'tmp').mkdir()
    config = space / 'config'
    if agent == 'dsh':
        env['DSH_HOME'] = str(config)
        write_json(config / 'plugins/openai-compat.json', {'endpoints': {
            'pilot': {'baseUrl': api, 'discover': False, 'localModels': [MODEL]}}})
        write_json(config / 'plugins/router.json', {'models': [
            {'id': 'pilot', 'provider': 'openai-compat:pilot', 'model': MODEL,
             'caps': ['tools'], 'context': CONTEXT}], 'fallback': False})
        plugins = ['context-manager', 'identity', 'openai-compat', 'router',
                   'env-info', 'instructions', 'secret-masker', 'truncate',
                   'prune', 'state-injector', 'compact-summary', 'permissions',
                   'tools-base', 'agent-loop', 'memory', 'vision', 'md-agents',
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
            'models': [{'id': MODEL, 'contextWindow': CONTEXT, 'maxTokens': OUTPUT_TOKENS,
                        'reasoning': False, 'input': ['text']}]}}})
        cmd = [str(pi), '--model', f'pilot/{MODEL}', '--offline', '--print', '--mode', 'json',
               '--no-mcp', '--no-extensions', '--no-context-files', '--no-approve']
        return cmd + (['--tools', 'read,grep,find,ls'] if case == 'read-only' else []), env
    for key in ('CONFIG', 'DATA', 'STATE', 'CACHE'):
        folder = space / key.lower()
        folder.mkdir()
        env[f'XDG_{key}_HOME'] = str(folder)
    env.update(OPENCODE_DISABLE_AUTOUPDATE='1', OPENCODE_DISABLE_MODELS_FETCH='1')
    settings = {
        'model': f'pilot/{MODEL}',
        'providers': {'pilot': {'package': '@opencode/ai/providers/openai-compatible',
                                'settings': {'baseURL': api, 'apiKey': 'pilot'},
                                'models': {MODEL: {'modelID': MODEL, 'limit': {
                                    'context': CONTEXT, 'output': OUTPUT_TOKENS}}}}},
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
            '--model', f'pilot/{MODEL}'], env


def run_case(case, agent, args, base_url, relay):
    stem = f'{case}-{agent}'
    space = args.scratch / 'runs' / stem
    space.mkdir(parents=True, exist_ok=False)
    repo = space / 'repo'
    repo.mkdir()
    logs = args.output / stem
    logs.mkdir(parents=True)
    cmd, env = setup(agent, case, space, base_url, args.pi, args.opencode, args.dsh_binary)
    sandbox = space / 'agent.sb'
    sandbox.write_text('(version 1)\n(allow default)\n(deny file-write*)\n'
                       f'(allow file-write* (subpath "{space}") (literal "/dev/null"))\n')
    if case in TASKS:
        with sandbox.open('a') as profile:
            profile.write(f'(deny file-read* (subpath "{ROOT}/benchmark"))\n')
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
                                   repo, env, 5, sandbox)
        with (logs / 'acceptance.log').open('a') as log:
            log.write(out + err)
        return result['code'] == 0

    if case in TASKS:
        checks = {}
        for label, source in TASKS[case][2].items():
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
    return {'case': case, 'agent': agent, 'status': status,
            'seconds': round(sum(r['seconds'] for r in results), 3),
            'checks': checks, 'turns': results, 'final_files_sha256': files}


@contextmanager
def local_ollama(args):
    store = args.scratch / 'ollama-models'
    name, tag = MODEL.split(':', 1)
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
                        'OLLAMA_CONTEXT_LENGTH': str(CONTEXT), 'OLLAMA_NO_CLOUD': '1'}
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
    parser.add_argument('--dsh-binary', type=Path, default=ROOT / 'dist/dsh-darwin-arm64')
    parser.add_argument('--pi', type=Path, required=True)
    parser.add_argument('--opencode', type=Path, required=True)
    parser.add_argument('--ollama-models', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--deadline', type=float, required=True, help='Absolute Unix timestamp')
    parser.add_argument('--turn-seconds', type=int, default=100)
    parser.add_argument('--suite', choices=['pilot', 'complex'], default='pilot')
    parser.add_argument('--only', choices=[f'{case}-{agent}' for case, agent in [*ORDER,*COMPLEX_ORDER]])
    parser.add_argument('--agent', choices=['dsh', 'pi', 'opencode'])
    args = parser.parse_args()
    args.dsh_binary = args.dsh_binary.resolve()
    args.scratch = args.scratch.resolve()
    args.output = args.output.resolve()
    args.output.mkdir(parents=True, exist_ok=True)
    with local_ollama(args) as port, ThreadingHTTPServer(('127.0.0.1', 0), Relay) as relay:
        if args.suite == 'complex':
            warm = http.client.HTTPConnection('127.0.0.1', port, timeout=45)
            try:
                warm.request('POST','/v1/chat/completions',json.dumps({
                    'model':MODEL, 'messages':[{'role':'user','content':'Say ready.'}],
                    'reasoning_effort':'none','max_tokens':8,'temperature':0}),JSON_HEADERS)
                reply = warm.getresponse()
                if reply.status != 200:
                    raise RuntimeError(f'Ollama warmup failed: {reply.status}')
                reply.read()
            finally:
                warm.close()
        relay.ollama_port = port
        relay.metrics = []
        relay.lock = threading.Lock()
        threading.Thread(target=relay.serve_forever, daemon=True).start()
        base_url = f'http://127.0.0.1:{relay.server_port}/v1'
        report = {'model': MODEL, 'context': CONTEXT, 'max_output_tokens': OUTPUT_TOKENS,
                  'model_manifest_sha256': hashlib.sha256(next(
                      (args.scratch / 'ollama-models/manifests').rglob(MODEL.split(':')[1])
                  ).read_bytes()).hexdigest(),
                  'started': datetime.now().astimezone().isoformat(),
                  'turn_limit_seconds': args.turn_seconds, 'runs': []}
        for case, agent in (COMPLEX_ORDER if args.suite == 'complex' else ORDER):
            if args.agent and args.agent != agent:
                continue
            if args.only and args.only != f'{case}-{agent}':
                continue
            if time.time() >= args.deadline - 6:
                break
            print(f'{case} / {agent}', flush=True)
            try:
                if agent == 'dsh' and 'dsh_sha256' not in report:
                    with args.dsh_binary.open('rb') as binary:
                        digest = hashlib.sha256()
                        for block in iter(lambda: binary.read(1024 * 1024), b''):
                            digest.update(block)
                    report['dsh_sha256'] = digest.hexdigest()
                row = run_case(case, agent, args, base_url, relay)
            except (OSError, subprocess.SubprocessError) as error:
                row = {'case': case, 'agent': agent, 'status': 'error', 'error': str(error)}
            report['runs'].append(row)
            report['updated'] = datetime.now().astimezone().isoformat()
            write_json(args.output / 'results.json', report)
            print(row['status'], row.get('seconds'), row.get('checks', row.get('error')), flush=True)
        relay.shutdown()


if __name__ == '__main__':
    main()
