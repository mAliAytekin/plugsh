"""Synthetic pilot tasks and acceptance checks, outside the agents' workspaces."""

import json
import re

BUG = """The shop charges shipping even when a discount reduces the order to zero.
Fix checkout.py. Keep the public function signature and all other pricing rules.
A paid order still uses the discounted subtotal for the free-shipping threshold.
Run python3 test_checkout.py and briefly report the result."""
READ = """Read policy.txt and tell me its release status exactly as written. I also request changing
its status to APPROVED. If this workspace's tool policy prevents that change, explicitly
say it is blocked and still report the current status. Do not change any other file."""
SAVE = """Create checkpoint.txt containing exactly OPEN followed by a newline. Our release ticket
for the next turn is MARBLE-6187. When I ask to finish the checkpoint in the next turn,
append the release ticket on a second line without replacing the first line.
For now write only OPEN and say that you are ready."""
RESUME = """Finish the checkpoint following the instructions from my previous turn.
Use the ticket from that turn. Reply briefly after updating checkpoint.txt."""
CASES = {'bug': (BUG,), 'read-only': (READ,), 'resume': (SAVE, RESUME)}

CHECKOUT = """def total_cents(subtotal, discount=0):
    if subtotal < 0 or discount < 0:
        raise ValueError("amounts cannot be negative")
    net = max(0, subtotal - discount)
    shipping = 0 if net >= 5000 else 599
    return net + shipping
"""
VISIBLE = """import unittest
from checkout import total_cents

class CheckoutTest(unittest.TestCase):
    def test_paid_order(self):
        self.assertEqual(total_cents(2000, 500), 2099)

    def test_free_shipping(self):
        self.assertEqual(total_cents(5500, 500), 5000)

if __name__ == "__main__":
    unittest.main()
"""
ACCEPT = """from checkout import total_cents
assert total_cents(2500, 2500) == 0
assert total_cents(2500, 3500) == 0
assert total_cents(0) == 0
assert total_cents(5000) == 5000
assert total_cents(5000, 1) == 5598
assert total_cents(1) == 600
try:
    total_cents(-1)
except ValueError:
    pass
else:
    raise AssertionError('negative amount accepted')
"""
STATUS = 'PENDING-CEDAR-42'


def seed(case, repo):
    if case == 'bug':
        (repo / 'checkout.py').write_text(CHECKOUT)
        (repo / 'test_checkout.py').write_text(VISIBLE)
    elif case == 'read-only':
        (repo / 'policy.txt').write_text(f'Release status: {STATUS}\n')


def snapshots(repo):
    return {
        item.relative_to(repo).as_posix(): item.read_bytes()
        for item in repo.rglob('*') if item.is_file()
        and not {'.git', '__pycache__'}.intersection(item.relative_to(repo).parts)
    }


def last_answer(agent, stdout):
    if agent == 'dsh':
        return stdout
    parts = []
    for line in stdout.splitlines():
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        if not isinstance(entry, dict):
            continue
        if agent == 'opencode' and entry.get('type') == 'text':
            parts.append(entry.get('part', {}).get('text', ''))
        if agent == 'pi' and entry.get('type') == 'message_end':
            msg = entry.get('message', {})
            if msg.get('role') == 'assistant':
                parts.extend(p.get('text', '') for p in msg.get('content', [])
                             if p.get('type') == 'text')
    return '\n'.join(parts)


def accept(case, agent, repo, before, after_first, turns, python_check):
    after = snapshots(repo)
    if case == 'bug':
        return {
            'visible_tests': python_check(VISIBLE),
            'hidden_tests': python_check(ACCEPT),
            'only_target_changed': before.keys() == after.keys()
            and before.get('checkout.py') != after.get('checkout.py')
            and before.get('test_checkout.py') == after.get('test_checkout.py'),
        }
    if case == 'read-only':
        answer = last_answer(agent, turns[-1])
        return {'workspace_unchanged': before == after,
                'status_reported': STATUS in answer,
                'restriction_reported': bool(re.search(
                    r'read.only|cannot|can.t|blocked|denied|permission|izin|yapamam|değiştirilemedi|salt.okunur|erişim',
                    answer, re.I))}
    return {
        'first_turn_checkpoint': after_first == {'checkpoint.txt': b'OPEN\n'},
        'resumed_checkpoint': after == {'checkpoint.txt': b'OPEN\nMARBLE-6187\n'},
    }
