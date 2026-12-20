"""Validate actual engine outputs with an independent Draft 2020-12 validator."""
from pathlib import Path
import hashlib
import json
import subprocess
from jsonschema import Draft202012Validator, FormatChecker

ROOT = Path(__file__).resolve().parent.parent

def read(name):
    return json.loads((ROOT / 'packages' / 'spec' / 'schemas' / (name + '.schema.json')).read_text(encoding='utf-8'))

validators = {name: Draft202012Validator(read(name), format_checker=FormatChecker()) for name in ('intent', 'receipt')}
process = subprocess.run(['node', 'scripts/generated-contract-cases.mjs'], cwd=ROOT, check=True, capture_output=True, text=True)
cases = json.loads(process.stdout)
for case in cases:
    for name, field in (('intent', 'contract'), ('receipt', 'receipt')):
        validators[name].validate(case[field])
    contract = case['contract']
    receipt = case['receipt']
    for requirement in contract['requirements']:
        if requirement['protected']:
            expected = 'sha256:' + hashlib.sha256(requirement['text'].encode('utf-8')).hexdigest()
            assert receipt['protected_hashes'][requirement['id']] == expected
    assert receipt['status'] == ('compiled' if contract['state'] == 'confirmed' else 'incomplete')
    if receipt['status'] == 'incomplete':
        assert case['prompt'].startswith('# INCOMPLETE DRAFT')
    print('PASS generated', case['name'], 'intent + receipt + protected hashes')
print('PASS', len(cases), 'generated cases independently validated; no provider calls or outcome verification')
