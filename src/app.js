import { analyzeIntent, compileIntent, createId, createIntent, createProject, reviseIntent, sha256 } from './engine.js';
import { canCommitCompilation, invalidateContextUse, isCompilationCurrent } from './workspace.js';
import { openWorkspaceStore } from './storage.js';
import { MAX_WORKSPACE_BYTES, createWorkspaceExport, prepareWorkspaceSave, validateWorkspaceImport } from './archive.js';
import { searchContext } from './search.js';

const STORAGE_KEY = 'msc-studio.workspace.v1';
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = (value) => String(value ?? '').replace(/[&<>"']/gu, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function initialState() {
  const project = createProject('My workspace');
  const intent = createIntent(project.id); intent.title = 'New task'; intent.titleAuto = true;
  return { version: 1, projects: [project], intents: [intent], activeProjectId: project.id, activeIntentId: intent.id, memory: [], receipts: [], latestCompilation: null, view: 'projects' };
}
let state = initialState();
let store;
let storageBlocked = false;
let saveTimer;
let pendingSave = false;
let saveSequence = 0;
let committedSequence = 0;
let activeSave = Promise.resolve();
let memoryQuery = '';
let memoryStatus = 'all';
let outputFormat = 'prompt';
let toastTimer;
let compiling = false;
let replacingWorkspace = false;
let workspaceEpoch = 0;
const projectNow = () => state.projects.find((p) => p.id === state.activeProjectId) ?? state.projects[0];
const intentNow = () => state.intents.find((i) => i.id === state.activeIntentId && i.projectId === projectNow().id) ?? state.intents.find((i) => i.projectId === projectNow().id);
function snapshotData(workspace = state) { return { ...workspace, latestCompilation: null }; }
function compilationUsable(result) {
  return isCompilationCurrent(result, intentNow(), state.memory);
}

function persist() {
  pendingSave = true; saveSequence++;
  const badge = $('.local-badge'); if (badge) badge.textContent = storageBlocked ? 'Unsaved edits' : 'Saving locally…';
  clearTimeout(saveTimer);
  if (!storageBlocked) saveTimer = setTimeout(() => { flushPersistence().catch(() => {}); }, 150);
}
function showStorageIssue(error) {
  const limited = error?.code === 'E_WORKSPACE_LIMIT';
  storageBlocked = !limited;
  const banner = $('#storage-banner'); banner.hidden = false;
  const message = limited ? 'This workspace exceeds the supported backup limit. Shorten text or delete older notes or history, then save again. Your previous saved workspace has been retained.' : error?.code === 'E_STORAGE_CONFLICT' ? 'Another tab changed the saved workspace. Export your edits, then reload the saved version.' : 'Saved data could not be written or validated. Automatic saving has stopped. Export your edits before leaving; stored data has been retained.';
  banner.innerHTML = '<span>' + esc(message) + '</span><div><button type="button" class="inline-link" id="export-unsaved">Export current edits</button><button type="button" class="inline-link" id="reload-saved">Reload saved workspace</button></div>';
  $('.local-badge').textContent = 'Unsaved edits';
}
function flushPersistence() {
  clearTimeout(saveTimer);
  if (storageBlocked || !store) return Promise.reject(new Error('Saving is paused. Export your edits or reload the saved workspace.'));
  if (!pendingSave) return activeSave;
  pendingSave = false; const sequence = saveSequence;
  const captured = structuredClone(snapshotData());
  activeSave = activeSave.catch(() => {}).then(async () => {
    if (storageBlocked) throw new Error('Saving is paused. Export your edits or reload the saved workspace.');
    await store.save(await prepareWorkspaceSave(captured));
    committedSequence = Math.max(committedSequence, sequence);
    if (sequence === saveSequence) { $('.local-badge').innerHTML = '<span class="status-dot"></span>Saved locally'; $('#storage-banner').hidden = true; }
  }).catch((error) => { showStorageIssue(error); throw error; });
  return activeSave;
}
function lockWorkspace(dialog) {
  if (replacingWorkspace) return null;
  replacingWorkspace = true; workspaceEpoch++;
  const shell = $('.app-shell'); shell.inert = true; shell.setAttribute('aria-busy', 'true');
  if (dialog) { dialog.inert = true; dialog.setAttribute('aria-busy', 'true'); }
  return () => {
    replacingWorkspace = false; shell.inert = false; shell.removeAttribute('aria-busy');
    if (dialog) { dialog.inert = false; dialog.removeAttribute('aria-busy'); }
  };
}
function toast(message, kind = 'success') {
  let node = $('#toast-message');
  if (!node) { node = document.createElement('div'); node.id = 'toast-message'; node.className = 'toast'; node.setAttribute('role', 'status'); document.body.append(node); }
  node.className = 'toast ' + kind; node.textContent = message; node.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { node.hidden = true; }, 3200);
}
function revise(patch) {
  const old = intentNow();
  const next = reviseIntent(old, Object.assign({}, patch, { reviewedProtected: false }));
  state.intents = state.intents.map((i) => i.id === old.id ? next : i); state.latestCompilation = null; persist();
  const checkbox = $('#reviewed-protected'); if (checkbox) checkbox.checked = false;
  renderOutput(); renderInspector();
}
function invalidateContext(record, reason, purge = false) {
  state = invalidateContextUse(state, record, reason, purge);
}

function renderProjects() {
  const list = $('#project-list'); if (!list) return;
  list.innerHTML = state.projects.map((p) => {
    const count = state.intents.filter((i) => i.projectId === p.id).length;
    return '<button type="button" class="project-item ' + (p.id === state.activeProjectId ? 'selected' : '') + '" data-project-id="' + esc(p.id) + '"><span class="project-dot"></span><span>' + esc(p.name) + '</span><span class="project-count">' + count + '</span></button>';
  }).join('');
  const tasks = $('#task-list');
  if (tasks) tasks.innerHTML = state.intents.filter((i) => i.projectId === projectNow().id).map((i) => '<button type="button" class="task-item ' + (i.id === state.activeIntentId ? 'selected' : '') + '" data-intent-id="' + esc(i.id) + '"><span class="task-item-dot"></span><span>' + esc(i.title || 'Untitled task') + '</span></button>').join('');
  $('#active-project-name').textContent = projectNow().name;
}
function ensureReviewControl() {
  let label = $('#review-confirmation'); const list = $('#requirements-list');
  if (!label && list) { label = document.createElement('label'); label.id = 'review-confirmation'; label.className = 'review-confirmation'; label.innerHTML = '<input id="reviewed-protected" type="checkbox"><span>I reviewed the original request and protected requirements above.</span>'; list.parentElement.append(label); }
  return label;
}
function ensureAddRequirementButton() {
  const header = $('.review-heading');
  if (header && !$('#add-requirement')) { const b = document.createElement('button'); b.id = 'add-requirement'; b.type = 'button'; b.className = 'inline-link'; b.textContent = '+ Add requirement'; header.append(b); }
}
function requirementFromConstraint(text) {
  const current = intentNow(); const old = current.requirements.find((r) => r.field === 'constraints');
  const rest = current.requirements.filter((r) => r.field !== 'constraints');
  if (!text.trim()) { if (old) revise({ requirements: rest }); return; }
  const negative = /^(?:please\s+)?(?:do not|don't|never|must not|mustn't|avoid)\b/iu.test(text.trim());
  rest.push({ id: old?.id ?? 'R-CONSTRAINT', kind: negative ? 'must_not' : 'must', protected: true, text, field: 'constraints' }); revise({ requirements: rest });
}
function renderRequirements() {
  const list = $('#requirements-list'); if (!list) return; ensureAddRequirementButton(); ensureReviewControl();
  const intent = intentNow(); const all = [{ id: 'R-ORIGINAL', kind: 'must', text: intent.originalInput, fixed: true }, ...intent.requirements];
  $('#requirement-count').textContent = String(all.filter((r) => r.text.trim()).length);
  if (!intent.originalInput.trim() && !intent.requirements.length) list.innerHTML = '<li class="empty-requirements"><span class="empty-check">✓</span><span>Add a task description to see the exact request MSC will preserve.</span></li>';
  else list.innerHTML = all.filter((r) => !r.fixed || r.text.trim()).map((r) => {
    if (r.fixed) return '<li class="requirement-item protected-item"><span class="requirement-kind must">MUST · ORIGINAL</span><span class="requirement-text">' + esc(r.text) + '</span><span class="protection-mark">Protected</span></li>';
    const kind = '<select id="kind-' + esc(r.id) + '" class="requirement-kind-select" data-kind-id="' + esc(r.id) + '" aria-label="Requirement type"><option value="must" ' + (r.kind === 'must' ? 'selected' : '') + '>MUST</option><option value="should" ' + (r.kind === 'should' ? 'selected' : '') + '>SHOULD</option><option value="must_not" ' + (r.kind === 'must_not' ? 'selected' : '') + '>MUST NOT</option></select>';
    return '<li class="requirement-item" data-requirement="' + esc(r.id) + '">' + kind + '<textarea maxlength="20000" data-text-id="' + esc(r.id) + '" rows="2" aria-label="Requirement text">' + esc(r.text) + '</textarea><button type="button" class="icon-button small remove-requirement" data-remove-id="' + esc(r.id) + '" aria-label="Remove requirement">×</button><span class="protection-mark">' + (r.kind === 'should' && !r.protected ? 'Editable' : 'Protected') + '</span></li>';
  }).join('');
  const checkbox = $('#reviewed-protected'); if (checkbox) checkbox.checked = Boolean(intent.reviewedProtected);
}
function renderGaps() {
  const area = $('#clarification-area'); if (!area) return; const result = analyzeIntent(intentNow());
  if (result.blockers.length) {
    area.className = 'clarification-area has-blockers';
    area.innerHTML = '<div class="clarification-icon" aria-hidden="true">!</div><div class="clarification-copy"><strong>Resolve these blockers first.</strong><ul>' + result.blockers.map((g) => '<li>' + esc(g.message) + '</li>').join('') + '</ul><button class="inline-link" type="button" id="export-incomplete">Preview incomplete draft <span aria-hidden="true">→</span></button></div>';
  } else if (result.gaps.length) {
    area.className = 'clarification-area';
    area.innerHTML = '<div class="clarification-icon" aria-hidden="true">?</div><div class="clarification-copy"><strong>Optional details could sharpen this brief.</strong><div class="gap-list">' + result.gaps.map((g) => '<div class="gap-card"><span class="gap-question">' + esc(g.question) + '</span><span class="gap-reason">' + esc(g.reason) + '</span><div class="gap-actions"><button type="button" class="inline-link answer-gap" data-gap="' + esc(g.field) + '">Add answer</button><button type="button" class="inline-link skip-gap" data-gap="' + esc(g.field) + '">Skip for this task</button></div></div>').join('') + '</div></div>';
  } else { area.className = 'clarification-area resolved'; area.innerHTML = '<div class="clarification-icon" aria-hidden="true">✓</div><div><strong>No open clarification gaps.</strong><p>Review the protected requirements, then compile this local brief.</p></div>'; }
}
function renderContextSelector() {
  const field = $('#task-context'); if (!field) return;
  let controls = $('#context-controls'); if (!controls) { controls = document.createElement('div'); controls.id = 'context-controls'; controls.className = 'context-controls'; field.parentElement.append(controls); }
  const intent = intentNow(); const records = state.memory.filter((r) => r.projectId === projectNow().id && r.status === 'confirmed');
  const selected = records.filter((r) => intent.selectedContextIds.includes(r.id));
  const editing = selected.find((r) => r.id === intent.contextMemoryId);
  const unsaved = editing && intent.contextDraft !== editing.content;
  const available = records.filter((r) => !intent.selectedContextIds.includes(r.id));
  controls.innerHTML = (unsaved ? '<span class="context-saved context-warning">Context has unsaved edits. Save them before compiling.</span><button type="button" class="inline-link" id="discard-context-edits">Restore saved version</button>' : '') + (selected.length ? '<ul class="selected-context-list">' + selected.map((r) => '<li><span>Included: ' + esc(r.title) + ' · v' + r.version + '</span><button type="button" class="inline-link" data-remove-context-id="' + esc(r.id) + '">Remove</button></li>').join('') + '</ul>' : '<span class="context-saved">No saved notes included in this task</span>') + '<button type="button" class="button button-small button-secondary" id="save-context">Save and include context</button>' + (available.length ? '<label class="field-help" for="context-select">Add saved project context</label><select id="context-select"><option value="">Choose a note to include</option>' + available.map((r) => '<option value="' + esc(r.id) + '">' + esc(r.title) + ' · v' + r.version + '</option>').join('') + '</select>' : '');
}
function renderMemory() {
  const view = $('#memory-view'); const wrapper = $('.empty-state-card', view); if (!wrapper) return;
  wrapper.innerHTML = '<div class="memory-toolbar"><div><h2>Project context</h2><p>Search notes in <strong>' + esc(projectNow().name) + '</strong>. Only confirmed notes can be included in a task.</p></div><button type="button" class="button button-primary" id="memory-add-context">+ Add context</button></div><div class="memory-search"><div><label for="memory-search-input">Search project notes</label><input type="search" id="memory-search-input" maxlength="1000" placeholder="Search titles or text" value="' + esc(memoryQuery) + '"></div><div><label for="memory-status-filter">Status</label><select id="memory-status-filter">' + ['all', 'confirmed', 'revoked', 'superseded'].map((s) => '<option value="' + s + '" ' + (s === memoryStatus ? 'selected' : '') + '>' + (s === 'all' ? 'All notes' : s[0].toUpperCase() + s.slice(1)) + '</option>').join('') + '</select></div></div><p id="memory-result-count" class="field-help" aria-live="polite"></p><div id="memory-results" class="memory-list"></div><div class="memory-add-form" id="memory-add-form" hidden><label for="memory-title-input">Title</label><input id="memory-title-input" maxlength="120" placeholder="e.g. Product requirements"><label for="memory-content-input">Context text</label><textarea id="memory-content-input" rows="5" maxlength="1000000" placeholder="Paste reviewed source text or project notes."></textarea><div class="memory-form-actions"><button type="button" class="button button-secondary" id="cancel-memory-add">Cancel</button><button type="button" class="button button-primary" id="confirm-memory-add">Save local context</button></div></div>';
  renderMemoryResults();
}
function renderMemoryResults() {
  const results = searchContext(state.memory, { projectId: projectNow().id, query: memoryQuery, status: memoryStatus, limit: 100 });
  $('#memory-result-count').textContent = results.length + (results.length === 100 ? '+ notes shown · refine your search' : ' note' + (results.length === 1 ? '' : 's') + ' · local lexical search');
  $('#memory-results').innerHTML = results.length ? results.map(({ record: r, reason }) => '<article class="memory-record"><div><span class="memory-status ' + esc(r.status) + '">' + esc(r.status) + '</span><h3>' + esc(r.title) + ' <small>v' + r.version + '</small></h3><p>' + esc(r.content) + '</p><span class="memory-meta">' + esc(reason) + ' · ' + new Date(r.createdAt).toLocaleDateString() + '</span></div><div class="memory-record-actions">' + (r.status === 'confirmed' ? '<button type="button" class="inline-link" data-include-memory-id="' + esc(r.id) + '">Use in current task</button><button type="button" class="inline-link" data-edit-memory-id="' + esc(r.id) + '">Edit as new version</button><button type="button" class="inline-link revoke-memory" data-memory-id="' + esc(r.id) + '">Revoke</button>' : '') + '<button type="button" class="inline-link delete-memory" data-delete-memory-id="' + esc(r.id) + '">Delete stored note</button></div></article>').join('') : '<p class="empty-memory">No notes match in this project.</p>';
}
function renderHistory() {
  const list = $('#history-list'); if (!list) return; const records = [...state.receipts].reverse();
  if (!records.length) { list.className = 'empty-state-card'; list.innerHTML = '<span class="empty-state-icon" aria-hidden="true">↺</span><h2>No compile receipts yet.</h2><p>After a successful compile, its local receipt will be available here.</p><button type="button" class="button button-secondary" data-route="projects">Create a task</button>'; return; }
  list.className = 'history-items';
  list.innerHTML = records.map((x) => '<article class="history-record"><div><span class="memory-status ' + esc(x.invalidated ? 'revoked' : x.receipt.status) + '">' + esc(x.invalidated ? 'Invalidated' : x.receipt.status) + '</span><h2>' + esc(x.title) + '</h2><p>' + esc(x.projectName) + ' · ' + new Date(x.receipt.created_at).toLocaleString() + ' · Rev ' + x.receipt.contract_revision + '</p><p class="history-warning">' + esc(x.invalidated || 'Compile-only · ' + (x.receipt.warnings[0] || '')) + '</p></div><button type="button" class="button button-secondary reopen-receipt" data-receipt-id="' + esc(x.receipt.id) + '">Inspect snapshot</button><button type="button" class="inline-link" data-delete-receipt-id="' + esc(x.receipt.id) + '">Delete snapshot</button></article>').join('');
}
function inspectSnapshot(entry) {
  let dialog = $('#snapshot-dialog');
  if (!dialog) { dialog = document.createElement('dialog'); dialog.id = 'snapshot-dialog'; dialog.className = 'snapshot-dialog'; document.body.append(dialog); }
  dialog.innerHTML = '<div class="snapshot-heading"><div><span class="section-kicker">SAVED SNAPSHOT · REV ' + entry.receipt.contract_revision + '</span><h2>' + esc(entry.title) + '</h2></div><button type="button" class="button button-secondary" id="close-snapshot">Close</button></div><p>' + esc(entry.invalidated || 'Read-only history. Your current task draft is unchanged.') + '</p>' + (!entry.invalidated && entry.prompt ? '<details open><summary>Compiled prompt</summary><pre>' + esc(entry.prompt) + '</pre></details>' : '<p>The saved prompt was removed because its context is no longer authorized.</p>') + '<details><summary>JSON contract</summary><pre>' + esc(JSON.stringify(entry.contract, null, 2)) + '</pre></details><details><summary>Compile receipt</summary><pre>' + esc(JSON.stringify(entry.receipt, null, 2)) + '</pre></details>' + (!entry.invalidated && entry.prompt ? '<button type="button" class="button button-primary" id="export-snapshot">Export snapshot bundle</button>' : '');
  $('#close-snapshot').onclick = () => dialog.close();
  if ($('#export-snapshot')) $('#export-snapshot').onclick = () => download('msc-compile-snapshot.json', JSON.stringify(entry, null, 2), 'application/json');
  dialog.showModal();
}
function renderInspector() {
  const intent = intentNow(); const goal = intent.originalInput.trim();
  const output = compilationUsable(state.latestCompilation) ? state.latestCompilation : null;
  const analysis = analyzeIntent(intent);
  const blocked = analysis.blockers.length > 0;
  const unsavedContext = state.memory.some((r) => r.id === intent.contextMemoryId && intent.selectedContextIds.includes(r.id) && r.content !== intent.contextDraft);
  const needsDetail = analysis.gaps.length > 0;
  const completed = [Boolean(goal), Boolean(intent.deliverable.trim()), Boolean(intent.reviewedProtected)].filter(Boolean).length;
  $('#completion-label').textContent = completed + ' of 3';
  $('.progress-track span').style.width = (completed / 3 * 100) + '%';
  $('.draft-pill').innerHTML = '<span></span>' + (output?.receipt.status === 'compiled' ? 'Compiled' : 'Draft');
  $('.status-card h3').textContent = output ? (output.receipt.status === 'compiled' ? 'Brief compiled' : 'Incomplete draft') : !goal ? 'Ready to shape' : blocked ? 'Needs attention' : unsavedContext ? 'Save context edits' : needsDetail ? 'Clarification pending' : intent.reviewedProtected ? 'Ready to compile' : 'Ready for review';
  $('.status-card p').textContent = output ? 'Copy or export the brief, contract, or receipt below.' : !goal ? 'Start with the outcome. We’ll help surface details that matter.' : blocked ? 'Resolve the listed blockers to compile a complete brief.' : unsavedContext ? 'Save your context changes or restore the saved version.' : needsDetail ? 'Answer or explicitly skip the optional clarification.' : intent.reviewedProtected ? 'Your protected text is reviewed. Compile when you’re ready.' : 'Check the original request and requirements, then confirm your review.';
  $$('.step').forEach((step, index) => { const current = output || intent.reviewedProtected ? 2 : goal && !blocked ? 1 : 0; step.classList.toggle('current-step', index === current); if (index === current) step.setAttribute('aria-current', 'step'); else step.removeAttribute('aria-current'); });
  $('.policy-auto').textContent = intent.mode;
  $('.policy-description').textContent = 'Every policy preserves selected context and protected text. This preview adds a policy instruction; automatic packing is planned.';
}
function renderView() {
  $$('.route-view').forEach((el) => { el.hidden = el.dataset.view !== state.view; });
  $$('[data-route]').forEach((el) => { const active = el.dataset.route === state.view; el.classList.toggle('active', active && el.classList.contains('nav-link')); if (active) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current'); });
  const inspector = $('.inspector'); if (inspector) inspector.hidden = state.view !== 'projects';
}
function renderEditor() {
  const intent = intentNow(); if (!intent) return;
  if (state.latestCompilation?.contract?.id !== intent.id || state.latestCompilation?.contract?.revision !== intent.revision) {
    const saved = state.receipts.find((entry) => entry.receipt.id === intent.receiptId);
    const candidate = saved ? { ...saved, analysis: { blockers: [], gaps: [] }, selected: [] } : null;
    state.latestCompilation = compilationUsable(candidate) ? candidate : null;
  }
  [['#task-title', intent.title], ['#task-goal', intent.originalInput], ['#task-audience', intent.audience], ['#task-deliverable', intent.deliverable], ['#task-context', intent.contextDraft || '']].forEach(([sel, val]) => { const el = $(sel); if (el && document.activeElement !== el) el.value = val; });
  const use = $('#task-use-case'); if (use && document.activeElement !== use) use.value = ({ vibe_coding: 'coding', advanced_research: 'research', data_analytics: 'data' })[intent.useCase] || intent.useCase;
  const constraint = intent.requirements.find((r) => r.field === 'constraints');
  if ($('#task-constraints') && document.activeElement !== $('#task-constraints')) $('#task-constraints').value = constraint?.text || '';
  $('#compile-policy').value = intent.mode; $('#goal-counter').textContent = intent.originalInput.length + ' / 20,000';
  renderProjects(); renderRequirements(); renderGaps(); renderContextSelector(); renderMemory(); renderHistory(); renderInspector(); renderView(); renderOutput();
}
function createTask() {
  const intent = createIntent(projectNow().id); intent.title = 'New task'; intent.titleAuto = true; state.intents.push(intent); state.activeIntentId = intent.id; state.latestCompilation = null; state.view = 'projects'; persist(); renderEditor(); $('#task-goal').focus();
}
function createProjectFlow() {
  let dialog = $('#project-dialog');
  if (!dialog) { dialog = document.createElement('dialog'); dialog.id = 'project-dialog'; dialog.className = 'snapshot-dialog project-dialog'; document.body.append(dialog); }
  dialog.innerHTML = '<form id="new-project-form"><span class="section-kicker">LOCAL WORKSPACE</span><h2>Create a project</h2><p>Give related tasks and context their own space.</p><div class="field-group"><label for="new-project-name">Project name</label><input id="new-project-name" maxlength="100" placeholder="e.g. Product launch" required autofocus></div><div class="memory-form-actions"><button class="button button-secondary" id="cancel-project" type="button">Cancel</button><button class="button button-primary" type="submit">Create project</button></div></form>';
  $('#cancel-project').onclick = () => dialog.close();
  $('#new-project-form').onsubmit = (event) => {
    event.preventDefault(); const name = $('#new-project-name').value.trim(); if (!name) return;
    const project = createProject(name); const intent = createIntent(project.id); intent.title = 'New task'; intent.titleAuto = true;
    state.projects.push(project); state.intents.push(intent); state.activeProjectId = project.id; state.activeIntentId = intent.id; state.latestCompilation = null; state.view = 'projects'; dialog.close(); persist(); renderEditor(); $('#task-goal').focus();
  };
  dialog.showModal();
}
async function saveContextFromTask() {
  const epoch = workspaceEpoch;
  const intent = intentNow(); const content = $('#task-context').value; if (!content.trim()) { toast('Add context text before saving.', 'error'); return; }
  const projectId = intent.projectId; const hash = await sha256(content);
  const current = state.intents.find((i) => i.id === intent.id);
  if (epoch !== workspaceEpoch || replacingWorkspace || current?.revision !== intent.revision || intentNow().id !== intent.id) { toast('The draft changed while saving. Save the current context again.', 'error'); return; }
  const old = state.memory.find((r) => r.id === intent.contextMemoryId);
  if (old?.status === 'confirmed' && old.content === content) {
    if (!intent.selectedContextIds.includes(old.id)) { revise({ selectedContextIds: [...intent.selectedContextIds, old.id] }); renderEditor(); }
    toast('Saved context is included in this task.'); return;
  }
  const record = { id: createId('memory'), version: old ? old.version + 1 : 1, title: (intent.contextTitle || 'Task context').trim(), content, hash, status: 'confirmed', scope: 'project', projectId, source: 'user', createdAt: new Date().toISOString() };
  if (old?.status === 'confirmed') { old.status = 'superseded'; invalidateContext(old, 'Context was superseded; compile a new brief to use the revised note.'); }
  state.memory.push(record);
  const next = reviseIntent(intentNow(), { contextDraft: content, contextMemoryId: record.id, selectedContextIds: [...intentNow().selectedContextIds.filter((id) => id !== old?.id), record.id], reviewedProtected: false });
  state.intents = state.intents.map((i) => i.id === intent.id ? next : i); state.latestCompilation = null; persist(); renderEditor(); toast('Context saved to this project and selected for the task.');
}
async function addMemoryFromView() {
  const epoch = workspaceEpoch;
  const title = $('#memory-title-input').value.trim() || 'Project note'; const content = $('#memory-content-input').value;
  if (!content.trim()) { toast('Add context text before saving.', 'error'); return; }
  const project = { ...projectNow() }; const button = $('#confirm-memory-add'); button.disabled = true;
  try {
    const hash = await sha256(content);
    if (epoch !== workspaceEpoch || replacingWorkspace || !state.projects.some((p) => p.id === project.id)) return;
    state.memory.push({ id: createId('memory'), version: 1, title, content, hash, status: 'confirmed', scope: 'project', projectId: project.id, source: 'user', createdAt: new Date().toISOString() });
    persist(); renderMemory(); renderContextSelector(); toast('Saved context in ' + project.name + '.');
  } catch { toast('Context could not be saved. Try again.', 'error'); }
  finally { button.disabled = false; }
}
async function compile(incomplete = false) {
  if (compiling || replacingWorkspace) return;
  const epoch = workspaceEpoch;
  const intent = intentNow(); const analysis = analyzeIntent(intent);
  if (!intent.originalInput.trim()) { toast('Add a task description before compiling.', 'error'); $('#task-goal').focus(); return; }
  if (analysis.blockers.length && !incomplete) { renderGaps(); toast('Resolve the blocker before compiling.', 'error'); return; }
  if (!incomplete && analysis.gaps.length) { renderGaps(); toast('Answer or skip each optional clarification before compiling.', 'error'); return; }
  if (!incomplete && !intent.reviewedProtected) { toast('Review and confirm the protected text first.', 'error'); $('#reviewed-protected')?.focus(); return; }
  const unsaved = state.memory.find((r) => r.id === intent.contextMemoryId && intent.selectedContextIds.includes(r.id) && r.content !== intent.contextDraft);
  if (unsaved) { toast('Save the edited context or restore its saved version before compiling.', 'error'); $('#task-context').focus(); return; }
  const snapshot = structuredClone({ intent, project: projectNow(), contextRecords: state.memory, incomplete });
  compiling = true; $('#compile-button').disabled = true;
  try {
    const result = await compileIntent(snapshot);
    const promptHash = await sha256(result.prompt);
    if (epoch !== workspaceEpoch || replacingWorkspace || !canCommitCompilation(state, snapshot)) { toast('The draft changed during compilation. Review it and compile again.', 'error'); return; }
    const entry = { receipt: result.receipt, prompt: result.prompt, promptHash, contract: result.contract, title: intent.title || 'Untitled task', projectName: snapshot.project.name };
    const nextIntents = state.intents.map((i) => i.id === intent.id ? { ...i, state: result.receipt.status === 'compiled' ? 'confirmed' : 'draft', receiptId: result.receipt.id } : i);
    await prepareWorkspaceSave({ ...snapshotData(), intents: nextIntents, receipts: [...state.receipts, entry] });
    if (epoch !== workspaceEpoch || replacingWorkspace || !canCommitCompilation(state, snapshot)) { toast('The draft changed during compilation. Review it and compile again.', 'error'); return; }
    state.latestCompilation = result;
    state.intents = state.intents.map((i) => i.id === intent.id ? { ...i, state: result.receipt.status === 'compiled' ? 'confirmed' : 'draft', receiptId: result.receipt.id } : i);
    state.receipts.push(entry);
    persist(); renderOutput(); renderInspector(); renderHistory(); $('#compile-heading')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    toast(incomplete ? 'Incomplete draft prepared with unresolved issues recorded.' : 'Compiled locally. No provider was called.');
  } catch (error) { toast(error.message || 'Compilation failed. Review the draft and try again.', 'error'); }
  finally { compiling = false; $('#compile-button').disabled = false; }
}
function selectedOutput() { return !compilationUsable(state.latestCompilation) ? '' : outputFormat === 'json' ? JSON.stringify(state.latestCompilation.contract, null, 2) : outputFormat === 'receipt' ? JSON.stringify(state.latestCompilation.receipt, null, 2) : state.latestCompilation.prompt; }
function renderOutput() {
  if (!compilationUsable(state.latestCompilation)) state.latestCompilation = null;
  const code = $('#compile-output code') || $('#compile-output'); if (code) code.textContent = state.latestCompilation ? selectedOutput() : 'Your compiled intent will appear here after review.';
  const area = $('#receipt-area');
  if (area && state.latestCompilation) { const r = state.latestCompilation.receipt; area.innerHTML = '<span class="receipt-symbol" aria-hidden="true">◉</span><span>' + esc(r.status) + ' · compile only</span><span class="receipt-separator">•</span><span>Usage unavailable · no tokenizer or provider was used</span><span class="receipt-hash">Contract ' + esc(r.contract_hash.slice(0, 22)) + '…</span>'; }
  else if (area) area.innerHTML = '<span class="receipt-symbol" aria-hidden="true">◉</span><span>Compile only · No model calls or external services</span><span class="receipt-separator">•</span><span>Usage unavailable · no tokenizer or provider connected</span>';
}
function download(name, content, type) { const url = URL.createObjectURL(new Blob([content], { type })); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url); }
function exportWorkspace() {
  try { download('msc-workspace-backup.json', JSON.stringify(createWorkspaceExport(snapshotData())), 'application/json'); }
  catch (error) { toast('Backup could not be exported: ' + error.message, 'error'); }
}
async function previewWorkspaceImport(file) {
  if (!file) return;
  if (file.size > MAX_WORKSPACE_BYTES) { toast('Backups must be 10 MiB or smaller.', 'error'); return; }
  try {
    const incoming = await validateWorkspaceImport(await file.text());
    let dialog = $('#restore-dialog');
    if (!dialog) { dialog = document.createElement('dialog'); dialog.id = 'restore-dialog'; dialog.className = 'snapshot-dialog project-dialog'; document.body.append(dialog); }
    dialog.innerHTML = '<span class="section-kicker">VALIDATED BACKUP</span><h2>Restore workspace</h2><p>This backup contains ' + incoming.projects.length + ' projects, ' + incoming.intents.length + ' tasks, ' + incoming.memory.length + ' notes, and ' + incoming.receipts.length + ' history entries.</p><p>Restoring replaces this browser’s current workspace. Download a backup first if you want to keep it. Restored tasks require a fresh review before compiling.</p><div class="memory-form-actions"><button type="button" class="button button-secondary" id="backup-before-restore">Download current backup</button><button type="button" class="button button-secondary" id="cancel-restore">Cancel</button><button type="button" class="button button-primary" id="confirm-restore">Replace and restore</button></div>';
    $('#backup-before-restore').onclick = exportWorkspace;
    $('#cancel-restore').onclick = () => { if (!replacingWorkspace) dialog.close(); };
    dialog.oncancel = (event) => { if (replacingWorkspace) event.preventDefault(); };
    $('#confirm-restore').onclick = async () => {
      const release = lockWorkspace(dialog); if (!release) return;
      try {
        clearTimeout(saveTimer); pendingSave = false;
        await activeSave.catch(() => {});
        await store.reset(await prepareWorkspaceSave(incoming));
        state = incoming; pendingSave = false; committedSequence = ++saveSequence;
        activeSave = Promise.resolve(); memoryQuery = ''; memoryStatus = 'all';
        dialog.close(); renderEditor(); $('.local-badge').textContent = 'Saved locally';
        toast('Workspace restored. Review each task before compiling.');
      } catch (error) { if (error.code) showStorageIssue(error); toast(error.message || 'Restore failed. Your current workspace was retained.', 'error'); }
      finally { release(); }
    };
    dialog.showModal();
  } catch (error) { toast('Backup was not imported: ' + error.message, 'error'); }
}

function installSettingsControls() {
  const tabs = $('.format-tabs'); const receiptTab = document.createElement('button'); receiptTab.type = 'button'; receiptTab.className = 'format-tab'; receiptTab.dataset.format = 'receipt'; receiptTab.setAttribute('role', 'tab'); receiptTab.setAttribute('aria-selected', 'false'); receiptTab.textContent = 'Receipt'; tabs.append(receiptTab);
  const card = $('.settings-card', $('#settings-view')); if (!card) return;
  const row = document.createElement('div'); row.className = 'settings-row'; row.innerHTML = '<div><strong>Export local data</strong><p>Download projects, context, and receipts as a validated backup format.</p></div><button type="button" class="button button-secondary" id="download-workspace">Export workspace</button>'; card.append(row);
  const restore = document.createElement('div'); restore.className = 'settings-row'; restore.innerHTML = '<div><strong>Restore a backup</strong><p>Validate a JSON backup and preview its contents before replacing this workspace.</p></div><div><input id="workspace-import" type="file" accept="application/json,.json" hidden><button type="button" class="button button-secondary" id="choose-workspace-backup">Choose backup</button></div>'; card.append(restore);
  $('#choose-workspace-backup').onclick = () => $('#workspace-import').click();
  $('#workspace-import').onchange = (event) => { const file = event.target.files[0]; event.target.value = ''; previewWorkspaceImport(file); };
  const clear = document.createElement('div'); clear.className = 'settings-row'; clear.innerHTML = '<div><strong>Clear this browser data</strong><p>Remove local projects, saved context, and compile history from this device.</p></div><button type="button" class="button button-danger" id="clear-workspace">Clear data</button>'; card.append(clear);
  $('#clear-workspace').addEventListener('click', async () => {
    if (!confirm('Clear all MSC Studio data stored in this browser? This cannot be undone. Export a backup first if you want to keep it.')) return;
    if (!store) { toast('Browser storage is unavailable.', 'error'); return; }
    const release = lockWorkspace(); if (!release) return;
    const next = initialState(); next.view = 'settings'; clearTimeout(saveTimer); pendingSave = false;
    try { await activeSave.catch(() => {}); await store.reset(await prepareWorkspaceSave(snapshotData(next))); state = next; pendingSave = false; storageBlocked = false; activeSave = Promise.resolve(); committedSequence = ++saveSequence; $('#storage-banner').hidden = true; renderEditor(); $('.local-badge').textContent = 'Saved locally'; toast('Local workspace cleared.'); }
    catch (error) { showStorageIssue(error); toast('Could not clear stored data. Try again after exporting your edits.', 'error'); }
    finally { release(); }
  });
}

function bindEvents() {
  $('#new-task')?.addEventListener('click', createTask); $('.project-label .icon-button')?.addEventListener('click', createProjectFlow);
  $('#save-draft')?.addEventListener('click', async () => { persist(); try { await flushPersistence(); toast('Draft saved on this device.'); } catch (error) { toast(error.message, 'error'); } }); $('#intent-form')?.addEventListener('submit', (e) => e.preventDefault());
  $('#task-title')?.addEventListener('input', (e) => { revise({ title: e.target.value, titleAuto: false }); renderProjects(); renderInspector(); });
  $('#task-goal')?.addEventListener('input', (e) => {
    const intent = intentNow();
    const autoTitle = intent.titleAuto === true || (intent.titleAuto === undefined && intent.title === 'New task');
    revise({ originalInput: e.target.value, ...(autoTitle ? { title: [...e.target.value.split(/\r?\n/u)[0]].slice(0, 60).join('') || 'New task', titleAuto: true } : {}) });
    if (autoTitle) $('#task-title').value = intentNow().title;
    $('#goal-counter').textContent = e.target.value.length + ' / 20,000';
    renderRequirements(); renderGaps(); renderInspector(); renderProjects();
  });
  $('#task-audience')?.addEventListener('input', (e) => { revise({ audience: e.target.value }); renderGaps(); renderInspector(); });
  $('#task-deliverable')?.addEventListener('input', (e) => { revise({ deliverable: e.target.value }); renderGaps(); renderInspector(); });
  $('#task-context')?.addEventListener('input', (e) => { revise({ contextDraft: e.target.value }); renderContextSelector(); });
  $('#task-constraints')?.addEventListener('input', (e) => { requirementFromConstraint(e.target.value); renderRequirements(); renderGaps(); });
  $('#task-use-case')?.addEventListener('change', (e) => { revise({ useCase: ({ coding: 'vibe_coding', research: 'advanced_research', data: 'data_analytics' })[e.target.value] || e.target.value }); });
  $('#compile-policy')?.addEventListener('change', (e) => { if (['AUTO', 'ECO', 'CTX', 'MAX'].includes(e.target.value)) { revise({ mode: e.target.value }); renderInspector(); } });
  $('#requirements-list')?.addEventListener('input', (e) => { const id = e.target.dataset.textId; if (id) { revise({ requirements: intentNow().requirements.map((r) => r.id === id ? Object.assign({}, r, { text: e.target.value }) : r) }); if (intentNow().requirements.find((r) => r.id === id)?.field === 'constraints') $('#task-constraints').value = e.target.value; $('#requirement-count').textContent = String(1 + intentNow().requirements.filter((r) => r.text.trim()).length); renderGaps(); } });
  $('#requirements-list')?.addEventListener('change', (e) => {
    if (e.target.dataset.kindId) { const id = e.target.dataset.kindId; revise({ requirements: intentNow().requirements.map((r) => r.id === id ? Object.assign({}, r, { kind: e.target.value, protected: e.target.value !== 'should' }) : r) }); renderRequirements(); renderGaps(); }
  });
  $('#requirements-list')?.addEventListener('click', (e) => { const b = e.target.closest('[data-remove-id]'); if (b) { const removed = intentNow().requirements.find((r) => r.id === b.dataset.removeId); revise({ requirements: intentNow().requirements.filter((r) => r.id !== b.dataset.removeId) }); if (removed?.field === 'constraints') $('#task-constraints').value = ''; renderRequirements(); renderGaps(); } });
  $('#clarification-area')?.addEventListener('click', (e) => { if (e.target.closest('#export-incomplete')) { compile(true); return; } const answer = e.target.closest('.answer-gap'); if (answer) { $('#task-' + answer.dataset.gap)?.focus(); return; } const skip = e.target.closest('.skip-gap'); if (skip) { revise({ answeredGaps: Object.assign({}, intentNow().answeredGaps, { [skip.dataset.gap]: true }) }); renderGaps(); toast('Optional detail deferred for this task.'); } });
  $('#compile-button')?.addEventListener('click', () => compile(false));
  $('#memory-view')?.addEventListener('input', (e) => { if (e.target.id === 'memory-search-input') { memoryQuery = e.target.value; renderMemoryResults(); } });
  $('#memory-view')?.addEventListener('change', (e) => { if (e.target.id === 'memory-status-filter') { memoryStatus = e.target.value; renderMemoryResults(); } });
  $('#memory-view')?.addEventListener('click', async (e) => {
    if (e.target.closest('#memory-add-context')) { $('#memory-add-form').hidden = false; $('#memory-title-input').focus(); return; }
    if (e.target.closest('#cancel-memory-add')) { $('#memory-add-form').hidden = true; return; }
    if (e.target.closest('#confirm-memory-add')) { await addMemoryFromView(); return; }
    const include = e.target.closest('[data-include-memory-id], [data-edit-memory-id]');
    if (include) {
      const record = state.memory.find((r) => r.id === (include.dataset.includeMemoryId || include.dataset.editMemoryId) && r.projectId === projectNow().id && r.status === 'confirmed');
      if (!record) return;
      const intent = intentNow();
      revise({ selectedContextIds: [...new Set([...intent.selectedContextIds, record.id])], ...(include.dataset.editMemoryId ? { contextMemoryId: record.id, contextDraft: record.content, contextTitle: record.title } : {}) });
      state.view = 'projects'; persist(); renderEditor(); if (include.dataset.editMemoryId) $('#task-context').focus(); toast(include.dataset.editMemoryId ? 'Edit the note, then save a new version.' : 'Note included. Review the updated task before compiling.'); return;
    }
    const remove = e.target.closest('[data-delete-memory-id]');
    if (remove) {
      const record = state.memory.find((r) => r.id === remove.dataset.deleteMemoryId);
      if (!record || !confirm('Delete “' + record.title + '” from this browser? Dependent compiled prompts will also be removed. This cannot be undone.')) return;
      invalidateContext(record, 'Saved context was deleted; this snapshot is invalidated.', true); state.memory = state.memory.filter((r) => r.id !== record.id); persist(); renderEditor(); toast('Stored note and dependent compiled prompts deleted.'); return;
    }
    const b = e.target.closest('[data-memory-id]'); if (b) {
      const record = state.memory.find((r) => r.id === b.dataset.memoryId);
      if (!record || !confirm('Revoke “' + record.title + '” and invalidate compiled prompts that include it? The stored note remains available for inspection or deletion.')) return;
      record.status = 'revoked'; invalidateContext(record, 'Context was revoked; this saved prompt is no longer available.'); persist(); renderEditor(); toast('Context revoked; dependent prompts invalidated.');
    }
  });
  $('#history-list')?.addEventListener('click', (e) => {
    const remove = e.target.closest('[data-delete-receipt-id]');
    if (remove) {
      const id = remove.dataset.deleteReceiptId;
      if (!state.receipts.some((x) => x.receipt.id === id) || !confirm('Delete this saved compile snapshot? The task draft and project notes will remain.')) return;
      state.receipts = state.receipts.filter((x) => x.receipt.id !== id);
      state.intents = state.intents.map((i) => i.receiptId === id ? { ...i, receiptId: null, state: 'draft' } : i);
      if (state.latestCompilation?.receipt.id === id) state.latestCompilation = null;
      persist(); renderHistory(); renderOutput(); renderInspector(); toast('Saved snapshot deleted.'); return;
    }
    const button = e.target.closest('[data-receipt-id]');
    if (button) { const entry = state.receipts.find((x) => x.receipt.id === button.dataset.receiptId); if (entry) inspectSnapshot(entry); }
  });
  $('#copy-button')?.addEventListener('click', async () => { const text = selectedOutput(); if (!text) { toast('Compile a brief first.', 'error'); return; } try { await navigator.clipboard.writeText(text); toast('Copied to clipboard.'); } catch { const t = document.createElement('textarea'); t.value = text; document.body.append(t); t.select(); const copied = document.execCommand('copy'); t.remove(); toast(copied ? 'Copied to clipboard.' : 'Clipboard unavailable. Use Export to save this output.', copied ? 'success' : 'error'); } });
  $('#download-button')?.addEventListener('click', () => { const text = selectedOutput(); if (!text) { toast('Compile a brief first.', 'error'); return; } const json = outputFormat !== 'prompt'; download(outputFormat === 'receipt' ? 'msc-compile-receipt.json' : json ? 'msc-intent-contract.json' : 'msc-compiled-prompt.md', text, json ? 'application/json' : 'text/markdown'); });
  $$('.format-tab').forEach((tab) => tab.addEventListener('click', () => { outputFormat = tab.dataset.format; $$('.format-tab').forEach((x) => { x.classList.toggle('active', x === tab); x.setAttribute('aria-selected', String(x === tab)); }); renderOutput(); }));
  document.body.addEventListener('click', (e) => {
    const route = e.target.closest('[data-route]'); if (route) { state.view = route.dataset.route; persist(); renderView(); if (state.view === 'memory') renderMemory(); if (state.view === 'history') renderHistory(); return; }
    if (e.target.closest('#add-requirement')) { revise({ requirements: [...intentNow().requirements, { id: createId('R'), kind: 'must', protected: true, text: '' }] }); renderRequirements(); renderGaps(); $$('#requirements-list textarea[data-text-id]').at(-1)?.focus(); return; }
    if (e.target.closest('#save-context')) { saveContextFromTask().catch(() => toast('Context could not be saved. Try again.', 'error')); return; }
    if (e.target.closest('#discard-context-edits')) { const record = state.memory.find((r) => r.id === intentNow().contextMemoryId && intentNow().selectedContextIds.includes(r.id)); if (record) { revise({ contextDraft: record.content }); $('#task-context').value = record.content; renderContextSelector(); } return; }
    const removeContext = e.target.closest('[data-remove-context-id]'); if (removeContext) { revise({ selectedContextIds: intentNow().selectedContextIds.filter((id) => id !== removeContext.dataset.removeContextId) }); renderContextSelector(); toast('Note removed from this task.'); return; }
    if (e.target.closest('#download-workspace') || e.target.closest('#export-unsaved')) { exportWorkspace(); return; }
    if (e.target.closest('#reload-saved')) { if (confirm('Reload the saved workspace? Export any unsaved edits first. Edits that have not been saved will be discarded.')) { committedSequence = saveSequence; location.reload(); } return; }
    const p = e.target.closest('[data-project-id]'); if (p) { state.activeProjectId = p.dataset.projectId; const next = [...state.intents].reverse().find((i) => i.projectId === state.activeProjectId); if (next) state.activeIntentId = next.id; else { const i = createIntent(state.activeProjectId); state.intents.push(i); state.activeIntentId = i.id; } state.latestCompilation = null; persist(); renderEditor(); return; }
    const task = e.target.closest('[data-intent-id]'); if (task) { state.activeIntentId = task.dataset.intentId; state.latestCompilation = null; persist(); renderEditor(); }
  });
  document.body.addEventListener('change', (e) => {
    if (e.target.id === 'reviewed-protected') { const i = intentNow(); if (!e.target.checked) revise({}); else { state.intents = state.intents.map((x) => x.id === i.id ? { ...i, reviewedProtected: true } : x); persist(); renderInspector(); } }
    if (e.target.id === 'context-select') { const record = state.memory.find((r) => r.id === e.target.value && r.projectId === projectNow().id && r.status === 'confirmed'); if (record) { revise({ selectedContextIds: [...new Set([...intentNow().selectedContextIds, record.id])] }); renderContextSelector(); } }
  });
}
async function boot() {
  const shell = $('.app-shell'); shell.inert = true; shell.setAttribute('aria-busy', 'true');
  const banner = document.createElement('div'); banner.id = 'storage-banner'; banner.className = 'storage-banner'; banner.setAttribute('role', 'status'); banner.textContent = 'Opening your saved workspace…'; $('.topbar').after(banner);
  let startupError;
  try {
    store = await openWorkspaceStore({ legacyKey: STORAGE_KEY });
    const saved = await store.load();
    if (saved !== null) state = await validateWorkspaceImport(saved, { resetReview: false });
  } catch (error) { startupError = error; storageBlocked = true; }
  installSettingsControls(); bindEvents(); renderEditor(); renderOutput();
  const storageLabel = $('#storage-kind'); if (storageLabel) storageLabel.textContent = store?.kind === 'indexeddb' ? 'IndexedDB · transactional' : store?.kind === 'localstorage' ? 'Local storage fallback' : 'Session only';
  shell.inert = false; shell.removeAttribute('aria-busy');
  if (startupError) showStorageIssue(startupError); else { banner.hidden = true; persist(); }
  window.addEventListener('beforeunload', (event) => {
    if (saveSequence > committedSequence) { flushPersistence().catch(() => {}); event.preventDefault(); event.returnValue = ''; }
  });
}
boot().catch((error) => { $('.app-shell').inert = false; showStorageIssue(error); });
