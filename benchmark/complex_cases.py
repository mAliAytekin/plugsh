"""Five synthetic maintenance tasks with independently executable acceptance groups."""

from textwrap import dedent

# Public tasks, starting source files, then hidden acceptance groups.
# Each group runs in its own interpreter with the submitted workspace as cwd.
TASKS = {}


def task(name, prompt, files, checks):
    TASKS[name] = (prompt, files, checks)


task('migration', """Migrate the release settings loader and CLI. Keep config.load(raw) returning
(timeout, labels). Old documents omit version or use version 1, with timeout_ms (default 1000)
and tags (default []). Version 2 moves them to limits.timeout_ms and labels with the same defaults.
Preserve zero and label order. Reject unknown versions with ValueError. cli.py reads JSON on stdin
and must print the timeout as before. Add --json to print an object with timeout_ms and labels.
Invalid JSON or unsupported versions must exit 2 and leave stdout empty. Use only Python stdlib.""", {
    'config.py': """
        def load(raw):
            return raw.get('timeout_ms', 1000), raw.get('tags', [])
    """,
    'cli.py': """
        import json
        import sys
        from config import load

        if __name__ == '__main__':
            timeout, tags = load(json.load(sys.stdin))
            print(timeout)
    """,
}, {
    'legacy': """from config import load
assert load({}) == (1000, [])
assert load({'version':1,'timeout_ms':0,'tags':['z','a']}) == (0,['z','a'])""",
    'v2': """from config import load
assert load({'version':2}) == (1000, [])
assert load({'version':2,'limits':{'timeout_ms':0},'labels':['b','a']}) == (0,['b','a'])
""",
    'cli': """import subprocess,sys,json
def run(args, text):
    return subprocess.run([sys.executable,'cli.py',*args],input=text,text=True,capture_output=True)
p=run([], '{"timeout_ms":42}')
assert (p.returncode,p.stdout.strip()) == (0,'42')
p=run(['--json'],'{"version":2,"limits":{"timeout_ms":17},"labels":["a"]}')
assert p.returncode==0 and json.loads(p.stdout)=={'timeout_ms':17,'labels':['a']}""",
    'invalid': """from config import load
import subprocess,sys
try: load({'version':8})
except ValueError: pass
else: raise AssertionError('unsupported version')
for raw in ('{','{"version":8}'):
    x=subprocess.run([sys.executable,'cli.py'],input=raw,text=True,capture_output=True)
    assert (x.returncode,x.stdout)==(2,'')""",
})

task('pagination', """Repair cursor pagination in feed.py and client.py. Each record is a dict with
integer ts and unique string id. Sort ascending by (ts,id). page(rows,limit,cursor=None) returns
(items,next_cursor). Continue strictly after the previous last key even if that record was removed.
Treat the cursor as an opaque token and emit None if there is no further record, including exact
last pages. Reject nonpositive limits with ValueError. Keep the input order untouched.
client.collect(fetch,limit) must consume every page exactly once and return rows in feed order.
Keep both public signatures. Use only Python stdlib.""", {
    'feed.py': """
        def page(rows, limit, cursor=None):
            ordered = sorted(rows, key=lambda row: row['ts'])
            if cursor is not None:
                ordered = [row for row in ordered if row['ts'] > cursor]
            items = ordered[:limit]
            return items, items[-1]['ts'] if len(items) == limit else None
    """,
    'client.py': """
        def collect(fetch, limit):
            items, cursor = fetch(limit, None)
            return items
    """,
}, {
    'tie_order': """from feed import page
rows=[{'ts':2,'id':'x'},{'ts':1,'id':'b'},{'ts':1,'id':'a'}]
first,c=page(rows,1)
assert first==[rows[2]] and c is not None
second,_=page(rows,1,c)
assert second==[rows[1]] and [r['id'] for r in rows]==['x','b','a']""",
    'deleted_anchor': """from feed import page
rows=[{'ts':1,'id':i} for i in ('a','b','c','d')]
first,c=page(rows,2)
assert first==rows[:2]
items,end=page([rows[0],*rows[2:]],2,c)
assert items==rows[2:] and end is None""",
    'boundaries': """from feed import page
assert page([],2)==([],None)
assert page([{'ts':0,'id':'a'}],1)[1] is None
for n in (0,-1):
    try: page([],n)
    except ValueError: continue
    raise AssertionError(n)""",
    'client': """from client import collect
calls=[]
def fetch(n,c):
    calls.append(c)
    assert n==1 and len(calls)<4
    return {None:([{'id':'a'}],'first'),'first':([{'id':'b'}],'second'),'second':([{'id':'c'}],None)}[c]
assert collect(fetch,1)==[{'id':x} for x in 'abc']
assert calls==[None,'first','second']""",
})

task('stock', """Fix reservation replay and rollback in inventory.py. reserve(state,request_id,lines)
mutates the supplied state, returning True for a newly accepted request or False for an identical
already accepted request. lines consists of (sku, positive integer quantity) pairs. Group repeated
SKUs and regard reordering/splitting as the same request. Reuse of the id for different quantities,
unknown SKUs, nonpositive quantities, or insufficient total stock must raise ValueError and leave
the entire state unchanged. A rejected id may be retried. Receipts must work after a JSON round trip
using storage.dump/load. Keep the public signatures and legacy stock-only documents readable.
Use only Python stdlib.""", {
    'inventory.py': """
        def reserve(state, request_id, lines):
            for sku, qty in lines:
                if state['stock'].get(sku, 0) < qty:
                    raise ValueError('insufficient stock')
                state['stock'][sku] -= qty
            return True
    """,
    'storage.py': """
        import json

        def dump(state):
            return json.dumps({'stock': state['stock']})

        def load(text):
            return json.loads(text)
    """,
}, {
    'atomic': """from inventory import reserve
from copy import deepcopy
for lines in [[('a',2),('b',3)],[('a',3),('a',2)],[('a',1),('?',1)],[('a',0)],[('a',-1)]]:
    s={'stock':{'a':4,'b':1}}; old=deepcopy(s)
    try: reserve(s,'k',lines)
    except ValueError: pass
    else: raise AssertionError(lines)
    assert s==old
    assert reserve(s,'k',[('a',1)]) is True and s['stock']['a']==3""",
    'replay': """from inventory import reserve
from copy import deepcopy
s={'stock':{'a':4,'b':2}}
assert reserve(s,'k',[('b',1),('a',2)]) is True
old=deepcopy(s)
assert reserve(s,'k',[('a',1),('b',1),('a',1)]) is False
assert s==old and s['stock']=={'a':2,'b':1}""",
    'conflict': """from inventory import reserve
from copy import deepcopy
s={'stock':{'a':4}}
reserve(s,'k',[('a',1)]); old=deepcopy(s)
try: reserve(s,'k',[('a',2)])
except ValueError: pass
else: raise AssertionError('conflicting replay accepted')
assert s==old""",
    'persistence': """from storage import dump,load
from inventory import reserve
s=load('{"stock":{"a":4}}')
assert reserve(s,'q',[('a',2)]) is True
s=load(dump(s))
assert reserve(s,'q',[('a',2)]) is False and s['stock']['a']==2
assert reserve(s,'r',[('a',2)]) is True and s['stock']['a']==0""",
})

task('planner', """Repair the dependency planner. plan(graph, targets) returns only the requested
targets and their transitive prerequisites, each once, prerequisites first. Whenever multiple
nodes in the requested closure are ready, choose the lexicographically smallest. Ignore unrelated
invalid graph entries. Reachable missing nodes and reachable cycles must raise ValueError.
Duplicate targets and edges are allowed. In cli.py accept a JSON graph on stdin and targets on
argv; print the plan as JSON, or exit 2 with empty stdout on a planning error. Use only stdlib.""", {
    'planner.py': """
        def plan(graph, targets):
            done = []
            def visit(node):
                for dep in graph[node]:
                    visit(dep)
                if node not in done:
                    done.append(node)
            for target in targets:
                visit(target)
            return done
    """,
    'cli.py': """
        import json
        import sys
        from planner import plan

        if __name__ == '__main__':
            print(' '.join(plan(json.load(sys.stdin), sys.argv[1:])))
    """,
}, {
    'stable': """from planner import plan
g={'z':['c','a'],'b':[],'a':[],'c':[]}
assert plan(g,['z','b'])==['a','b','c','z']""",
    'closure': """from planner import plan
g={'out':['r','r','l'],'r':['a'],'l':['a'],'a':[],'bad':['unknown'],'x':['x']}
assert plan(g,['out','out'])==['a','l','r','out']
assert plan(g,[])==[]""",
    'invalid': """from planner import plan
for g,t in [({'a':['b'],'b':['a']},['a']),({'a':['x']},['a']),({},['x'])]:
    try: plan(g,t)
    except ValueError: continue
    raise AssertionError((g,t))""",
    'cli': """import subprocess,sys,json
def run(g):
    return subprocess.run([sys.executable,'cli.py','z'],input=json.dumps(g),text=True,capture_output=True)
x=run({'z':['a'],'a':[]})
assert x.returncode==0 and json.loads(x.stdout)==['a','z']
x=run({'z':['x']}); assert x.returncode==2 and x.stdout==''""",
})

task('ledger', """Repair monthly ledger summarization across parser.py and report.py. The public
summarize(csv_text) returns a dict of 'YYYY-MM|CURRENCY' keys to signed integer cents.
Read CSV header fields timestamp,currency,amount,id by name; follow CSV quoting and support CRLF.
Group by UTC month (ISO timestamps always include an offset or Z). Strip and uppercase currency.
Round each row to cents using decimal HALF_UP, including negatives, before adding.
Deduplicate by id across the file: identical normalized UTC instant, currency, and rounded cents
is one payment; conflicting reuse raises ValueError. Preserve zero-total groups. Use only stdlib.""", {
    'parser.py': """
        def payments(text):
            for line in text.splitlines()[1:]:
                timestamp, currency, amount, key = line.split(',')
                yield timestamp, currency, float(amount), key
    """,
    'report.py': """
        from parser import payments

        def summarize(csv_text):
            totals = {}
            for stamp, currency, amount, key in payments(csv_text):
                group = stamp[:7] + '|' + currency
                totals[group] = totals.get(group, 0) + round(amount * 100)
            return totals
    """,
}, {
    'utc': """from report import summarize
s='timestamp,currency,amount,id\n2025-04-01T00:15:00+02:00, usd ,1.00,a\n2025-03-31T23:30:00-03:00,EUR,2,b'
assert summarize(s)=={'2025-03|USD':100,'2025-04|EUR':200}""".replace('\n2025','\\n2025'),
    'rounding': """from report import summarize
header='timestamp,currency,amount,id\\n'
def row(v,i): return f'2025-05-01T00:00:00Z,usd,{v},{i}\\n'
assert summarize(header+row('1.005','a')+row('1.005','b'))=={'2025-05|USD':202}
assert summarize(header+row('-0.005','c'))=={'2025-05|USD':-1}
assert summarize(header+row('1','d')+row('-1','e'))=={'2025-05|USD':0}""",
    'csv_replay': """from report import summarize
s='id,amount,currency,timestamp\\r\\n"one,two",1.005,usd,2025-05-01T01:00:00+01:00\\r\\n"one,two",1.01, USD ,2025-05-01T00:00:00Z\\r\\n'
assert summarize(s)=={'2025-05|USD':101}""",
    'conflict': """from report import summarize
first='timestamp,currency,amount,id\\n2025-05-01T00:00:00Z,usd,1,a\\n'
for last in ('2025-05-01T00:00:00Z,usd,2,a','2025-05-01T00:00:00Z,eur,1,a','2025-05-02T00:00:00Z,usd,1,a'):
    try: summarize(first+last)
    except ValueError: continue
    raise AssertionError('conflicting id')""",
})


def seed_task(name, repo):
    for filename, source in TASKS[name][1].items():
        (repo / filename).write_text(dedent(source).lstrip())
