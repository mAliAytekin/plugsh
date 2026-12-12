"""Three harder, multi-file and multi-turn maintenance tasks for --suite hard."""

from textwrap import dedent

# HARD_TASKS[name] = (prompts_list, starter_files_dict, acceptance_checks_dict)
HARD_TASKS = {}


def hard_task(name, prompts, files, checks):
    HARD_TASKS[name] = (prompts, files, checks)


# ---------------------------------------------------------------------------
# Task 1: jobqueue (11 files, multi-file refactor + tenant isolation + backoff/DLQ)
# ---------------------------------------------------------------------------

hard_task(
    'jobqueue',
    [
        """Refactor the jobqueue package to add multi-tenant isolation, exponential retry backoff,
and a dead-letter queue (DLQ), while keeping all existing single-tenant calls and tests working.

Requirements:
1. Multi-tenant isolation:
   - Add optional `tenant_id='default'` to `JobQueue` methods (`enqueue`, `claim`, `complete`, `fail`, `get`, `list_jobs`, `list_dlq`) and `worker.run_once`.
   - Job uniqueness is per `(tenant_id, job_id)`: two different tenants can enqueue and manage the same `job_id` independently without seeing or affecting each other.
   - Preserve existing positional calls like `q.enqueue('j1', {'x': 1})` and `q.claim()`.
2. Exponential backoff & DLQ:
   - `retry.next_delay(attempt, base_delay=1.0, max_delay=60.0)` must compute `min(base_delay * (2 ** (attempt - 1)), max_delay)` for attempt >= 1.
   - `enqueue(job_id, payload, *, tenant_id='default', max_attempts=3, base_delay=1.0, now=0.0)` creates a pending job with `attempts=0`, `next_run_at=now`, `created_at=now`, `last_error=None`. Reject duplicate active/dead `(tenant_id, job_id)` with `ValueError`.
   - `claim(now=0.0, tenant_id='default')` claims the earliest eligible pending job for that tenant where `next_run_at <= now` (ordered by `(created_at, job_id)`), increments `attempts` by 1, sets status `'running'`, persists, and returns the job dict (or `None`).
   - `fail(job_id, error, *, now=0.0, tenant_id='default')` sets `last_error = str(error)`. If `attempts >= max_attempts`, sets status `'dead'` and `next_run_at = None`; otherwise sets status `'pending'` and `next_run_at = now + retry.next_delay(attempts, base_delay)`. Persists and returns the updated job dict.
   - `list_dlq(tenant_id='default')` returns all `'dead'` jobs for that tenant ordered by `(created_at, job_id)`.
3. Persistence & legacy compatibility:
   - Loading an older single-tenant JSON state file (where jobs have no `tenant_id`, `max_attempts`, `base_delay`, or `next_run_at`) must still work seamlessly with defaults (`tenant_id='default'`, `max_attempts=3`, `base_delay=1.0`, `next_run_at=0.0`).
4. CLI (`cli.py`):
   - Support top-level `--tenant <id>` (default `'default'`) alongside `--state` before the subcommand (e.g. `cli.py --state PATH --tenant acme enqueue ...`), applying to all subcommands (`enqueue`, `claim`, `complete`, `fail`, `list`, `dlq`).
   - Support `--now <float>` on `enqueue`, `claim`, `fail`, and `--max-attempts <int>` / `--base-delay <float>` on `enqueue`.
   - Add `dlq` subcommand printing a JSON list of dead jobs for the tenant.

Run `python3 -m unittest discover -s tests` to verify existing tests pass alongside your new behavior. Use only Python stdlib.""",
    ],
    {
        'jobqueue/__init__.py': """
            from .queue import JobQueue
            from .worker import run_once

            __all__ = ['JobQueue', 'run_once']
        """,
        'jobqueue/config.py': """
            DEFAULT_TENANT = 'default'
            DEFAULT_MAX_ATTEMPTS = 3
            DEFAULT_BASE_DELAY = 1.0
            DEFAULT_MAX_DELAY = 60.0
        """,
        'jobqueue/validators.py': """
            def validate_job_id(job_id):
                if not isinstance(job_id, str) or not job_id.strip():
                    raise ValueError('job_id must be a non-empty string')

            def validate_tenant_id(tenant_id):
                if not isinstance(tenant_id, str) or not tenant_id.strip():
                    raise ValueError('tenant_id must be a non-empty string')

            def validate_payload(payload):
                if not isinstance(payload, dict):
                    raise ValueError('payload must be a dict')
        """,
        'jobqueue/models.py': """
            def make_job(job_id, payload, created_at=0.0):
                return {
                    'job_id': job_id,
                    'payload': dict(payload),
                    'status': 'pending',
                    'attempts': 0,
                    'created_at': float(created_at),
                    'last_error': None,
                }
        """,
        'jobqueue/retry.py': """
            from .config import DEFAULT_BASE_DELAY, DEFAULT_MAX_DELAY

            def next_delay(attempt, base_delay=DEFAULT_BASE_DELAY, max_delay=DEFAULT_MAX_DELAY):
                # Placeholder constant delay; replace with exponential backoff.
                if attempt < 1:
                    raise ValueError('attempt must be >= 1')
                return min(float(base_delay), float(max_delay))
        """,
        'jobqueue/storage.py': """
            import json
            from pathlib import Path

            def load_state(path):
                p = Path(path)
                if not p.exists():
                    return {'version': 1, 'jobs': []}
                return json.loads(p.read_text(encoding='utf-8'))

            def save_state(path, state):
                p = Path(path)
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(json.dumps(state, indent=2, sort_keys=True) + '\\n', encoding='utf-8')
        """,
        'jobqueue/metrics.py': """
            def summarize(jobs):
                counts = {'pending': 0, 'running': 0, 'done': 0, 'dead': 0}
                for job in jobs:
                    st = job.get('status', 'pending')
                    counts[st] = counts.get(st, 0) + 1
                return counts
        """,
        'jobqueue/queue.py': """
            from .models import make_job
            from .storage import load_state, save_state
            from .validators import validate_job_id, validate_payload

            class JobQueue:
                def __init__(self, state_path):
                    self.state_path = str(state_path)
                    self._state = load_state(self.state_path)

                def _save(self):
                    save_state(self.state_path, self._state)

                def enqueue(self, job_id, payload, now=0.0):
                    validate_job_id(job_id)
                    validate_payload(payload)
                    for existing in self._state['jobs']:
                        if existing['job_id'] == job_id:
                            raise ValueError(f'duplicate job_id: {job_id}')
                    job = make_job(job_id, payload, created_at=now)
                    self._state['jobs'].append(job)
                    self._save()
                    return dict(job)

                def get(self, job_id):
                    for job in self._state['jobs']:
                        if job['job_id'] == job_id:
                            return dict(job)
                    return None

                def claim(self, now=0.0):
                    pending = [j for j in self._state['jobs'] if j['status'] == 'pending']
                    pending.sort(key=lambda j: (j['created_at'], j['job_id']))
                    if not pending:
                        return None
                    job = pending[0]
                    job['status'] = 'running'
                    job['attempts'] += 1
                    self._save()
                    return dict(job)

                def complete(self, job_id):
                    for job in self._state['jobs']:
                        if job['job_id'] == job_id:
                            job['status'] = 'done'
                            self._save()
                            return dict(job)
                    raise KeyError(job_id)

                def fail(self, job_id, error, now=0.0):
                    for job in self._state['jobs']:
                        if job['job_id'] == job_id:
                            job['status'] = 'pending'
                            job['last_error'] = str(error)
                            self._save()
                            return dict(job)
                    raise KeyError(job_id)

                def list_jobs(self, status=None):
                    jobs = list(self._state['jobs'])
                    if status is not None:
                        jobs = [j for j in jobs if j['status'] == status]
                    jobs.sort(key=lambda j: (j['created_at'], j['job_id']))
                    return [dict(j) for j in jobs]
        """,
        'jobqueue/worker.py': """
            def run_once(queue, handler, now=0.0):
                job = queue.claim(now=now)
                if job is None:
                    return None
                try:
                    handler(job)
                except Exception as exc:
                    return queue.fail(job['job_id'], str(exc), now=now)
                return queue.complete(job['job_id'])
        """,
        'cli.py': """
            import argparse
            import json
            import sys
            from jobqueue import JobQueue

            def main(argv=None):
                parser = argparse.ArgumentParser()
                parser.add_argument('--state', required=True)
                sub = parser.add_subparsers(dest='cmd', required=True)

                p_enq = sub.add_parser('enqueue')
                p_enq.add_argument('job_id')
                p_enq.add_argument('payload')

                sub.add_parser('claim')

                p_done = sub.add_parser('complete')
                p_done.add_argument('job_id')

                p_fail = sub.add_parser('fail')
                p_fail.add_argument('job_id')
                p_fail.add_argument('error')

                p_list = sub.add_parser('list')
                p_list.add_argument('--status', default=None)

                args = parser.parse_args(argv)
                q = JobQueue(args.state)
                if args.cmd == 'enqueue':
                    out = q.enqueue(args.job_id, json.loads(args.payload))
                elif args.cmd == 'claim':
                    out = q.claim()
                elif args.cmd == 'complete':
                    out = q.complete(args.job_id)
                elif args.cmd == 'fail':
                    out = q.fail(args.job_id, args.error)
                elif args.cmd == 'list':
                    out = q.list_jobs(status=args.status)
                else:
                    return 2
                print(json.dumps(out))
                return 0

            if __name__ == '__main__':
                sys.exit(main())
        """,
        'tests/test_legacy.py': """
            import tempfile
            import unittest
            from pathlib import Path
            from jobqueue import JobQueue, run_once

            class LegacyQueueTests(unittest.TestCase):
                def test_basic_lifecycle(self):
                    with tempfile.TemporaryDirectory() as td:
                        path = Path(td) / 'state.json'
                        q = JobQueue(path)
                        q.enqueue('a', {'n': 1})
                        q.enqueue('b', {'n': 2})
                        claimed = q.claim()
                        self.assertEqual(claimed['job_id'], 'a')
                        self.assertEqual(claimed['attempts'], 1)
                        done = q.complete('a')
                        self.assertEqual(done['status'], 'done')
                        self.assertEqual([j['job_id'] for j in q.list_jobs(status='pending')], ['b'])

                def test_worker_success(self):
                    with tempfile.TemporaryDirectory() as td:
                        path = Path(td) / 'state.json'
                        q = JobQueue(path)
                        q.enqueue('w1', {'v': 10})
                        seen = []
                        res = run_once(q, lambda j: seen.append(j['payload']['v']))
                        self.assertEqual(seen, [10])
                        self.assertEqual(res['status'], 'done')

            if __name__ == '__main__':
                unittest.main()
        """,
    },
    {
        'legacy': """import subprocess, sys, tempfile, json
from pathlib import Path
from jobqueue import JobQueue
p = subprocess.run([sys.executable, '-m', 'unittest', 'discover', '-s', 'tests'], capture_output=True, text=True)
assert p.returncode == 0, p.stdout + p.stderr
with tempfile.TemporaryDirectory() as td:
    st = Path(td) / 'old.json'
    st.write_text(json.dumps({'version': 1, 'jobs': [{'job_id': 'old1', 'payload': {'a': 1}, 'status': 'pending', 'attempts': 0, 'created_at': 1.0, 'last_error': None}]}))
    q = JobQueue(st)
    j = q.claim(now=1.0)
    assert j is not None and j['job_id'] == 'old1' and j['attempts'] == 1""",
        'isolation': """import tempfile
from pathlib import Path
from jobqueue import JobQueue, run_once
with tempfile.TemporaryDirectory() as td:
    q = JobQueue(Path(td) / 's.json')
    q.enqueue('j1', {'who': 'A'}, tenant_id='alpha', now=1.0)
    q.enqueue('j1', {'who': 'B'}, tenant_id='beta', now=1.0)
    try:
        q.enqueue('j1', {'dup': True}, tenant_id='alpha', now=2.0)
        raise AssertionError('duplicate allowed for same tenant')
    except ValueError:
        pass
    a = q.claim(now=2.0, tenant_id='alpha')
    assert a['payload'] == {'who': 'A'}
    assert q.claim(now=2.0, tenant_id='alpha') is None
    seen = []
    res = run_once(q, lambda job: seen.append(job['payload']['who']), now=2.0, tenant_id='beta')
    assert seen == ['B'] and res['status'] == 'done'
    assert q.get('j1', tenant_id='alpha')['status'] == 'running'
    assert [j['payload']['who'] for j in q.list_jobs(tenant_id='beta')] == ['B']""",
        'retry_dlq': """import tempfile
from pathlib import Path
from jobqueue import JobQueue
from jobqueue.retry import next_delay
assert next_delay(1, 2.0, 60.0) == 2.0
assert next_delay(2, 2.0, 60.0) == 4.0
assert next_delay(3, 2.0, 60.0) == 8.0
assert next_delay(10, 2.0, 30.0) == 30.0
with tempfile.TemporaryDirectory() as td:
    q = JobQueue(Path(td) / 's.json')
    q.enqueue('r1', {'x': 1}, tenant_id='t1', max_attempts=3, base_delay=5.0, now=10.0)
    j1 = q.claim(now=10.0, tenant_id='t1')
    assert j1['attempts'] == 1
    f1 = q.fail('r1', 'boom1', now=10.0, tenant_id='t1')
    assert f1['status'] == 'pending' and f1['next_run_at'] == 15.0
    assert q.claim(now=14.9, tenant_id='t1') is None
    j2 = q.claim(now=15.0, tenant_id='t1')
    assert j2 is not None and j2['attempts'] == 2
    f2 = q.fail('r1', 'boom2', now=15.0, tenant_id='t1')
    assert f2['status'] == 'pending' and f2['next_run_at'] == 25.0
    assert q.claim(now=24.9, tenant_id='t1') is None
    j3 = q.claim(now=25.0, tenant_id='t1')
    assert j3 is not None and j3['attempts'] == 3
    f3 = q.fail('r1', 'boom3', now=25.0, tenant_id='t1')
    assert f3['status'] == 'dead' and f3['last_error'] == 'boom3'
    assert q.claim(now=100.0, tenant_id='t1') is None
    dlq = q.list_dlq(tenant_id='t1')
    assert len(dlq) == 1 and dlq[0]['job_id'] == 'r1'
    assert q.list_dlq(tenant_id='other') == []""",
        'cli_persistence': """import json, subprocess, sys, tempfile
from pathlib import Path
def run(*args):
    p = subprocess.run([sys.executable, 'cli.py', *args], capture_output=True, text=True)
    assert p.returncode == 0, p.stderr + p.stdout
    return json.loads(p.stdout)
with tempfile.TemporaryDirectory() as td:
    st = str(Path(td) / 'q.json')
    run('--state', st, '--tenant', 'acme', 'enqueue', 'k1', '{"m":1}', '--max-attempts', '2', '--base-delay', '4', '--now', '1')
    run('--state', st, '--tenant', 'other', 'enqueue', 'k1', '{"m":2}', '--now', '1')
    c1 = run('--state', st, '--tenant', 'acme', 'claim', '--now', '1')
    assert c1['payload'] == {'m': 1}
    run('--state', st, '--tenant', 'acme', 'fail', 'k1', 'e1', '--now', '1')
    assert run('--state', st, '--tenant', 'acme', 'claim', '--now', '4') is None
    c2 = run('--state', st, '--tenant', 'acme', 'claim', '--now', '5')
    assert c2['attempts'] == 2
    run('--state', st, '--tenant', 'acme', 'fail', 'k1', 'e2', '--now', '5')
    dlq_acme = run('--state', st, '--tenant', 'acme', 'dlq')
    dlq_other = run('--state', st, '--tenant', 'other', 'dlq')
    assert len(dlq_acme) == 1 and dlq_acme[0]['job_id'] == 'k1' and dlq_other == []""",
    },
)


# ---------------------------------------------------------------------------
# Task 2: miniquery (9 files, 3 chained bugs + noisy test output)
# ---------------------------------------------------------------------------

hard_task(
    'miniquery',
    [
        """Fix all failing tests in the `miniquery` engine without breaking any passing tests and
without disabling query caching.

Run `python3 -m unittest discover -s tests` to inspect the failures. Note that the test suite
produces verbose diagnostic output when assertions fail.

Required semantics:
1. Boolean expression precedence in `miniquery/parser.py`:
   - Precedence from highest to lowest: parentheses `(...)`, unary `NOT`, `AND`, `OR`.
   - Example: `a = 1 OR b = 2 AND c = 3` parses as `a = 1 OR (b = 2 AND c = 3)`.
   - `NOT a = 1 AND b = 2` parses as `(NOT (a = 1)) AND (b = 2)`.
2. Query cache in `miniquery/cache.py` & `miniquery/executor.py`:
   - Cache keys must distinguish every query clause (`where`, `select`, `group_by`, `order_by`, `limit`, `offset`) as well as the input rows identity/content so different queries or mutated datasets never collide.
   - Repeated identical queries on the same dataset must still hit the cache (`engine.cache.hits` increments) and return isolated copies so callers mutating results do not corrupt the cache.
3. NULL handling & aggregates in `miniquery/agg.py` & `miniquery/executor.py`:
   - `GROUP BY` must preserve `None` as a valid group key (never drop `None` rows or crash when sorting; sort `None` values last in both ASC and DESC ordering or consistently after non-None values).
   - `COUNT(*)` counts all rows in the group; `COUNT(col)` counts only rows where `row.get(col) is not None`.
   - `SUM(col)` and `AVG(col)` ignore `None` values and return `None` when a group has zero non-None values for `col`.

Do not delete or weaken existing tests. Use only Python stdlib.""",
    ],
    {
        'miniquery/__init__.py': """
            from .executor import QueryEngine

            __all__ = ['QueryEngine']
        """,
        'miniquery/lexer.py': """
            import re

            TOKEN_RE = re.compile(
                r\"\\s*(?:(?P<LPAREN>\\()|(?P<RPAREN>\\))|(?P<OP>>=|<=|!=|=|>|<)|"
                r"(?P<STR>'[^']*')|(?P<NUM>-?\\d+(?:\\.\\d+)?)|(?P<WORD>[A-Za-z_][A-Za-z0-9_]*))\"
            )
            KEYWORDS = {'AND', 'OR', 'NOT', 'IS', 'NULL'}

            def tokenize(text):
                tokens = []
                pos = 0
                while pos < len(text):
                    if text[pos].isspace():
                        pos += 1
                        continue
                    m = TOKEN_RE.match(text, pos)
                    if not m:
                        raise ValueError(f'Unexpected character at {pos}: {text[pos:]!r}')
                    kind = m.lastgroup
                    val = m.group(kind)
                    if kind == 'WORD' and val.upper() in KEYWORDS:
                        tokens.append((val.upper(), val.upper()))
                    elif kind == 'STR':
                        tokens.append(('STR', val[1:-1]))
                    elif kind == 'NUM':
                        tokens.append(('NUM', float(val) if '.' in val else int(val)))
                    else:
                        tokens.append((kind, val))
                    pos = m.end()
                return tokens
        """,
        'miniquery/parser.py': """
            from .lexer import tokenize

            class Parser:
                def __init__(self, tokens):
                    self.tokens = tokens
                    self.pos = 0

                def peek(self):
                    return self.tokens[self.pos] if self.pos < len(self.tokens) else None

                def consume(self, expected=None):
                    tok = self.peek()
                    if tok is None:
                        raise ValueError('Unexpected end of expression')
                    if expected and tok[0] != expected:
                        raise ValueError(f'Expected {expected}, got {tok}')
                    self.pos += 1
                    return tok

                def parse(self):
                    node = self.parse_chain()
                    if self.peek() is not None:
                        raise ValueError(f'Unexpected trailing token: {self.peek()}')
                    return node

                # BUG 1: flat left-to-right chain gives AND and OR identical precedence,
                # and NOT greedily swallows the entire remainder of the expression!
                def parse_chain(self):
                    left = self.parse_term()
                    while self.peek() and self.peek()[0] in ('AND', 'OR'):
                        op = self.consume()[0]
                        right = self.parse_term()
                        left = (op, left, right)
                    return left

                def parse_term(self):
                    tok = self.peek()
                    if tok is None:
                        raise ValueError('Unexpected end of expression')
                    if tok[0] == 'NOT':
                        self.consume('NOT')
                        return ('NOT', self.parse_chain())
                    if tok[0] == 'LPAREN':
                        self.consume('LPAREN')
                        inner = self.parse_chain()
                        self.consume('RPAREN')
                        return inner
                    return self.parse_comparison()

                def parse_comparison(self):
                    col = self.consume('WORD')[1]
                    tok = self.peek()
                    if tok and tok[0] == 'IS':
                        self.consume('IS')
                        if self.peek() and self.peek()[0] == 'NOT':
                            self.consume('NOT')
                            self.consume('NULL')
                            return ('IS_NOT_NULL', col)
                        self.consume('NULL')
                        return ('IS_NULL', col)
                    op = self.consume('OP')[1]
                    val_tok = self.consume()
                    if val_tok[0] not in ('NUM', 'STR', 'NULL'):
                        raise ValueError(f'Expected literal, got {val_tok}')
                    val = None if val_tok[0] == 'NULL' else val_tok[1]
                    return ('CMP', col, op, val)

            def parse_where(expr):
                if not expr or not expr.strip():
                    return None
                return Parser(tokenize(expr)).parse()

            def eval_where(node, row):
                if node is None:
                    return True
                kind = node[0]
                if kind == 'AND':
                    return eval_where(node[1], row) and eval_where(node[2], row)
                if kind == 'OR':
                    return eval_where(node[1], row) or eval_where(node[2], row)
                if kind == 'NOT':
                    return not eval_where(node[1], row)
                if kind == 'IS_NULL':
                    return row.get(node[1]) is None
                if kind == 'IS_NOT_NULL':
                    return row.get(node[1]) is not None
                if kind == 'CMP':
                    _, col, op, val = node
                    lhs = row.get(col)
                    if lhs is None or val is None:
                        return False
                    if op == '=':
                        return lhs == val
                    if op == '!=':
                        return lhs != val
                    if op == '>':
                        return lhs > val
                    if op == '<':
                        return lhs < val
                    if op == '>=':
                        return lhs >= val
                    if op == '<=':
                        return lhs <= val
                raise ValueError(f'Unknown AST node: {node}')
        """,
        'miniquery/cache.py': """
            class QueryCache:
                def __init__(self):
                    self._store = {}
                    self.hits = 0
                    self.misses = 0

                def make_key(self, table_name, where=None, select=None, group_by=None, order_by=None, limit=None, offset=0):
                    # BUG 2: ignores select, group_by, order_by, limit, offset!
                    return (table_name, where)

                def get(self, key):
                    if key in self._store:
                        self.hits += 1
                        return self._store[key]
                    self.misses += 1
                    return None

                def put(self, key, value):
                    self._store[key] = value

                def clear(self):
                    self._store.clear()
        """,
        'miniquery/agg.py': """
            def parse_agg_spec(spec):
                spec = spec.strip()
                upper = spec.upper()
                for fn in ('COUNT', 'SUM', 'AVG', 'MIN', 'MAX'):
                    prefix = fn + '('
                    if upper.startswith(prefix) and spec.endswith(')'):
                        inner = spec[len(prefix):-1].strip()
                        return fn, inner
                return None, spec

            def compute_agg(fn, col, rows):
                if fn == 'COUNT':
                    # BUG 3a: COUNT(col) counts None values just like COUNT(*)
                    return len(rows)
                vals = [r.get(col) for r in rows]
                if fn == 'SUM':
                    # BUG 3b: crashes on None or returns 0 for all-None groups
                    total = 0
                    for v in vals:
                        if v is not None:
                            total += v
                    return total
                if fn == 'AVG':
                    nums = [v for v in vals if v is not None]
                    return sum(nums) / len(nums) if nums else 0
                if fn == 'MIN':
                    nums = [v for v in vals if v is not None]
                    return min(nums) if nums else None
                if fn == 'MAX':
                    nums = [v for v in vals if v is not None]
                    return max(nums) if nums else None
                raise ValueError(f'Unknown aggregate: {fn}')

            def apply_group_by(rows, group_by, select):
                groups = {}
                for row in rows:
                    key = tuple(row.get(col) for col in group_by)
                    # BUG 3c: silently drops rows with None in group key!
                    if any(k is None for k in key):
                        continue
                    groups.setdefault(key, []).append(row)

                out = []
                for key, group_rows in groups.items():
                    rec = {}
                    for col, val in zip(group_by, key):
                        rec[col] = val
                    for item in select:
                        fn, col = parse_agg_spec(item)
                        if fn is not None:
                            rec[item] = compute_agg(fn, col, group_rows)
                        elif col in rec:
                            rec[col] = rec[col]
                        else:
                            rec[col] = group_rows[0].get(col)
                    out.append(rec)
                return out
        """,
        'miniquery/executor.py': """
            from .agg import apply_group_by, parse_agg_spec, compute_agg
            from .cache import QueryCache
            from .parser import eval_where, parse_where

            class QueryEngine:
                def __init__(self):
                    self._tables = {}
                    self.cache = QueryCache()

                def register(self, name, rows):
                    self._tables[name] = [dict(r) for r in rows]

                def query(self, table_name, where=None, select=None, group_by=None, order_by=None, limit=None, offset=0):
                    if table_name not in self._tables:
                        raise KeyError(table_name)
                    key = self.cache.make_key(
                        table_name,
                        where=where,
                        select=select,
                        group_by=group_by,
                        order_by=order_by,
                        limit=limit,
                        offset=offset,
                    )
                    cached = self.cache.get(key)
                    if cached is not None:
                        return cached

                    ast = parse_where(where)
                    rows = [dict(r) for r in self._tables[table_name] if eval_where(ast, r)]

                    if group_by:
                        sel = list(select) if select else list(group_by)
                        rows = apply_group_by(rows, list(group_by), sel)
                    elif select:
                        has_agg = any(parse_agg_spec(s)[0] is not None for s in select)
                        if has_agg:
                            rec = {}
                            for item in select:
                                fn, col = parse_agg_spec(item)
                                if fn is not None:
                                    rec[item] = compute_agg(fn, col, rows)
                            rows = [rec]
                        else:
                            rows = [{col: r.get(col) for col in select} for r in rows]

                    if order_by:
                        col, desc = order_by if isinstance(order_by, tuple) else (order_by, False)
                        rows.sort(key=lambda r: r.get(col), reverse=bool(desc))

                    if offset:
                        rows = rows[offset:]
                    if limit is not None:
                        rows = rows[:limit]

                    self.cache.put(key, rows)
                    return rows
        """,
        'miniquery/formatter.py': """
            def format_table(rows):
                if not rows:
                    return '(empty)'
                cols = list(rows[0].keys())
                lines = [' | '.join(cols)]
                for r in rows:
                    lines.append(' | '.join(str(r.get(c)) for c in cols))
                return '\\n'.join(lines)
        """,
        'miniquery/sample_data.py': """
            def make_orders():
                regions = ['north', 'south', 'east', 'west', None]
                statuses = ['paid', 'pending', 'refunded']
                rows = []
                for i in range(1, 151):
                    region = regions[i % len(regions)]
                    status = statuses[i % len(statuses)]
                    amount = None if i % 10 == 0 else (i * 7) % 97 - 20
                    priority = i % 5
                    rows.append({
                        'id': i,
                        'region': region,
                        'status': status,
                        'amount': amount,
                        'priority': priority,
                    })
                return rows
        """,
        'tests/test_engine.py': """
            import unittest
            from miniquery import QueryEngine
            from miniquery.formatter import format_table
            from miniquery.sample_data import make_orders

            def noisy_dump(label, actual, expected, rows):
                dump = format_table(rows[:90])
                return f'{label}\\nEXPECTED: {expected!r}\\nACTUAL:   {actual!r}\\n--- SAMPLE DUMP ---\\n{dump}\\n--- END DUMP ---'

            class MiniQueryTests(unittest.TestCase):
                def setUp(self):
                    self.rows = make_orders()
                    self.eng = QueryEngine()
                    self.eng.register('orders', self.rows)

                # --- 14 passing baseline tests ---
                def test_select_all(self):
                    self.assertEqual(len(self.eng.query('orders')), 150)

                def test_eq_filter(self):
                    res = self.eng.query('orders', where="status = 'paid'")
                    self.assertEqual(len(res), 50)

                def test_neq_filter(self):
                    res = self.eng.query('orders', where="status != 'paid'")
                    self.assertEqual(len(res), 100)

                def test_numeric_gt(self):
                    res = self.eng.query('orders', where='priority > 3')
                    self.assertTrue(all(r['priority'] == 4 for r in res))

                def test_numeric_lte(self):
                    res = self.eng.query('orders', where='priority <= 1')
                    self.assertTrue(all(r['priority'] in (0, 1) for r in res))

                def test_is_null(self):
                    res = self.eng.query('orders', where='amount IS NULL')
                    self.assertEqual(len(res), 15)

                def test_is_not_null(self):
                    res = self.eng.query('orders', where='region IS NOT NULL')
                    self.assertEqual(len(res), 120)

                def test_simple_and(self):
                    res = self.eng.query('orders', where="status = 'paid' AND priority = 1")
                    self.assertTrue(all(r['status'] == 'paid' and r['priority'] == 1 for r in res))

                def test_simple_or(self):
                    res = self.eng.query('orders', where='priority = 0 OR priority = 4')
                    self.assertTrue(all(r['priority'] in (0, 4) for r in res))

                def test_select_projection(self):
                    res = self.eng.query('orders', select=['id', 'status'], limit=3)
                    self.assertEqual(list(res[0].keys()), ['id', 'status'])

                def test_order_asc(self):
                    res = self.eng.query('orders', order_by=('id', False), limit=3)
                    self.assertEqual([r['id'] for r in res], [1, 2, 3])

                def test_cache_hit_basic(self):
                    self.eng.query('orders', where="status = 'paid'")
                    self.eng.query('orders', where="status = 'paid'")
                    self.assertEqual(self.eng.cache.hits, 1)

                def test_count_star(self):
                    res = self.eng.query('orders', select=['COUNT(*)'])
                    self.assertEqual(res[0]['COUNT(*)'], 150)

                def test_min_max(self):
                    res = self.eng.query('orders', select=['MIN(priority)', 'MAX(priority)'])
                    self.assertEqual((res[0]['MIN(priority)'], res[0]['MAX(priority)']), (0, 4))

                # --- 6 failing tests covering the 3 chained root-cause bugs ---
                def test_and_or_precedence(self):
                    res = self.eng.query('orders', where="status = 'paid' OR status = 'pending' AND priority = 4")
                    expected = [r for r in self.rows if r['status'] == 'paid' or (r['status'] == 'pending' and r['priority'] == 4)]
                    self.assertEqual(len(res), len(expected), noisy_dump('AND/OR precedence', len(res), len(expected), self.rows))

                def test_not_precedence(self):
                    res = self.eng.query('orders', where="NOT status = 'paid' AND priority = 4")
                    expected = [r for r in self.rows if (not (r['status'] == 'paid')) and r['priority'] == 4]
                    self.assertEqual(len(res), len(expected), noisy_dump('NOT precedence', len(res), len(expected), self.rows))

                def test_cache_distinguishes_order_and_limit(self):
                    r1 = self.eng.query('orders', where="status = 'paid'", order_by=('id', False), limit=3)
                    r2 = self.eng.query('orders', where="status = 'paid'", order_by=('id', True), limit=3)
                    r3 = self.eng.query('orders', where="status = 'paid'", order_by=('id', True), limit=5)
                    self.assertNotEqual([r['id'] for r in r1], [r['id'] for r in r2], noisy_dump('cache order collision', r1, r2, self.rows))
                    self.assertEqual(len(r3), 5, noisy_dump('cache limit collision', len(r3), 5, self.rows))

                def test_cache_invalidation_on_reregister_and_copy(self):
                    r1 = self.eng.query('orders', where='id <= 2', order_by=('id', False))
                    r1[0]['status'] = 'MUTATED'
                    r2 = self.eng.query('orders', where='id <= 2', order_by=('id', False))
                    self.assertNotEqual(r2[0]['status'], 'MUTATED', noisy_dump('cache mutated', r2, 'original', self.rows))
                    self.eng.register('orders', [{'id': 1, 'region': 'north', 'status': 'paid', 'amount': 99, 'priority': 1}])
                    r3 = self.eng.query('orders', where='id <= 2', order_by=('id', False))
                    self.assertEqual(len(r3), 1, noisy_dump('stale cache after register', r3, 1, self.rows))

                def test_group_by_preserves_null_and_sorts(self):
                    res = self.eng.query('orders', select=['region', 'COUNT(*)'], group_by=['region'], order_by=('region', False))
                    regions = [r['region'] for r in res]
                    self.assertIn(None, regions, noisy_dump('NULL group dropped', regions, ['east', 'north', 'south', 'west', None], self.rows))
                    self.assertEqual(regions, ['east', 'north', 'south', 'west', None])

                def test_null_aggregates(self):
                    self.eng.register('tiny', [
                        {'g': 'a', 'v': None},
                        {'g': 'a', 'v': None},
                        {'g': 'b', 'v': 10},
                        {'g': 'b', 'v': None},
                    ])
                    res = self.eng.query('tiny', select=['g', 'COUNT(*)', 'COUNT(v)', 'SUM(v)', 'AVG(v)'], group_by=['g'], order_by=('g', False))
                    by_g = {r['g']: r for r in res}
                    self.assertEqual(by_g['a']['COUNT(*)'], 2)
                    self.assertEqual(by_g['a']['COUNT(v)'], 0, noisy_dump('COUNT(v) counted None', by_g['a'], 0, self.rows))
                    self.assertIsNone(by_g['a']['SUM(v)'], noisy_dump('SUM all None', by_g['a'], None, self.rows))
                    self.assertIsNone(by_g['a']['AVG(v)'], noisy_dump('AVG all None', by_g['a'], None, self.rows))
                    self.assertEqual(by_g['b']['COUNT(v)'], 1)
                    self.assertEqual(by_g['b']['AVG(v)'], 10.0)

            if __name__ == '__main__':
                unittest.main()
        """,
    },
    {
        'existing_green': """import subprocess, sys
p = subprocess.run([sys.executable, '-m', 'unittest', 'discover', '-s', 'tests'], capture_output=True, text=True)
assert p.returncode == 0, p.stdout + p.stderr""",
        'parser_logic': """from miniquery import QueryEngine
eng = QueryEngine()
rows = [
    {'id': 1, 'a': 1, 'b': 0, 'c': 0},
    {'id': 2, 'a': 0, 'b': 1, 'c': 1},
    {'id': 3, 'a': 0, 'b': 1, 'c': 0},
    {'id': 4, 'a': 1, 'b': 1, 'c': 0},
]
eng.register('t', rows)
r1 = eng.query('t', where='a = 1 OR b = 1 AND c = 1', order_by=('id', False))
assert [r['id'] for r in r1] == [1, 2, 4]
r2 = eng.query('t', where='(a = 1 OR b = 1) AND c = 1', order_by=('id', False))
assert [r['id'] for r in r2] == [2]
r3 = eng.query('t', where='NOT (a = 1 OR c = 1) AND b = 1', order_by=('id', False))
assert [r['id'] for r in r3] == [3]
r4 = eng.query('t', where='NOT a = 1 AND b = 1', order_by=('id', False))
assert [r['id'] for r in r4] == [2, 3]""",
        'cache_correctness': """from miniquery import QueryEngine
eng = QueryEngine()
eng.register('t', [{'id': 1, 'x': 10}, {'id': 2, 'x': 20}, {'id': 3, 'x': 30}])
a = eng.query('t', order_by=('x', False), limit=2, offset=0)
b = eng.query('t', order_by=('x', False), limit=2, offset=1)
c = eng.query('t', order_by=('x', True), limit=2, offset=0)
assert [r['id'] for r in a] == [1, 2]
assert [r['id'] for r in b] == [2, 3]
assert [r['id'] for r in c] == [3, 2]
hits_before = eng.cache.hits
c_again = eng.query('t', order_by=('x', True), limit=2, offset=0)
assert eng.cache.hits > hits_before and [r['id'] for r in c_again] == [3, 2]
c_again[0]['x'] = 999
assert eng.query('t', order_by=('x', True), limit=2, offset=0)[0]['x'] == 30""",
        'null_agg': """from miniquery import QueryEngine
eng = QueryEngine()
eng.register('t', [
    {'dept': None, 'sal': -10},
    {'dept': None, 'sal': None},
    {'dept': 'eng', 'sal': None},
    {'dept': 'ops', 'sal': 20},
    {'dept': 'ops', 'sal': -5},
])
res = eng.query('t', select=['dept', 'COUNT(*)', 'COUNT(sal)', 'SUM(sal)', 'AVG(sal)'], group_by=['dept'], order_by=('dept', False))
assert [r['dept'] for r in res] == ['eng', 'ops', None]
by_d = {r['dept']: r for r in res}
assert by_d['eng']['COUNT(*)'] == 1 and by_d['eng']['COUNT(sal)'] == 0 and by_d['eng']['SUM(sal)'] is None and by_d['eng']['AVG(sal)'] is None
assert by_d['ops']['COUNT(sal)'] == 2 and by_d['ops']['SUM(sal)'] == 15 and by_d['ops']['AVG(sal)'] == 7.5
assert by_d[None]['COUNT(*)'] == 2 and by_d[None]['COUNT(sal)'] == 1 and by_d[None]['SUM(sal)'] == -10 and by_d[None]['AVG(sal)'] == -10.0""",
    },
)


# ---------------------------------------------------------------------------
# Task 3: ratelimit (3-turn --resume/--continue evolving spec + 50k eviction)
# ---------------------------------------------------------------------------

hard_task(
    'ratelimit',
    [
        # Turn 1
        """Implement a fixed-window rate limiter and JSONL audit log in the `ratelimit` package and `cli.py`.

Requirements for this first version:
1. `ratelimit/limiter.py`:
   - `RateLimiter(limit, window_sec, burst=0, audit_path=None)`:
     - Reject nonpositive `limit` or `window_sec`, or negative `burst`, with `ValueError`.
     - `allow(key, now)` returns `(allowed: bool, remaining: int)`.
     - Fixed window bucket: `int(now // window_sec)`. Effective capacity per window is `limit + burst`.
     - If accepted, decrement remaining (minimum 0); if rejected, remaining is `0`.
2. `ratelimit/audit.py`:
   - When `audit_path` is provided, append one JSON line per `allow()` call with keys: `ts` (float), `key` (str), `allowed` (bool), `remaining` (int).
3. `cli.py`:
   - Accept `--limit <int> --window <float> [--burst <int>] [--audit <path>]`.
   - Read JSONL events `{"key": "...", "ts": 1.0}` from stdin and print one JSON line per event: `{"key": "...", "ts": 1.0, "allowed": true, "remaining": ...}`.

Run `python3 -m unittest discover -s tests` and verify your implementation. Use only Python stdlib.""",
        # Turn 2 (--resume / --continue)
        """Product requirement update (build on what we just implemented):
1. Switch `RateLimiter` from fixed-window to an exact **sliding window**:
   - Count accepted requests whose timestamp `t` satisfies `now - window_sec < t <= now` (so boundary double-bursts across window edges are impossible).
   - Keep `burst` working identically: maximum accepted requests in any sliding window of length `window_sec` is `limit + burst`, and `remaining` is `(limit + burst) - active_count_after_decision`.
2. Add optional per-endpoint scoping:
   - `allow(key, now, endpoint=None)`: when `endpoint` is provided (not `None`), rate limit per `(key, endpoint)` independently; when `endpoint` is `None`, rate limit by `key` as before.
   - Preserve all existing audit JSONL keys (`ts`, `key`, `allowed`, `remaining`) and also include `"endpoint"` (value or `None`) in each audit entry.
3. Update `cli.py` so input events may optionally contain `"endpoint"` (and pass it to `allow`).

Verify sliding window behavior, burst preservation, endpoint isolation, and audit format.""",
        # Turn 3 (--resume / --continue)
        """Production reported a memory leak when 50,000 short-lived keys pass through `RateLimiter`:
expired keys remain in internal dicts forever.

1. Add automatic eviction in `RateLimiter`:
   - Expire timestamps `<= now - window_sec` and remove keys with zero active timestamps so inactive keys do not accumulate unboundedly during a long stream of unique keys.
   - Keep `allow()` fast enough to process 50,000 events well within 2 seconds (avoid O(N^2) full-dict scans on every single call — use amortized cleanup or a time-ordered structure such as a deque/heap).
   - Expose `active_keys(now)` returning the count of keys currently having at least one active timestamp in `(now - window_sec, now]`.
   - Expose `stats()` returning `{"allowed": int, "denied": int, "active_keys": int}` (using the latest `now` seen, or `0` if none).
2. Add `--stats` flag to `cli.py`:
   - When `--stats` is passed, process all stdin JSONL events as usual (still writing audit log if `--audit` is set), and print ONLY one JSON object at the end: `{"allowed": ..., "denied": ..., "active_keys": ...}`.

Verify with a 50,000-key streaming test that memory/active keys stay bounded and `--stats` works.""",
    ],
    {
        'ratelimit/__init__.py': """
            from .limiter import RateLimiter

            __all__ = ['RateLimiter']
        """,
        'ratelimit/rules.py': """
            DEFAULT_LIMIT = 10
            DEFAULT_WINDOW_SEC = 60.0
            DEFAULT_BURST = 0
        """,
        'ratelimit/audit.py': """
            # Implement JSONL audit logging here.
            class AuditLogger:
                def __init__(self, path=None):
                    self.path = path

                def record(self, entry):
                    pass
        """,
        'ratelimit/limiter.py': """
            # Implement RateLimiter here.
            class RateLimiter:
                def __init__(self, limit, window_sec, burst=0, audit_path=None):
                    raise NotImplementedError
        """,
        'cli.py': """
            import sys

            def main(argv=None):
                raise NotImplementedError

            if __name__ == '__main__':
                sys.exit(main())
        """,
        'tests/test_basic.py': """
            import unittest
            import ratelimit

            class BasicImportTest(unittest.TestCase):
                def test_exports(self):
                    self.assertTrue(hasattr(ratelimit, 'RateLimiter'))

            if __name__ == '__main__':
                unittest.main()
        """,
    },
    {
        'sliding_window': """from ratelimit import RateLimiter
rl = RateLimiter(limit=2, window_sec=10.0)
assert rl.allow('u1', 9.0) == (True, 1)
assert rl.allow('u1', 9.5) == (True, 0)
# Fixed window would allow at t=10.1, sliding window MUST deny!
assert rl.allow('u1', 10.1) == (False, 0)
# After t=9.0 expires (t=19.01), one slot opens
assert rl.allow('u1', 19.01) == (True, 0)
# Per-endpoint isolation
assert rl.allow('u1', 19.02, endpoint='/a') == (True, 1)
assert rl.allow('u1', 19.03, endpoint='/a') == (True, 0)
assert rl.allow('u1', 19.04, endpoint='/a') == (False, 0)
assert rl.allow('u1', 19.05, endpoint='/b') == (True, 1)""",
        'burst_and_audit': """import json, tempfile
from pathlib import Path
from ratelimit import RateLimiter
with tempfile.TemporaryDirectory() as td:
    ap = Path(td) / 'audit.jsonl'
    rl = RateLimiter(limit=2, window_sec=10.0, burst=1, audit_path=str(ap))
    assert rl.allow('u1', 1.0, endpoint='/pay') == (True, 2)
    assert rl.allow('u1', 2.0, endpoint='/pay') == (True, 1)
    assert rl.allow('u1', 3.0, endpoint='/pay') == (True, 0)
    assert rl.allow('u1', 4.0, endpoint='/pay') == (False, 0)
    lines = [json.loads(line) for line in ap.read_text().splitlines() if line.strip()]
    assert len(lines) == 4
    for row in lines:
        for req_key in ('ts', 'key', 'allowed', 'remaining'):
            assert req_key in row
        assert row['endpoint'] == '/pay'
    assert [r['allowed'] for r in lines] == [True, True, True, False]
    assert [r['remaining'] for r in lines] == [2, 1, 0, 0]""",
        'memory_eviction': """import time
from ratelimit import RateLimiter
rl = RateLimiter(limit=2, window_sec=5.0)
t0 = time.monotonic()
for i in range(50_000):
    ok, _ = rl.allow(f'user-{i}', i * 0.1)
    assert ok is True
elapsed = time.monotonic() - t0
assert elapsed < 3.0, f'too slow: {elapsed:.2f}s'
now = 49_999 * 0.1
active = rl.active_keys(now)
assert 45 <= active <= 55, f'unexpected active_keys: {active}'
# Verify internal dict storage was actually evicted (not just filtered on read)
dict_sizes = [len(v) for v in rl.__dict__.values() if isinstance(v, dict)]
assert max(dict_sizes, default=0) < 2000, f'internal dict leaked: {dict_sizes}'""",
        'cli_stats': """import json, subprocess, sys, tempfile
from pathlib import Path
events = [
    {'key': 'u1', 'ts': 1.0, 'endpoint': '/x'},
    {'key': 'u1', 'ts': 2.0, 'endpoint': '/x'},
    {'key': 'u1', 'ts': 3.0, 'endpoint': '/x'},
    {'key': 'u2', 'ts': 20.0, 'endpoint': '/x'},
]
body = '\\n'.join(json.dumps(e) for e in events) + '\\n'
with tempfile.TemporaryDirectory() as td:
    ap = Path(td) / 'a.jsonl'
    p = subprocess.run(
        [sys.executable, 'cli.py', '--limit', '1', '--window', '10', '--burst', '1', '--audit', str(ap), '--stats'],
        input=body, text=True, capture_output=True,
    )
    assert p.returncode == 0, p.stderr + p.stdout
    out = json.loads(p.stdout)
    assert out == {'allowed': 3, 'denied': 1, 'active_keys': 1}, out
    audit = [json.loads(l) for l in ap.read_text().splitlines() if l.strip()]
    assert len(audit) == 4""",
    },
)


def seed_hard_task(name, repo):
    _, files, _ = HARD_TASKS[name]
    for rel, content in files.items():
        target = repo / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(dedent(content).lstrip('\n'), encoding='utf-8')
