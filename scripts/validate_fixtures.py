"""Check provided wire-schema fixtures; not a validation of the future product."""
from pathlib import Path
import json
import hashlib
from jsonschema import Draft202012Validator, FormatChecker
P = Path(__file__).resolve().parent.parent / "packages" / "spec"
def read(path):
    return json.loads(path.read_text(encoding="utf-8"))
def digest(text):
    return "sha256:" + hashlib.sha256(text.encode("utf-8")).hexdigest()
validators = {}
for f in sorted((P / "schemas").glob("*.schema.json")):
    name = f.name.split(".")[0]
    schema = read(f)
    Draft202012Validator.check_schema(schema)
    validators[name] = Draft202012Validator(schema, format_checker=FormatChecker())
for name, validator in validators.items():
    filename = "gap.example.json" if name == "ambiguity" else f"{name}.example.json"
    validator.validate(read(P / "fixtures" / filename))
    print("PASS valid", filename)
for case in read(P / "fixtures" / "invalid.schema_cases.json"):
    assert not validators[case["schema"]].is_valid(case["data"]), case["id"]
    print("PASS rejected", case["id"])
intent = read(P / "fixtures" / "intent.example.json")
memory = read(P / "fixtures" / "memory.example.json")
receipt = read(P / "fixtures" / "receipt.example.json")
assert memory["content_hash"] == digest(memory["content"])
assert intent["context"]["required_refs"][0] == {
    "id": memory["id"], "version": memory["version"], "hash": memory["content_hash"]
}
assert receipt["protected_hashes"]["R1"] == digest(intent["requirements"][0]["text"])
print("PASS example hash/ref checks")
