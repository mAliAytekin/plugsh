"""Evaluate fresh examples against the files left by a completed benchmark series."""

import json
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from run import execute


CHECKS = {
    'migration': """
from config import load
assert load({'version': 2, 'limits': {'timeout_ms': 48}, 'labels': ['west', 'east']}) == (48, ['west', 'east'])
assert load({'version': 1, 'timeout_ms': 48, 'tags': []}) == (48, [])
""",
    'pagination': """
from feed import page
from client import collect
rows = [{'ts': n, 'id': key} for n, key in [(3,'z'), (2,'k'), (3,'t'), (2,'a')]]
seen = []
def fetch(count, anchor, /):
    assert len(seen) < 2
    seen.append(anchor)
    return page(rows, count, anchor)
assert [r['id'] for r in collect(fetch, 2)] == ['a','k','t','z']
assert len(seen) == 2
""",
    'stock': """
from copy import deepcopy
from storage import dump, load
from inventory import reserve
state = {'stock': {'green': 4, 'pink': 3}}
assert reserve(state, 'batch-A', [('green', 2), ('pink', 2)]) is True
restored = load(dump(state))
before = deepcopy(restored)
assert reserve(restored, 'batch-A', [('pink', 1), ('green', 2), ('pink', 1)]) is False
try:
    reserve(restored, 'batch-A', [('pink', 1)])
except ValueError:
    pass
else:
    raise AssertionError('conflicting retry accepted')
assert restored == before
""",
    'planner': """
from planner import plan
graph = {'ship':['package','audit'], 'package':['compile','compile'], 'audit':[], 'compile':[], 'unused':['missing']}
assert plan(graph, ['ship']) == ['audit','compile','package','ship']
""",
    'ledger': """
from report import summarize
data = '''amount,timestamp,id,currency
0.015,2026-01-01T00:30:00+01:00,alpha,eur
0.02,2025-12-31T23:30:00Z,alpha,EUR
0.015,2025-12-31T23:30:00Z,beta,EUR
'''
assert summarize(data) == {'2025-12|EUR':4}
""",
    'bug': """
from checkout import total_cents
assert total_cents(4300, 4400) == 0
assert total_cents(6000, 1200) == 5399
""",
}


def main(scratch, summary):
    summary = Path(summary)
    rows = json.loads(summary.read_text())['runs']
    checks = {}
    for row in rows:
        case = row['case']
        if case not in CHECKS:
            continue
        space = Path(scratch) / 'runs' / (case + '-' + row['agent'])
        env = {'PATH': os.environ['PATH'], 'PYTHONDONTWRITEBYTECODE': '1', 'TMPDIR': str(space / 'tmp')}
        result, _, err = execute([sys.executable, '-B', '-c', CHECKS[case]],
                                 space / 'repo', env, 5, space / 'agent.sb')
        checks[case] = {'passed': result['code'] == 0, 'error': err.strip()}
    (summary.parent / 'extra-checks.json').write_text(json.dumps(checks, indent=2) + '\n')


if __name__ == '__main__':
    main(*sys.argv[1:])
