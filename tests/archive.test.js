import test from 'node:test';
import assert from 'node:assert/strict';
import { compileIntent, createIntent, createProject, reviseIntent, sha256 } from '../src/engine.js';
import { createWorkspaceExport, MAX_WORKSPACE_BYTES, prepareWorkspaceSave, validateWorkspaceImport } from '../src/archive.js';
import { invalidateContextUse } from '../src/workspace.js';

async function fixture({ compiled = true, context = true } = {}) {
  const project = { ...createProject('Writing'), id: 'project-one' };
  const task = { ...createIntent(project.id), id: 'task-one', title: 'A useful brief', titleAuto: false, originalInput: 'Summarize the project.', audience: 'New teammates', deliverable: 'One concise summary', reviewedProtected: true };
  task.requirements = [{ id: 'R-ONE', kind: 'must_not', protected: true, text: 'Do not invent details.', field: 'constraints' }, { id: 'R-TWO', kind: 'should', protected: false, text: 'Prefer plain language.' }];
  const content = '  Exact reference 🧭 e\u0301\r\nKeep line endings.\n';
  const record = { id: 'context-one', projectId: project.id, version: 1, title: 'Team note', content, hash: await sha256(content), status: 'confirmed', scope: 'project', source: 'user', createdAt: '2026-12-19T10:00:00.000Z' };
  if (context) Object.assign(task, { selectedContextIds: [record.id], contextMemoryId: record.id, contextDraft: content });
  const workspace = { version: 1, projects: [project], intents: [task], activeProjectId: project.id, activeIntentId: task.id, memory: context ? [record] : [], receipts: [], latestCompilation: null, view: 'projects' };
  if (compiled) {
    const result = await compileIntent({ intent: task, project, contextRecords: workspace.memory });
    Object.assign(task, { state: 'confirmed', receiptId: result.receipt.id });
    workspace.receipts.push({ receipt: result.receipt, contract: result.contract, prompt: result.prompt, promptHash: await sha256(result.prompt), title: task.title, projectName: project.name });
    workspace.latestCompilation = result;
  }
  return workspace;
}
const copy = (value) => structuredClone(value);
const reject = (workspace, expression) => assert.rejects(validateWorkspaceImport(workspace), expression);

test('backup round trip preserves exact text and read-only history, and requires review again', async () => {
  const workspace = await fixture(); const before = copy(workspace);
  const envelope = createWorkspaceExport(workspace, new Date('2026-12-19T12:00:00.000Z'));
  assert.deepEqual(workspace, before);
  assert.equal(envelope.format, 'msc-workspace'); assert.equal(envelope.schemaVersion, 1);
  assert.equal(envelope.exportedAt, '2026-12-19T12:00:00.000Z');
  assert.equal(Object.hasOwn(envelope.workspace, 'latestCompilation'), false);
  const restored = await validateWorkspaceImport(JSON.stringify(envelope));
  assert.equal(restored.latestCompilation, null); assert.equal(restored.intents[0].state, 'draft');
  assert.equal(restored.intents[0].reviewedProtected, false); assert.equal(restored.intents[0].receiptId, null);
  assert.equal(restored.intents[0].revision, workspace.intents[0].revision + 1);
  assert.deepEqual(restored.receipts, workspace.receipts);
  assert.equal(restored.memory[0].content, workspace.memory[0].content);
  restored.memory[0].content = 'Changed copy';
  assert.equal(workspace.memory[0].content, before.memory[0].content);
});
test('persisted workspace validation keeps review and receipt pointers when explicitly requested', async () => {
  const workspace = await fixture();
  const restored = await validateWorkspaceImport(workspace, { resetReview: false });
  assert.equal(restored.intents[0].revision, workspace.intents[0].revision);
  assert.equal(restored.intents[0].reviewedProtected, true); assert.equal(restored.intents[0].state, 'confirmed');
  assert.equal(restored.intents[0].receiptId, workspace.intents[0].receiptId); assert.equal(restored.latestCompilation, null);
});
test('blank legacy drafts and optional older task fields remain importable', async () => {
  const project = createProject('New project'); const task = createIntent(project.id);
  task.requirements = [{ id: 'blank', kind: 'should', text: '' }];
  const workspace = { version: 1, projects: [project], intents: [task], memory: [], receipts: [], activeProjectId: project.id, activeIntentId: task.id, view: 'settings' };
  const restored = await validateWorkspaceImport(workspace);
  assert.equal(restored.intents[0].originalInput, ''); assert.equal(restored.intents[0].deliverable, '');
  assert.equal(restored.intents[0].contextMemoryId, null); assert.equal(restored.intents[0].contextDraft, '');
  assert.equal(restored.intents[0].reviewedProtected, false); assert.equal(restored.intents[0].revision, 1);
  assert.equal(Object.hasOwn(restored.intents[0], 'titleAuto'), false);
});
test('legacy history without a prompt digest retains metadata but makes its prompt unavailable', async () => {
  const workspace = await fixture(); delete workspace.receipts[0].promptHash;
  const restored = await validateWorkspaceImport(workspace, { resetReview: false });
  assert.equal(restored.receipts[0].prompt, null); assert.match(restored.receipts[0].invalidated, /no prompt digest/u);
  assert.deepEqual(restored.receipts[0].receipt, workspace.receipts[0].receipt);
  assert.equal(workspace.receipts[0].prompt !== null, true);
});
test('revoked and deleted source snapshots retain verifiable metadata with no prompt', async () => {
  for (const removed of [false, true]) {
    const workspace = await fixture(); const task = workspace.intents[0];
    Object.assign(task, { state: 'draft', receiptId: null, reviewedProtected: false, selectedContextIds: [], contextMemoryId: null });
    if (removed) workspace.memory = []; else workspace.memory[0].status = 'revoked';
    Object.assign(workspace.receipts[0], { prompt: null, invalidated: 'Context was revoked.' });
    const restored = await validateWorkspaceImport(workspace);
    assert.equal(restored.receipts[0].prompt, null); assert.equal(restored.receipts[0].invalidated, 'Context was revoked.');
  }
});
test('invalid format, version, schema, timestamp and JSON fail with readable errors', async () => {
  const workspace = await fixture(); const envelope = createWorkspaceExport(workspace);
  for (const mutate of [
    (x) => { x.format = 'other'; }, (x) => { x.schemaVersion = 2; },
    (x) => { x.exportedAt = 'yesterday'; }, (x) => { x.workspace.version = 2; },
    (x) => { delete x.workspace.intents; }, (x) => { x.workspace.view = 'unknown'; }
  ]) { const bad = copy(envelope); mutate(bad); await reject(bad, /Workspace import:/u); }
  await reject('{bad json', /not valid JSON/u);
  await reject(null, /workspace object/u);
  assert.throws(() => createWorkspaceExport(workspace, new Date('invalid')), /valid timestamp/u);
});
test('the 10 MiB cap applies to text and object input', async () => {
  await reject(' '.repeat(10 * 1024 * 1024 + 1), /10 MiB/u);
  const workspace = await fixture({ compiled: false }); workspace.intents[0].contextDraft = 'x'.repeat(10 * 1024 * 1024 + 1);
  await reject(workspace, /10 MiB/u);
});
test('unsafe keys are rejected recursively, even in discarded display output', async () => {
  for (const key of ['__proto__', 'prototype', 'constructor']) {
    const workspace = await fixture({ compiled: false });
    workspace.latestCompilation = JSON.parse('{"nested":{"' + key + '":{"polluted":true}}}');
    await reject(workspace, /unsafe field name/u);
    assert.equal({}.polluted, undefined);
  }
});
test('object imports reject accessors, special prototypes, cycles and sparse arrays without evaluating them', async () => {
  let invoked = false;
  const accessor = {}; Object.defineProperty(accessor, 'version', { get() { invoked = true; return 1; }, enumerable: true });
  await reject(accessor, /accessor/u); assert.equal(invoked, false);
  const inherited = Object.create({ version: 1 }); await reject(inherited, /plain objects/u);
  const circular = {}; circular.self = circular; await reject(circular, /circular/u);
  const workspace = await fixture({ compiled: false }); workspace.memory = new Array(1);
  await reject(workspace, /empty slots/u);
});
test('task enums, text types, required final fields and optional domain fields are validated', async () => {
  const mutations = [
    (task) => { task.mode = 'FAST'; }, (task) => { task.useCase = 'unknown'; },
    (task) => { task.state = 'running'; }, (task) => { task.audience = 5; },
    (task) => { task.deliverable = ''; }, (task) => { task.originalInput = ''; },
    (task) => { task.revision = 0; }, (task) => { task.reviewedProtected = 'yes'; },
    (task) => { task.titleAuto = 1; }, (task) => { task.contextDraft = []; },
    (task) => { task.contextMemoryId = 3; }, (task) => { task.answeredGaps = { audience: 'skip' }; },
    (task) => { task.updatedAt = 'bad'; }, (task) => { task.originalInput = '\uD800'; },
    (task) => { task.originalInput = 'x'.repeat(20001); }
  ];
  for (const mutate of mutations) { const workspace = await fixture(); mutate(workspace.intents[0]); await reject(workspace, /Workspace import:/u); }
});
test('reserved and duplicate task requirement IDs cannot shadow the original request', async () => {
  for (const ids of [['R-ORIGINAL'], ['same', 'same']]) {
    const workspace = await fixture({ compiled: false });
    workspace.intents[0].requirements = ids.map((id) => ({ id, kind: 'must', text: 'Keep this.' }));
    await reject(workspace, /reserved|duplicate/u);
  }
});
test('workspace entity IDs and active project/task references are unique and consistent', async () => {
  const mutations = [
    (x) => x.projects.push(copy(x.projects[0])), (x) => x.intents.push(copy(x.intents[0])),
    (x) => x.memory.push(copy(x.memory[0])), (x) => x.receipts.push(copy(x.receipts[0])),
    (x) => { x.intents[0].projectId = 'missing-project'; },
    (x) => { x.memory[0].projectId = 'missing-project'; },
    (x) => { x.activeIntentId = 'missing-task'; }, (x) => { x.activeProjectId = 'missing-project'; },
    (x) => { x.intents[0].receiptId = 'missing-receipt'; },
    (x) => { x.intents[0].contextMemoryId = 'missing-context'; }
  ];
  for (const mutate of mutations) { const workspace = await fixture(); mutate(workspace); await reject(workspace, /Workspace import:/u); }
});
test('selected context must be confirmed, unique, and belong to its task project', async () => {
  for (const mutate of [
    (x) => { x.intents[0].selectedContextIds = ['missing-context']; },
    (x) => x.intents[0].selectedContextIds.push(x.memory[0].id),
    (x) => { x.memory[0].status = 'revoked'; },
    (x) => { const p = { ...createProject('Other'), id: 'other-project' }; x.projects.push(p); x.intents.push({ ...createIntent(p.id), id: 'other-task' }); x.memory[0].projectId = p.id; }
  ]) { const workspace = await fixture(); mutate(workspace); await reject(workspace, /Workspace import:/u); }
});
test('all context statuses require matching exact content digests', async () => {
  for (const status of ['candidate', 'confirmed', 'revoked', 'superseded']) {
    const workspace = await fixture({ compiled: false });
    Object.assign(workspace.intents[0], { selectedContextIds: [], contextMemoryId: null });
    Object.assign(workspace.memory[0], { status, content: workspace.memory[0].content + 'Corrupted' });
    await reject(workspace, /Context content digest/u);
  }
});
test('wire schema and receipt/contract references are checked before accepting history', async () => {
  for (const mutate of [
    (x) => { x.receipts[0].contract.task.use_case = 'bad'; },
    (x) => { delete x.receipts[0].receipt.checks; },
    (x) => { x.receipts[0].receipt.contract_id = 'other-task'; },
    (x) => { x.receipts[0].receipt.contract_revision++; },
    (x) => { x.receipts[0].receipt.target_profile_id = 'other-target'; },
    (x) => { x.receipts[0].contract.project_id = 'other-project'; }
  ]) { const workspace = await fixture(); mutate(workspace); await reject(workspace, /Workspace import:/u); }
});
test('contract, protected requirement, and prompt corruption fails digest verification', async () => {
  let workspace = await fixture(); workspace.receipts[0].contract.task.audience = 'Changed audience';
  await reject(workspace, /contract digest/u);
  workspace = await fixture(); workspace.receipts[0].receipt.protected_hashes['R-ONE'] = 'sha256:' + '0'.repeat(64);
  await reject(workspace, /protected requirement digest/u);
  workspace = await fixture(); workspace.receipts[0].receipt.protected_hashes.EXTRA = 'sha256:' + '0'.repeat(64);
  await reject(workspace, /inconsistent protected/u);
  workspace = await fixture(); workspace.receipts[0].prompt += '\nAltered output';
  await reject(workspace, /prompt digest/u);
});
test('contract semantic references are checked even if its contract hash was recomputed', async () => {
  for (const mutate of [
    (c) => { c.requirements[1].id = c.requirements[0].id; },
    (c) => { c.requirements[0].text = 'Changed original'; },
    (c) => { c.acceptance[0].requirement_refs = ['missing']; },
    (c) => { c.context.scopes = ['project:other-project']; },
    (c) => { c.context.optional_refs[0].hash = 'sha256:' + '0'.repeat(64); }
  ]) {
    const workspace = await fixture(); mutate(workspace.receipts[0].contract);
    workspace.receipts[0].receipt.contract_hash = await sha256(workspace.receipts[0].contract);
    await reject(workspace, /Workspace import:/u);
  }
});
test('available snapshots cannot conceal missing context or inconsistent prompt availability', async () => {
  let workspace = await fixture(); workspace.intents[0].selectedContextIds = []; workspace.intents[0].contextMemoryId = null; workspace.memory = [];
  await reject(workspace, /unavailable context/u);
  workspace = await fixture(); workspace.receipts[0].prompt = null; await reject(workspace, /invalidation reason/u);
  workspace = await fixture(); workspace.receipts[0].invalidated = 'Revoked'; await reject(workspace, /invalidated snapshot/u);
});
test('save preparation captures immutable data and guarantees a compact restorable backup', async () => {
  const workspace = await fixture(); const before = copy(workspace);
  const pending = prepareWorkspaceSave(workspace);
  workspace.intents[0].title = 'Edited while preparing';
  const prepared = await pending;
  assert.equal(prepared.intents[0].title, before.intents[0].title);
  assert.equal(prepared.intents[0].reviewedProtected, true);
  assert.equal(prepared.intents[0].receiptId, before.intents[0].receiptId);
  assert.equal(prepared.latestCompilation, null);
  const json = JSON.stringify(createWorkspaceExport(prepared));
  assert.ok(new TextEncoder().encode(json).byteLength <= MAX_WORKSPACE_BYTES);
  assert.equal((await validateWorkspaceImport(json, { resetReview: false })).intents[0].title, before.intents[0].title);
});
test('save preparation rejects unreadable states before a caller can commit them', async () => {
  const workspace = await fixture({ compiled: false });
  workspace.intents[0].contextDraft = 'x'.repeat(MAX_WORKSPACE_BYTES + 1);
  await assert.rejects(prepareWorkspaceSave(workspace), { code: 'E_WORKSPACE_LIMIT' });
  workspace.intents[0].contextDraft = 'x'.repeat(1000001);
  await assert.rejects(prepareWorkspaceSave(workspace), /Task context draft/u);
});
test('save boundary includes backup envelope overhead without increasing the 10 MiB cap', async () => {
  const workspace = await fixture({ compiled: false, context: false });
  const fill = 'x'.repeat(1000000);
  for (let index = 0; index < 10; index++) {
    const task = { ...createIntent(workspace.activeProjectId), id: 'extra-' + index, contextDraft: fill };
    workspace.intents.push(task);
  }
  // Find an input that fits the raw workspace boundary exactly. Its backup
  // wrapper must still be rejected before persistence, without truncation.
  const draft = workspace.intents[0]; draft.contextDraft = '';
  let spare = MAX_WORKSPACE_BYTES - new TextEncoder().encode(JSON.stringify(workspace)).byteLength;
  draft.contextDraft = 'x'.repeat(spare);
  const raw = JSON.stringify(workspace);
  assert.equal(new TextEncoder().encode(raw).byteLength, MAX_WORKSPACE_BYTES);
  await validateWorkspaceImport(raw, { resetReview: false });
  await assert.rejects(prepareWorkspaceSave(raw), { code: 'E_WORKSPACE_LIMIT' });
  assert.equal(draft.contextDraft.length, spare);
});
test('app context version, revocation and deletion lifecycle remains saveable and restorable', async () => {
  let workspace = await fixture();
  const previous = workspace.memory[0];
  previous.status = 'superseded';
  workspace = invalidateContextUse(workspace, previous, 'Context was superseded.');
  const content = 'Updated project note.';
  const next = { ...previous, id: 'context-two', version: 2, status: 'confirmed', content, hash: await sha256(content) };
  workspace.memory.push(next);
  workspace.intents[0] = reviseIntent(workspace.intents[0], { contextDraft: content, contextMemoryId: next.id, selectedContextIds: [next.id], reviewedProtected: false });
  workspace = await prepareWorkspaceSave(workspace);
  assert.equal(workspace.receipts[0].prompt, null);
  assert.equal(workspace.intents[0].contextMemoryId, next.id);
  next.status = 'revoked';
  workspace.memory.find((record) => record.id === next.id).status = 'revoked';
  workspace = invalidateContextUse(workspace, next, 'Context was revoked.');
  workspace = await prepareWorkspaceSave(workspace);
  assert.deepEqual(workspace.intents[0].selectedContextIds, []);
  assert.equal(workspace.intents[0].contextMemoryId, next.id);
  workspace = invalidateContextUse(workspace, next, 'Context was deleted.', true);
  workspace.memory = workspace.memory.filter((record) => record.id !== next.id);
  workspace = await prepareWorkspaceSave(workspace);
  assert.equal(workspace.intents[0].contextMemoryId, null);
  assert.equal(workspace.intents[0].contextDraft, '');
  await validateWorkspaceImport(JSON.stringify(createWorkspaceExport(workspace)));
});
