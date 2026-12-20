import { reviseIntent } from './engine.js';

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasIncluded = (entry, id) => Array.isArray(entry?.receipt?.included) && entry.receipt.included.some((ref) => object(ref) && ref.id === id);
const projectScope = (record, projectId) => record.projectId === projectId && (record.scope === undefined || record.scope === 'project');

/** Check an output against the current draft and available source versions. */
export function isCompilationCurrent(result, intent, memory) {
  if (!object(result) || !object(intent) || !Array.isArray(memory) || result.invalidated || typeof result.prompt !== 'string' || !result.prompt) return false;
  const { contract, receipt } = result;
  if (!object(contract) || !object(receipt) || !Array.isArray(receipt.included) || !['compiled', 'incomplete'].includes(receipt.status) || receipt.kind !== 'compile') return false;
  if (typeof intent.id !== 'string' || !intent.id || !Number.isInteger(intent.revision) || intent.revision < 1 || typeof intent.projectId !== 'string') return false;
  if (contract.id !== intent.id || contract.revision !== intent.revision || contract.project_id !== intent.projectId || receipt.contract_id !== contract.id || receipt.contract_revision !== contract.revision) return false;
  if (receipt.status === 'compiled' && (contract.state !== 'confirmed' || typeof contract.task?.deliverable !== 'string' || !contract.task.deliverable.trim())) return false;
  if (receipt.status === 'incomplete' && contract.state !== 'draft') return false;
  const seen = new Set();
  return receipt.included.every((ref) => {
    if (!object(ref) || typeof ref.id !== 'string' || !ref.id || !Number.isInteger(ref.version) || ref.version < 1 || typeof ref.hash !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(ref.hash) || seen.has(ref.id)) return false;
    seen.add(ref.id);
    const matches = memory.filter((record) => object(record) && record.id === ref.id && projectScope(record, intent.projectId));
    return matches.length === 1 && matches[0].version === ref.version && matches[0].hash === ref.hash && matches[0].status === 'confirmed';
  });
}

/** Invalidate uses of one source without mutating the workspace or the source. */
export function invalidateContextUse(state, record, reason, purge = false) {
  if (!object(state) || !object(record) || typeof record.id !== 'string') throw new TypeError('Workspace and context record are required.');
  const changedIntentIds = new Set();
  const intents = (Array.isArray(state.intents) ? state.intents : []).map((intent) => {
    if (!object(intent)) return intent;
    const ids = Array.isArray(intent.selectedContextIds) ? intent.selectedContextIds : [];
    const selected = ids.includes(record.id);
    const ownsDraft = intent.contextMemoryId === record.id;
    if (!selected && !(purge && ownsDraft)) return intent;
    changedIntentIds.add(intent.id);
    return reviseIntent(intent, { selectedContextIds: ids.filter((id) => id !== record.id), reviewedProtected: false, ...(purge && ownsDraft ? { contextDraft: '', contextMemoryId: null } : {}) });
  });
  const receipts = (Array.isArray(state.receipts) ? state.receipts : []).map((entry) => hasIncluded(entry, record.id) ? { ...entry, invalidated: reason, prompt: null } : entry);
  const latest = state.latestCompilation;
  return { ...state, intents, receipts, latestCompilation: hasIncluded(latest, record.id) || changedIntentIds.has(latest?.contract?.id) ? null : latest };
}

const CONTEXT_FIELDS = ['id', 'version', 'content', 'hash', 'status', 'scope', 'projectId'];
const sameContext = (a, b) => CONTEXT_FIELDS.every((field) => a[field] === b[field]);

/** Recheck only dependencies captured when an asynchronous compile began. */
export function canCommitCompilation(state, snapshot) {
  if (!object(state) || !object(snapshot) || !object(snapshot.intent) || !object(snapshot.project) || !Array.isArray(state.intents) || !Array.isArray(state.projects) || !Array.isArray(state.memory) || !Array.isArray(snapshot.contextRecords)) return false;
  const captured = snapshot.intent;
  if (typeof captured.id !== 'string' || !captured.id || !Number.isInteger(captured.revision) || captured.revision < 1 || captured.projectId !== snapshot.project.id) return false;
  if (state.activeIntentId !== captured.id || state.activeProjectId !== snapshot.project.id || !state.projects.some((project) => project?.id === snapshot.project.id)) return false;
  const candidates = state.intents.filter((intent) => intent?.id === captured.id && intent.projectId === snapshot.project.id);
  if (candidates.length !== 1) return false;
  const current = candidates[0];
  if (current.revision !== captured.revision || (!snapshot.incomplete && (!captured.reviewedProtected || !current.reviewedProtected))) return false;
  const selected = captured.selectedContextIds;
  if (!Array.isArray(selected) || !Array.isArray(current.selectedContextIds) || selected.length !== current.selectedContextIds.length || selected.some((id, index) => typeof id !== 'string' || id !== current.selectedContextIds[index]) || new Set(selected).size !== selected.length) return false;
  return selected.every((id) => {
    const before = snapshot.contextRecords.filter((record) => object(record) && record.id === id);
    const after = state.memory.filter((record) => object(record) && record.id === id);
    if (before.length !== after.length) return false;
    if (!snapshot.incomplete && (before.length !== 1 || before[0].status !== 'confirmed' || !projectScope(before[0], snapshot.project.id))) return false;
    // Incomplete drafts may describe an unchanged missing or revoked reference.
    // They must still be discarded if the underlying dependency changes.
    const remaining = [...after];
    return before.every((old) => {
      const index = remaining.findIndex((live) => sameContext(old, live));
      if (index < 0) return false;
      remaining.splice(index, 1);
      return true;
    });
  });
}
