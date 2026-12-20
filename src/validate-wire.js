import { wireSchemas } from './wire-schemas.js';

// This browser-safe guard supports the vocabulary used by the bundled schemas.
// Tests also validate generated output with Python's independent JSON Schema implementation.
export function validateWire(name, value) {
  const schema = wireSchemas[name];
  if (!schema) throw new Error('Unknown wire schema.');
  const errors = [];
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const object = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
  const isType = (x, type) => type === 'object' ? object(x)
    : type === 'array' ? Array.isArray(x)
      : type === 'null' ? x === null
        : type === 'integer' ? Number.isInteger(x)
          : type === 'number' ? typeof x === 'number' && Number.isFinite(x)
            : typeof x === type;
  function inspect(rule, item, path, target) {
    const fail = (message) => { if (target.length < 32) target.push(path + ': ' + message); };
    if (rule.type && !isType(item, rule.type)) { fail('expected ' + rule.type); return; }
    if ('const' in rule && !equal(item, rule.const)) fail('unexpected constant');
    if (rule.enum && !rule.enum.some((choice) => equal(item, choice))) fail('unsupported value');
    if (rule.anyOf && !rule.anyOf.some((candidate) => { const found = []; inspect(candidate, item, path, found); return found.length === 0; })) fail('no allowed shape matches');
    for (const child of rule.allOf || []) inspect(child, item, path, target);
    if (rule.if) { const found = []; inspect(rule.if, item, path, found); const branch = found.length ? rule.else : rule.then; if (branch) inspect(branch, item, path, target); }
    if (typeof item === 'string') {
      const length = [...item].length;
      if (rule.minLength !== undefined && length < rule.minLength) fail('text is too short');
      if (rule.maxLength !== undefined && length > rule.maxLength) fail('text is too long');
      if (rule.pattern && !new RegExp(rule.pattern, 'u').test(item)) fail('invalid text format');
      if (rule.format === 'date-time' && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(item) || !Number.isFinite(Date.parse(item)))) fail('invalid timestamp');
    }
    if (typeof item === 'number') {
      if (rule.minimum !== undefined && item < rule.minimum) fail('below minimum');
      if (rule.maximum !== undefined && item > rule.maximum) fail('above maximum');
    }
    if (Array.isArray(item)) {
      if (rule.maxItems !== undefined && item.length > rule.maxItems) fail('too many items');
      if (rule.uniqueItems && new Set(item.map((x) => JSON.stringify(x))).size !== item.length) fail('duplicate items');
      if (rule.items) item.forEach((child, index) => inspect(rule.items, child, path + '/' + index, target));
    }
    if (object(item)) {
      const keys = Object.keys(item);
      if (rule.maxProperties !== undefined && keys.length > rule.maxProperties) fail('too many fields');
      for (const key of rule.required || []) if (!Object.hasOwn(item, key)) fail('missing ' + key);
      for (const key of keys) {
        if (rule.propertyNames) inspect(rule.propertyNames, key, path + '/<key>', target);
        if (Object.hasOwn(rule.properties || {}, key)) inspect(rule.properties[key], item[key], path + '/' + key, target);
        else if (rule.additionalProperties === false) fail('unknown field ' + key);
        else if (object(rule.additionalProperties)) inspect(rule.additionalProperties, item[key], path + '/' + key, target);
      }
    }
  }
  inspect(schema, value, name, errors);
  return errors;
}
