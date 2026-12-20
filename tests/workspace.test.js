import test from 'node:test';
import assert from 'node:assert/strict';
import { createIntent, compileIntent, sha256 } from '../src/engine.js';
import { isCompilationCurrent, invalidateContextUse, canCommitCompilation } from '../src/workspace.js';

async function fixture() {
  const project = { id: 'project-one', name: 'One' };
  const content = 'Reviewed source text';
  const record = { id: 'memory-one', version: 1, content, hash: await sha256(content), scope: 'project', projectId: project.id, status: 'confirmed', title: 'Note' };
  const intent = { ...createIntent(project.id), id: 'intent-one', originalInput: 'Prepare a summary.', deliverable: 'A summary', reviewedProtected: true, selectedContextIds: [record.id], contextMemoryId: record.id, contextDraft: content };
  const state = { projects: [project], intents: [intent], activeProjectId: project.id, activeIntentId: intent.id, memory: [record], receipts: [], latestCompilation: null };
  const snapshot = structuredClone({ intent, project, contextRecords: state.memory, incomplete: false });
  const result = await compileIntent(snapshot);
  return { state, snapshot, result, intent, record };
}

test('current compiled and incomplete outputs are usable; an incomplete draft need not have a deliverable', async () => {
  const { result, intent, state, snapshot } = await fixture();
  assert.equal(isCompilationCurrent(result, intent, state.memory), true);
  const draftIntent = { ...intent, deliverable: '', reviewedProtected: false };
  const draft = await compileIntent({ ...snapshot, intent: draftIntent, incomplete: true });
  assert.equal(isCompilationCurrent(draft, draftIntent, state.memory), true);
  assert.equal(isCompilationCurrent({ ...result, invalidated: 'Source revoked' }, intent, state.memory), false);
  assert.equal(isCompilationCurrent({ ...result, prompt: null }, intent, state.memory), false);
});
test('output guards reject edited drafts, mismatched receipts, malformed arrays, and unavailable source versions', async () => {
  const { result, intent, state } = await fixture();
  assert.equal(isCompilationCurrent(result, { ...intent, revision: intent.revision + 1 }, state.memory), false);
  assert.equal(isCompilationCurrent(result, { ...intent, projectId: 'other-project' }, state.memory), false);
  for (const included of [undefined, null, {}, 'bad', [null], [{ id: 'x' }], [result.receipt.included[0], result.receipt.included[0]]]) {
    assert.equal(isCompilationCurrent({ ...result, receipt: { ...result.receipt, included } }, intent, state.memory), false);
  }
  assert.equal(isCompilationCurrent({ ...result, receipt: null }, intent, state.memory), false);
  assert.equal(isCompilationCurrent({ ...result, receipt: { ...result.receipt, contract_revision: 999 } }, intent, state.memory), false);
  for (const patch of [{ status: 'revoked' }, { version: 2 }, { hash: 'sha256:' + '0'.repeat(64) }, { projectId: 'other' }, { scope: 'profile' }]) {
    assert.equal(isCompilationCurrent(result, intent, [{ ...state.memory[0], ...patch }]), false);
  }
  assert.equal(isCompilationCurrent(result, intent, []), false);
});
test('async commit guard accepts unchanged dependencies and ignores unrelated memory changes', async () => {
  const { state, snapshot } = await fixture();
  assert.equal(canCommitCompilation(state, snapshot), true);
  const unrelated = { id: 'other', content: 'Other project note', status: 'revoked' };
  assert.equal(canCommitCompilation({ ...state, memory: [unrelated, ...state.memory] }, snapshot), true);
});
test('async commit guard rejects an edited draft, project/task switch, removal or loss of review', async () => {
  const { state, snapshot } = await fixture();
  for (const next of [
    { ...state, activeProjectId: 'other-project' }, { ...state, activeIntentId: 'other-task' },
    { ...state, projects: [] }, { ...state, intents: [] },
    { ...state, intents: [{ ...state.intents[0], revision: 2 }] },
    { ...state, intents: [{ ...state.intents[0], reviewedProtected: false }] },
    { ...state, intents: [{ ...state.intents[0], selectedContextIds: [] }] }
  ]) assert.equal(canCommitCompilation(next, snapshot), false);
});
test('async commit guard compares every captured source dependency field', async () => {
  const { state, snapshot } = await fixture();
  for (const patch of [{ version: 2 }, { content: 'Changed' }, { hash: 'different' }, { status: 'revoked' }, { scope: 'profile' }, { projectId: 'project-two' }]) {
    assert.equal(canCommitCompilation({ ...state, memory: [{ ...state.memory[0], ...patch }] }, snapshot), false);
  }
  assert.equal(canCommitCompilation({ ...state, memory: [] }, snapshot), false);
  assert.equal(canCommitCompilation({ ...state, memory: [...state.memory, { ...state.memory[0] }] }, snapshot), false);
});
test('incomplete commit allows an unchanged missing dependency and rejects later dependency changes', async () => {
  const { state, snapshot } = await fixture();
  const draft = { ...snapshot, incomplete: true, intent: { ...snapshot.intent, reviewedProtected: false }, contextRecords: [] };
  const live = { ...state, intents: [draft.intent], memory: [] };
  assert.equal(canCommitCompilation(live, draft), true);
  assert.equal(canCommitCompilation({ ...live, memory: state.memory }, draft), false);
});
test('context invalidation revises selected tasks across the workspace and leaves inputs untouched', async () => {
  const { state, record, result, intent } = await fixture();
  const second = { ...intent, id: 'intent-two', projectId: 'project-two', revision: 7, contextMemoryId: 'other-memory', contextDraft: 'Another owned draft' };
  const unrelated = { ...intent, id: 'intent-three', selectedContextIds: [], contextMemoryId: 'other-memory' };
  const entry = { ...result, title: 'Compiled task' }; const otherEntry = { receipt: { included: [] }, prompt: 'Other output' };
  const input = { ...state, intents: [intent, second, unrelated], receipts: [entry, otherEntry], latestCompilation: result };
  const original = structuredClone(input);
  const next = invalidateContextUse(input, record, 'Context revoked');
  assert.deepEqual(input, original); assert.notEqual(next, input); assert.equal(next.memory, input.memory);
  assert.equal(next.receipts[0].invalidated, 'Context revoked'); assert.equal(next.receipts[0].prompt, null); assert.equal(next.receipts[1], otherEntry);
  assert.equal(next.intents[0].revision, intent.revision + 1); assert.equal(next.intents[1].revision, 8); assert.equal(next.intents[2], unrelated);
  for (const revised of next.intents.slice(0, 2)) { assert.deepEqual(revised.selectedContextIds, []); assert.equal(revised.reviewedProtected, false); assert.equal(revised.receiptId, null); }
  assert.equal(next.intents[0].contextDraft, record.content); assert.equal(next.intents[1].contextDraft, 'Another owned draft'); assert.equal(next.latestCompilation, null);
});
test('purging clears only the owning task draft even when it no longer selects that source', async () => {
  const { state, record, intent } = await fixture();
  const owner = { ...intent, selectedContextIds: [] };
  const other = { ...intent, id: 'other-task', contextMemoryId: 'other-memory', contextDraft: 'Keep this draft' };
  const input = { ...state, intents: [owner, other], latestCompilation: { contract: { id: owner.id }, receipt: { included: [] }, prompt: 'Old output' } };
  const next = invalidateContextUse(input, record, 'Deleted', true);
  assert.equal(next.intents[0].contextDraft, ''); assert.equal(next.intents[0].contextMemoryId, null); assert.equal(next.intents[0].revision, owner.revision + 1);
  assert.equal(next.intents[1].contextDraft, 'Keep this draft'); assert.equal(next.intents[1].contextMemoryId, 'other-memory'); assert.equal(next.latestCompilation, null);
  const withoutPurge = invalidateContextUse(input, record, 'Revoked'); assert.equal(withoutPurge.intents[0], owner);
  assert.equal(input.intents[0].contextDraft, record.content); assert.equal(input.memory[0], record);
});
test('invalidation preserves unrelated latest output and tolerates malformed history arrays', async () => {
  const { state, record } = await fixture(); const latest = { contract: { id: 'unrelated' }, receipt: { included: [] }, prompt: 'Unrelated' };
  const input = { ...state, intents: [], latestCompilation: latest, receipts: [null, { receipt: null }, { receipt: { included: {} } }] };
  const next = invalidateContextUse(input, record, 'Revoked'); assert.equal(next.latestCompilation, latest); assert.deepEqual(next.receipts, input.receipts);
});
