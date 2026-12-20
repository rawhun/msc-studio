"""Deterministic AARE decision-policy microbenchmark; synthetic, no model calls."""
from fractions import Fraction as F
from itertools import product
from pathlib import Path
import csv
import json

OUT = Path(__file__).resolve().parent
P = [F(55,100), F(65,100), F(80,100), F(90,100), F(95,100)]
LOSS = [F(1), F(5), F(20)]
COST = [F(1,10), F(1,2), F(1), F(2)]

def decide(p, loss, cost, policy):
    if policy == 'always_ask': return True
    if policy == 'never_ask': return False
    if policy == 'confidence_0.8': return p < F(4,5)
    if policy == 'aare': return (1-p)*loss > cost
    if policy == 'aare_p_minus_0.10':
        return (1-max(F(1,2), p-F(1,10)))*loss > cost
    if policy == 'aare_p_plus_0.10':
        return (1-min(F(1), p+F(1,10)))*loss > cost
    raise ValueError(policy)

def gate(authorized, hard_conflict, evidence_missing, budget_available):
    if not authorized: return 'blocked_permission'
    if hard_conflict or evidence_missing:
        return 'clarify' if budget_available else 'blocked_unresolved'
    return 'eligible'

def main():
    policies = ['always_ask','never_ask','confidence_0.8','aare',
                'aare_p_minus_0.10','aare_p_plus_0.10']
    rows = []
    for i, (p, loss, cost) in enumerate(product(P, LOSS, COST), 1):
        for policy in policies:
            ask = decide(p, loss, cost, policy)
            err = F(0) if ask else 1-p
            total = cost if ask else err*loss
            optimum = min(cost, (1-p)*loss)
            rows.append(dict(case=i, policy=policy, p=p, loss=loss,
                             ask_cost=cost, ask=int(ask),
                             expected_error=err, expected_cost=total,
                             regret=total-optimum))
    assert len(rows) == 60*len(policies)
    summary = {}
    for policy in policies:
        rs = [r for r in rows if r['policy']==policy]
        summary[policy] = {
            'questions': sum(r['ask'] for r in rs),
            'mean_error': float(sum(r['expected_error'] for r in rs)/len(rs)),
            'mean_cost': float(sum(r['expected_cost'] for r in rs)/len(rs)),
            'mean_regret': float(sum(r['regret'] for r in rs)/len(rs)),
        }
    assert summary['aare']['mean_regret'] == 0
    assert all(r['regret'] >= 0 for r in rows)
    gates = []
    expected_states = ['blocked_permission']*8 + [
        'eligible','eligible','blocked_unresolved','clarify',
        'blocked_unresolved','clarify','blocked_unresolved','clarify']
    for (a, c, e, b), expected in zip(product([False, True], repeat=4), expected_states):
        result = gate(a, c, e, b)
        assert result == expected
        gates.append(dict(authorized=int(a), conflict=int(c),
                          missing_evidence=int(e), budget=int(b),
                          result=result, expected=expected))
    assert all(g['result'] != 'eligible' for g in gates
               if not g['authorized'] or g['conflict'] or g['missing_evidence'])
    with (OUT/'policy_cases.csv').open('w', newline='') as f:
        writer = csv.DictWriter(f,fieldnames=rows[0].keys())
        writer.writeheader(); writer.writerows(rows)
    with (OUT/'gate_cases.csv').open('w', newline='') as f:
        writer = csv.DictWriter(f,fieldnames=gates[0].keys())
        writer.writeheader(); writer.writerows(gates)
    (OUT/'summary.json').write_text(json.dumps({'scenarios':60, 'gate_cases':len(gates),
                                               'policies':summary},indent=2)+'\n')
    print((OUT/'summary.json').read_text())

if __name__ == '__main__':
    main()
