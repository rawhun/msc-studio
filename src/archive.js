import { sha256 } from './engine.js';
import { validateWire } from './validate-wire.js';

export const MAX_WORKSPACE_BYTES = 10 * 1024 * 1024;
const MAX_BYTES = MAX_WORKSPACE_BYTES;
const encoder = new TextEncoder();
const ID = /^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/u;
const HASH = /^sha256:[0-9a-f]{64}$/u;
const POLLUTION_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const USE_CASES = ['general', 'vibe_coding', 'building', 'advanced_research', 'data_analytics', 'creative', 'automation', 'custom'];
const LEGACY_PROMPT = 'Legacy snapshot has no prompt digest; review the task and compile again.';
const fail = (message) => { throw new Error('Workspace import: ' + message); };
const limit = (message) => { const error = new Error('Workspace limit: ' + message); error.code = 'E_WORKSPACE_LIMIT'; throw error; };
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function text(value, label, max, blank = true) {
  if (typeof value !== 'string' || (value.length > max && [...value].length > max) || (!blank && !value.trim()) || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) fail(label + ' must be valid text' + (blank ? '' : ' and cannot be blank') + ' (maximum ' + max + ' characters).');
  return value;
}
function id(value, label) {
  if (typeof value !== 'string' || value.length > 160 || !ID.test(value)) fail(label + ' has an invalid ID.');
  return value;
}
function integer(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) fail(label + ' must be a positive whole number.');
  return value;
}
function choice(value, choices, label) {
  if (!choices.includes(value)) fail(label + ' has an unsupported value.');
  return value;
}
function timestamp(value, label) {
  text(value, label, 64, false);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(value) || !Number.isFinite(Date.parse(value))) fail(label + ' must be a valid timestamp.');
  return value;
}
function fields(value, allowed, required, label) {
  if (!object(value)) fail(label + ' must be an object.');
  for (const key of required) if (!Object.hasOwn(value, key)) fail(label + ' is missing ' + key + '.');
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(label + ' contains an unsupported field: ' + key + '.');
}
function list(value, label, max, min = 0) {
  if (!Array.isArray(value) || value.length < min || value.length > max) fail(label + ' must contain ' + min + '–' + max + ' items.');
  return value;
}
function optional(value, key, check) { if (Object.hasOwn(value, key)) check(value[key]); }
function unique(records, label, getId = (record) => record.id) {
  const seen = new Set();
  for (const record of records) { const key = getId(record); if (seen.has(key)) fail(label + ' contains a duplicate ID: ' + key + '.'); seen.add(key); }
  return seen;
}

// Inspect descriptors before copying: an object import must never run accessors,
// accept exotic prototypes, or introduce dangerous keys anywhere in its tree.
function cloneJson(input) {
  const ancestors = new Set();
  let nodes = 0; let stringBytes = 0;
  function clone(value, depth) {
    if (++nodes > 150000 || depth > 48) limit('the file is too complex.');
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'string') {
      stringBytes += encoder.encode(value).byteLength;
      if (stringBytes > MAX_BYTES) limit('the file exceeds the 10 MiB size limit.');
      text(value, 'Text', MAX_BYTES);
      return value;
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) fail('the file contains an invalid number.');
      return value;
    }
    if (!object(value) && !Array.isArray(value)) fail('the file must contain only JSON values.');
    if (ancestors.has(value)) fail('the file contains a circular reference.');
    const array = Array.isArray(value);
    if (!array && ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail('records must be plain objects.');
    if (array && Object.getPrototypeOf(value) !== Array.prototype) fail('lists must be plain arrays.');
    const keys = Reflect.ownKeys(value);
    if (keys.some((key) => typeof key !== 'string')) fail('symbol fields are not supported.');
    if (array && value.length > 10000) limit('a list contains too many items.');
    if (!array && keys.length > 2000) limit('a record contains too many fields.');
    const result = array ? [] : {};
    ancestors.add(value);
    for (const key of keys) {
      if (array && key === 'length') continue;
      if (POLLUTION_KEYS.has(key)) fail('unsafe field name: ' + key + '.');
      if (array && (!/^(0|[1-9]\d*)$/u.test(key) || Number(key) >= value.length)) fail('lists cannot contain extra fields.');
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) fail('accessor and hidden fields are not supported.');
      stringBytes += encoder.encode(key).byteLength;
      result[key] = clone(descriptor.value, depth + 1);
    }
    if (array && result.length !== value.length) fail('lists cannot contain empty slots.');
    if (array) for (let index = 0; index < value.length; index++) if (!Object.hasOwn(result, index)) fail('lists cannot contain empty slots.');
    ancestors.delete(value);
    return result;
  }
  const copy = clone(input, 0);
  if (encoder.encode(JSON.stringify(copy)).byteLength > MAX_BYTES) limit('the file exceeds the 10 MiB size limit.');
  return copy;
}

function validateProject(project) {
  fields(project, ['id', 'name', 'createdAt', 'updatedAt'], ['id', 'name'], 'Project');
  id(project.id, 'Project'); text(project.name, 'Project name', 10000, false);
  for (const key of ['createdAt', 'updatedAt']) optional(project, key, (value) => timestamp(value, 'Project ' + key));
}
function validateTask(task) {
  fields(task, ['id', 'projectId', 'revision', 'state', 'createdAt', 'updatedAt', 'useCase', 'title', 'titleAuto', 'originalInput', 'audience', 'deliverable', 'mode', 'requirements', 'selectedContextIds', 'answeredGaps', 'receiptId', 'contextDraft', 'contextMemoryId', 'contextTitle', 'reviewedProtected'], ['id', 'projectId', 'revision', 'state', 'useCase', 'title', 'originalInput', 'audience', 'deliverable', 'mode', 'requirements', 'selectedContextIds'], 'Task');
  id(task.id, 'Task'); id(task.projectId, 'Task project'); integer(task.revision, 'Task revision');
  choice(task.state, ['draft', 'confirmed', 'archived'], 'Task state'); choice(task.useCase, USE_CASES, 'Task use case'); choice(task.mode, ['AUTO', 'ECO', 'CTX', 'MAX'], 'Task preset');
  text(task.title, 'Task title', 10000); text(task.originalInput, 'Task request', 20000); text(task.audience, 'Task audience', 4000); text(task.deliverable, 'Task deliverable', 10000);
  for (const key of ['createdAt', 'updatedAt']) optional(task, key, (value) => timestamp(value, 'Task ' + key));
  for (const key of ['titleAuto', 'reviewedProtected']) optional(task, key, (value) => { if (typeof value !== 'boolean') fail('Task ' + key + ' must be true or false.'); });
  optional(task, 'contextDraft', (value) => text(value, 'Task context draft', 1000000));
  optional(task, 'contextTitle', (value) => text(value, 'Task context title', 10000));
  for (const key of ['receiptId', 'contextMemoryId']) optional(task, key, (value) => { if (value !== null) id(value, 'Task ' + key); });
  list(task.requirements, 'Task requirements', 499);
  for (const requirement of task.requirements) {
    fields(requirement, ['id', 'kind', 'protected', 'text', 'field'], ['id', 'kind', 'text'], 'Requirement');
    id(requirement.id, 'Requirement'); if (requirement.id === 'R-ORIGINAL') fail('R-ORIGINAL is reserved for the original request.');
    choice(requirement.kind, ['must', 'should', 'must_not'], 'Requirement kind'); text(requirement.text, 'Requirement text', 20000);
    optional(requirement, 'protected', (value) => { if (typeof value !== 'boolean') fail('Requirement protection must be true or false.'); });
    optional(requirement, 'field', (value) => choice(value, ['constraints'], 'Requirement field'));
  }
  unique(task.requirements, 'Task requirements');
  if (task.requirements.filter((requirement) => requirement.field === 'constraints').length > 1) fail('A task can have only one constraints field.');
  list(task.selectedContextIds, 'Selected context', 1000).forEach((value) => id(value, 'Selected context'));
  unique(task.selectedContextIds, 'Selected context', (value) => value);
  if (!Object.hasOwn(task, 'answeredGaps')) task.answeredGaps = {};
  fields(task.answeredGaps, ['audience', 'deliverable'], [], 'Clarification answers');
  for (const value of Object.values(task.answeredGaps)) if (typeof value !== 'boolean') fail('Clarification answers must be true or false.');
  if (!Object.hasOwn(task, 'receiptId')) task.receiptId = null;
  if (!Object.hasOwn(task, 'contextMemoryId')) task.contextMemoryId = null;
  if (!Object.hasOwn(task, 'contextDraft')) task.contextDraft = '';
  if (!Object.hasOwn(task, 'reviewedProtected')) task.reviewedProtected = false;
  if (task.state === 'confirmed' && (!task.originalInput.trim() || !task.deliverable.trim() || task.requirements.some((requirement) => !requirement.text.trim()))) fail('A confirmed task must have a request, deliverable, and nonblank requirements.');
}
async function validateContext(record) {
  fields(record, ['id', 'projectId', 'version', 'title', 'content', 'hash', 'status', 'scope', 'source', 'createdAt', 'updatedAt'], ['id', 'projectId', 'version', 'title', 'content', 'hash', 'status'], 'Context record');
  id(record.id, 'Context'); id(record.projectId, 'Context project'); integer(record.version, 'Context version');
  text(record.title, 'Context title', 10000); text(record.content, 'Context content', 1000000, false);
  choice(record.status, ['candidate', 'confirmed', 'superseded', 'revoked'], 'Context status');
  optional(record, 'scope', (value) => choice(value, ['project'], 'Context scope'));
  optional(record, 'source', (value) => choice(value, ['user'], 'Context source'));
  for (const key of ['createdAt', 'updatedAt']) optional(record, key, (value) => timestamp(value, 'Context ' + key));
  if (!HASH.test(record.hash) || await sha256(record.content) !== record.hash) fail('Context content digest does not match: ' + record.id + '.');
  record.scope = 'project';
}

function validateContractSemantics(contract, task, projectIds) {
  if (!projectIds.has(contract.project_id) || contract.project_id !== task.projectId) fail('A snapshot refers to a different or missing project.');
  if (contract.revision > task.revision) fail('A snapshot revision is newer than its task.');
  if (contract.execution.mode !== 'compile_only') fail('This workspace supports compile-only snapshots.');
  if (contract.context.scopes.length !== 1 || contract.context.scopes[0] !== 'project:' + contract.project_id) fail('A snapshot has an invalid project context scope.');
  const requirementIds = unique(contract.requirements, 'Snapshot requirements');
  const original = contract.requirements.find((requirement) => requirement.id === 'R-ORIGINAL');
  if (!original || original.kind !== 'must' || original.protected !== true || original.text !== contract.task.original_input || original.text !== contract.task.user_need) fail('A snapshot does not preserve its original request.');
  for (const requirement of contract.requirements) if (requirement.supersedes_id !== null && (!requirementIds.has(requirement.supersedes_id) || requirement.supersedes_id === requirement.id)) fail('A snapshot requirement refers to an invalid earlier requirement.');
  unique(contract.acceptance, 'Snapshot acceptance checks');
  for (const check of contract.acceptance) if (check.requirement_refs.some((ref) => !requirementIds.has(ref))) fail('A snapshot acceptance check refers to a missing requirement.');
  const refs = [...contract.context.required_refs, ...contract.context.optional_refs];
  unique(refs, 'Snapshot context');
  return refs;
}
async function validateSnapshot(entry, tasks, memory, projectIds) {
  fields(entry, ['receipt', 'contract', 'prompt', 'promptHash', 'title', 'projectName', 'invalidated'], ['receipt', 'contract', 'prompt', 'title', 'projectName'], 'History snapshot');
  for (const [name, value] of [['intent', entry.contract], ['receipt', entry.receipt]]) {
    const errors = validateWire(name, value);
    if (errors.length) fail('A history ' + name + ' does not match the supported schema: ' + errors[0]);
  }
  text(entry.title, 'Snapshot title', 10000); text(entry.projectName, 'Snapshot project name', 10000);
  optional(entry, 'invalidated', (value) => text(value, 'Snapshot invalidation reason', 5000, false));
  optional(entry, 'promptHash', (value) => { if (typeof value !== 'string' || !HASH.test(value)) fail('A snapshot prompt digest is invalid.'); });
  if (entry.prompt !== null) text(entry.prompt, 'Snapshot prompt', MAX_BYTES, false);
  if (entry.invalidated && entry.prompt !== null) fail('An invalidated snapshot cannot contain an available prompt.');
  if (entry.prompt === null && !entry.invalidated) fail('A snapshot without a prompt must include its invalidation reason.');
  const contract = entry.contract; const receipt = entry.receipt; const task = tasks.get(contract.id);
  if (!task) fail('A history snapshot refers to a missing task.');
  const refs = validateContractSemantics(contract, task, projectIds);
  if (receipt.kind !== 'compile' || receipt.contract_id !== contract.id || receipt.contract_revision !== contract.revision || receipt.target_profile_id !== contract.output.target_profile_id) fail('A history receipt does not match its contract.');
  if (receipt.status === 'compiled' && contract.state !== 'confirmed') fail('A compiled receipt requires a confirmed contract.');
  if (receipt.status === 'incomplete' && contract.state !== 'draft') fail('An incomplete receipt requires a draft contract.');
  if (await sha256(contract) !== receipt.contract_hash) fail('A snapshot contract digest does not match.');
  const protectedRequirements = contract.requirements.filter((requirement) => requirement.protected);
  if (Object.keys(receipt.protected_hashes).length !== protectedRequirements.length) fail('A snapshot has inconsistent protected requirement digests.');
  for (const requirement of protectedRequirements) if (receipt.protected_hashes[requirement.id] !== await sha256(requirement.text)) fail('A protected requirement digest does not match: ' + requirement.id + '.');
  const accounted = [...receipt.included, ...receipt.omitted.map((item) => item.ref)];
  unique(accounted, 'Receipt context'); unique(receipt.checks, 'Receipt checks');
  if (accounted.length !== refs.length) fail('A receipt does not account for its contract context.');
  const contractRefs = new Map(refs.map((ref) => [ref.id, ref]));
  for (const ref of accounted) {
    const expected = contractRefs.get(ref.id);
    if (!expected || expected.version !== ref.version || expected.hash !== ref.hash) fail('A receipt context reference does not match its contract.');
    const record = memory.get(ref.id);
    if (record && record.projectId !== contract.project_id) fail('A snapshot context reference crosses project boundaries.');
    if (!entry.invalidated && (!record || record.version !== ref.version || record.hash !== ref.hash || record.status !== 'confirmed')) fail('An available snapshot refers to unavailable context.');
  }
  if (entry.prompt !== null) {
    if (entry.promptHash) { if (await sha256(entry.prompt) !== entry.promptHash) fail('A snapshot prompt digest does not match.'); }
    else { entry.prompt = null; entry.invalidated = LEGACY_PROMPT; }
  }
}

/** Validate an imported backup or persisted v1 workspace without trusting its objects. */
export async function validateWorkspaceImport(input, { resetReview = true } = {}) {
  if (typeof resetReview !== 'boolean') fail('resetReview must be true or false.');
  let parsed = input;
  if (typeof input === 'string') {
    if (encoder.encode(input).byteLength > MAX_BYTES) limit('the file exceeds the 10 MiB size limit.');
    try { parsed = JSON.parse(input); } catch { fail('the file is not valid JSON.'); }
  }
  const data = cloneJson(parsed);
  if (!object(data)) fail('the file must contain a workspace object.');
  let workspace = data;
  if (Object.hasOwn(data, 'format') || Object.hasOwn(data, 'schemaVersion') || Object.hasOwn(data, 'workspace')) {
    fields(data, ['format', 'schemaVersion', 'exportedAt', 'workspace'], ['format', 'schemaVersion', 'exportedAt', 'workspace'], 'Backup');
    if (data.format !== 'msc-workspace' || data.schemaVersion !== 1) fail('the backup format or schema version is not supported.');
    timestamp(data.exportedAt, 'Backup export time'); workspace = data.workspace;
  }
  fields(workspace, ['version', 'projects', 'intents', 'memory', 'receipts', 'activeProjectId', 'activeIntentId', 'view', 'latestCompilation'], ['version', 'projects', 'intents', 'memory', 'receipts', 'activeProjectId', 'activeIntentId', 'view'], 'Workspace');
  if (workspace.version !== 1) fail('workspace version is not supported.');
  list(workspace.projects, 'Projects', 1000, 1).forEach(validateProject);
  list(workspace.intents, 'Tasks', 5000, 1).forEach(validateTask);
  list(workspace.memory, 'Context records', 5000); list(workspace.receipts, 'History snapshots', 5000);
  const projectIds = unique(workspace.projects, 'Projects'); unique(workspace.intents, 'Tasks');
  for (const record of workspace.memory) await validateContext(record);
  unique(workspace.memory, 'Context records');
  const tasks = new Map(workspace.intents.map((task) => [task.id, task]));
  const memory = new Map(workspace.memory.map((record) => [record.id, record]));
  const entityIds = new Set();
  for (const record of [...workspace.projects, ...workspace.intents, ...workspace.memory]) { if (entityIds.has(record.id)) fail('Workspace entity IDs must be unique: ' + record.id + '.'); entityIds.add(record.id); }
  for (const record of workspace.memory) if (!projectIds.has(record.projectId)) fail('A context record refers to a missing project.');
  for (const task of workspace.intents) {
    if (!projectIds.has(task.projectId)) fail('A task refers to a missing project.');
    for (const ref of task.selectedContextIds) { const record = memory.get(ref); if (!record || record.projectId !== task.projectId || record.status !== 'confirmed') fail('Selected context must be confirmed and belong to its task project.'); }
    if (task.contextMemoryId !== null) { const record = memory.get(task.contextMemoryId); if (!record || record.projectId !== task.projectId) fail('A task context draft refers to a missing or foreign context record.'); }
  }
  for (const projectId of projectIds) if (!workspace.intents.some((task) => task.projectId === projectId)) fail('Every project must contain at least one task.');
  for (const entry of workspace.receipts) await validateSnapshot(entry, tasks, memory, projectIds);
  unique(workspace.receipts, 'History snapshots', (entry) => entry.receipt.id);
  const receipts = new Map(workspace.receipts.map((entry) => [entry.receipt.id, entry]));
  for (const entry of workspace.receipts) { if (entityIds.has(entry.receipt.id)) fail('Workspace entity IDs must be unique: ' + entry.receipt.id + '.'); entityIds.add(entry.receipt.id); }
  for (const task of workspace.intents) if (task.receiptId !== null) { const entry = receipts.get(task.receiptId); if (!entry || entry.contract.id !== task.id || entry.contract.revision !== task.revision) fail('A task receipt pointer refers to a missing or different snapshot.'); }
  id(workspace.activeProjectId, 'Active project'); id(workspace.activeIntentId, 'Active task');
  if (!projectIds.has(workspace.activeProjectId) || tasks.get(workspace.activeIntentId)?.projectId !== workspace.activeProjectId) fail('The active task must belong to the active project.');
  choice(workspace.view, ['projects', 'memory', 'history', 'settings'], 'Workspace view');
  if (resetReview) for (const task of workspace.intents) {
    if (task.reviewedProtected || task.state === 'confirmed') { if (task.revision === Number.MAX_SAFE_INTEGER) fail('A task revision cannot be incremented for review.'); task.revision++; }
    task.reviewedProtected = false; task.state = 'draft'; task.receiptId = null;
  }
  workspace.latestCompilation = null;
  return workspace;
}

/** Create a portable backup without exporting the currently displayed output. */
export function createWorkspaceExport(workspace, now = new Date()) {
  const copy = cloneJson(workspace);
  if (!object(copy) || copy.version !== 1) fail('workspace version is not supported.');
  delete copy.latestCompilation;
  if (now instanceof Date && !Number.isFinite(now.getTime())) fail('Backup export time must be a valid timestamp.');
  const exportedAt = now instanceof Date ? now.toISOString() : now;
  timestamp(exportedAt, 'Backup export time');
  const envelope = { format: 'msc-workspace', schemaVersion: 1, exportedAt, workspace: copy };
  // Count the envelope too, so every emitted compact backup fits the import
  // boundary, including generic depth/node limits and the wrapper's bytes.
  return cloneJson(envelope);
}

/**
 * Capture and validate the exact immutable state that may be committed to the
 * store. It must also fit a compact backup, so a successful save stays both
 * bootable and portable. Call this before store.save or store.reset.
 */
export async function prepareWorkspaceSave(workspace) {
  const prepared = await validateWorkspaceImport(workspace, { resetReview: false });
  createWorkspaceExport(prepared);
  return prepared;
}
