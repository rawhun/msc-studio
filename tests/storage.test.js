import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspaceStore, openWorkspaceStore, StorageConflictError, StorageCorruptionError, StorageUnavailableError } from '../src/storage.js';

const KEY = 'msc-studio.workspace.v1';
const clone = (value) => structuredClone(value);
const snapshot = (title) => ({ version: 1, projects: [{ id: 'one', name: title }], intents: [], memory: [], receipts: [] });
function memoryStorage(raw = null) {
  const values = new Map(raw === null ? [] : [[KEY, raw]]);
  return {
    values, removed: [], failWrite: false, failRemove: false,
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { if (this.failWrite) throw new Error('Quota exceeded'); values.set(key, String(value)); },
    removeItem(key) { if (this.failRemove) throw new Error('Access denied'); this.removed.push(key); values.delete(key); }
  };
}
function atomicAdapter(envelope) {
  const backend = { envelope: clone(envelope), writes: [], resets: 0, closed: 0, failWrite: false, beforeWrite: null };
  const adapter = {
    kind: 'indexeddb',
    async read() { return clone(backend.envelope); },
    async compareAndSwap(expected, value) {
      await backend.beforeWrite?.();
      if (backend.failWrite) { backend.failWrite = false; throw new Error('Transaction failed'); }
      const generation = backend.envelope?.generation ?? 0;
      if (!Number.isSafeInteger(generation) || generation < 0) throw new StorageCorruptionError();
      if (generation !== expected) throw new StorageConflictError();
      backend.envelope = { generation: generation + 1, snapshot: clone(value) };
      backend.writes.push(clone(backend.envelope));
      return generation + 1;
    },
    async reset(value) {
      backend.resets += 1;
      const generation = Number.isSafeInteger(backend.envelope?.generation) && backend.envelope.generation > 0 ? backend.envelope.generation : 0;
      backend.envelope = { generation: generation + 1, snapshot: clone(value) };
      return generation + 1;
    },
    close() { backend.closed += 1; }
  };
  return { backend, adapter };
}
function deferred() {
  let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve };
}

// A small event-driven IndexedDB boundary fake. It serializes transactions and
// publishes writes only at completion, so the production adapter is exercised.
function indexedDBBoundary(envelope) {
  const backend = { envelope: clone(envelope), tail: Promise.resolve(), stores: new Set(), opens: [], transactions: [], failCommit: false, closes: 0 };
  const indexedDB = {
    open(name, version) {
      const request = {}; backend.opens.push({ name, version });
      queueMicrotask(() => {
        let closed = false;
        const db = {
          objectStoreNames: { contains: (name) => backend.stores.has(name) },
          createObjectStore(name) { backend.stores.add(name); },
          close() { closed = true; backend.closes += 1; },
          transaction(name, mode) {
            assert.equal(name, 'workspaces'); if (closed) throw new Error('Database closed');
            backend.transactions.push(mode);
            let aborted = false; let put;
            const tx = {
              abort() { aborted = true; },
              objectStore() { return {
                get(key) {
                  assert.equal(key, 'workspace'); const get = {};
                  backend.tail = backend.tail.then(() => {
                    get.result = clone(backend.envelope); get.onsuccess?.();
                    if (!aborted && put && backend.failCommit) { backend.failCommit = false; aborted = true; tx.error = new Error('Commit failed'); }
                    if (aborted) tx.onabort?.();
                    else { if (put) backend.envelope = put; tx.oncomplete?.(); }
                  });
                  return get;
                },
                put(value, key) { assert.equal(key, 'workspace'); assert.equal(mode, 'readwrite'); put = clone(value); return {}; }
              }; }
            };
            return tx;
          }
        };
        request.result = db;
        if (!backend.stores.size) request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    }
  };
  return { indexedDB, backend };
}

test('unavailable IndexedDB selects localStorage and captures snapshots before queued writes', async () => {
  const storage = memoryStorage();
  const store = await openWorkspaceStore({ indexedDB: null, legacyStorage: storage });
  assert.equal(store.kind, 'localstorage'); assert.equal(await store.load(), null);
  const value = snapshot('Captured'); const saved = store.save(value); value.projects[0].name = 'Later edit';
  await saved; assert.equal((await store.load()).projects[0].name, 'Captured');
  const loaded = await store.load(); loaded.projects[0].name = 'Caller edit';
  assert.equal((await store.load()).projects[0].name, 'Captured'); await store.close();
  await assert.rejects(store.save(value), StorageUnavailableError);
});

test('only IndexedDB opening failures select the localStorage fallback', async () => {
  const storage = memoryStorage(JSON.stringify(snapshot('Legacy')));
  const store = await openWorkspaceStore({ indexedDB: { open() { throw new Error('Opening denied'); } }, legacyStorage: storage });
  assert.equal(store.kind, 'localstorage'); assert.deepEqual(await store.load(), snapshot('Legacy'));
  await assert.rejects(openWorkspaceStore({ indexedDB: null, legacyStorage: null }), StorageUnavailableError);
});

test('legacy migration retains the old key until a successful IndexedDB commit', async () => {
  const legacy = memoryStorage(JSON.stringify(snapshot('Legacy')));
  const { backend, adapter } = atomicAdapter(); const store = createWorkspaceStore(adapter, { legacyStorage: legacy });
  assert.deepEqual(await store.load(), snapshot('Legacy')); assert.ok(legacy.getItem(KEY));
  backend.failWrite = true; await assert.rejects(store.save(snapshot('Edited')), /Transaction failed/u);
  assert.equal(backend.envelope, undefined); assert.ok(legacy.getItem(KEY));
  await store.save(snapshot('Edited'));
  assert.deepEqual(backend.envelope, { generation: 1, snapshot: snapshot('Edited') });
  assert.equal(legacy.getItem(KEY), null); assert.deepEqual(legacy.removed, [KEY]);
});

test('migration never removes a legacy key changed by another writer', async () => {
  const legacy = memoryStorage(JSON.stringify(snapshot('Original')));
  const { adapter, backend } = atomicAdapter(); const store = createWorkspaceStore(adapter, { legacyStorage: legacy });
  await store.load(); const external = JSON.stringify(snapshot('External')); legacy.setItem(KEY, external);
  await store.save(snapshot('Migrated'));
  assert.equal(legacy.getItem(KEY), external); assert.deepEqual(backend.envelope.snapshot, snapshot('Migrated'));
});

test('post-commit cleanup failure retains legacy without reporting a failed committed save', async () => {
  const legacy = memoryStorage(JSON.stringify(snapshot('Legacy'))); legacy.failRemove = true;
  const { adapter, backend } = atomicAdapter(); const store = createWorkspaceStore(adapter, { legacyStorage: legacy });
  await store.save(snapshot('New'));
  assert.equal(backend.envelope.generation, 1); assert.ok(legacy.getItem(KEY));
});

test('corrupt legacy JSON blocks load and normal save without discarding bytes; only reset recovers', async () => {
  const raw = '{ unrecoverable JSON'; const legacy = memoryStorage(raw);
  const { adapter, backend } = atomicAdapter(); const store = createWorkspaceStore(adapter, { legacyStorage: legacy });
  await assert.rejects(store.load(), (error) => error instanceof StorageCorruptionError && error.code === 'E_STORAGE_CORRUPT');
  await assert.rejects(store.save(snapshot('Must not overwrite')), StorageCorruptionError);
  assert.equal(backend.envelope, undefined); assert.equal(backend.resets, 0); assert.equal(legacy.getItem(KEY), raw);
  await store.reset(snapshot('Confirmed reset'));
  assert.deepEqual(await store.load(), snapshot('Confirmed reset')); assert.equal(backend.resets, 1); assert.equal(legacy.getItem(KEY), null);
});

test('legacy JSON primitives, null and arrays are corruption in either backend, never a missing workspace', async () => {
  for (const value of [null, false, true, 0, 12, '', 'text', [], [{}]]) {
    const raw = JSON.stringify(value);
    for (const kind of ['indexeddb', 'localstorage']) {
      const legacy = memoryStorage(raw); const { adapter, backend } = atomicAdapter();
      const store = kind === 'indexeddb' ? createWorkspaceStore(adapter, { legacyStorage: legacy }) : await openWorkspaceStore({ indexedDB: null, legacyStorage: legacy });
      await assert.rejects(store.load(), (error) => error.code === 'E_STORAGE_CORRUPT');
      await assert.rejects(store.save(snapshot('Cannot replace')), StorageCorruptionError);
      assert.equal(legacy.getItem(KEY), raw); assert.equal(backend.envelope, undefined);
      await store.reset(snapshot('Explicit recovery'));
      assert.deepEqual(await store.load(), snapshot('Explicit recovery'));
    }
  }
});

test('only absent storage returns null; stored null envelopes and nonobject snapshots fail closed', async () => {
  const { indexedDB, backend } = indexedDBBoundary(); const legacy = memoryStorage();
  const store = await openWorkspaceStore({ indexedDB, legacyStorage: legacy });
  assert.equal(await store.load(), null);
  for (const envelope of [null, false, 0, '', [], ...[null, undefined, false, 0, '', 'text', []].map((value) => ({ generation: 1, snapshot: value }))]) {
    backend.envelope = clone(envelope);
    await assert.rejects(store.load(), (error) => error.code === 'E_STORAGE_CORRUPT');
    await assert.rejects(store.save(snapshot('Cannot replace')), StorageCorruptionError);
    assert.deepEqual(backend.envelope, envelope); assert.deepEqual(legacy.removed, []);
  }
  await store.reset(snapshot('Explicit recovery')); assert.deepEqual(await store.load(), snapshot('Explicit recovery'));
});

test('existing IndexedDB is authoritative and malformed envelopes fail closed', async () => {
  const legacy = memoryStorage('{ broken legacy');
  const { adapter, backend } = atomicAdapter({ generation: 4, snapshot: snapshot('Database') });
  const store = createWorkspaceStore(adapter, { legacyStorage: legacy });
  assert.deepEqual(await store.load(), snapshot('Database')); await store.save(snapshot('Updated'));
  assert.equal(backend.envelope.generation, 5); assert.equal(legacy.getItem(KEY), '{ broken legacy');
  for (const corrupt of [{ generation: -1, snapshot: {} }, { generation: '5', snapshot: {} }, { generation: 1 }, { generation: 1, snapshot: undefined }]) {
    backend.envelope = corrupt; await assert.rejects(store.load(), StorageCorruptionError);
    await assert.rejects(store.save(snapshot('Cannot replace corruption')), StorageCorruptionError);
    assert.deepEqual(backend.envelope, corrupt);
  }
  assert.equal(backend.resets, 0);
});

test('queued saves are serialized and each uses its immutable invocation snapshot', async () => {
  const gate = deferred(); const started = deferred(); const { adapter, backend } = atomicAdapter();
  backend.beforeWrite = async () => { started.resolve(); await gate.promise; };
  const store = createWorkspaceStore(adapter); const one = snapshot('First'); const two = snapshot('Second');
  const first = store.save(one); await started.promise; const second = store.save(two);
  one.projects[0].name = 'Mutated first'; two.projects[0].name = 'Mutated second';
  assert.equal(backend.writes.length, 0); gate.resolve(); await Promise.all([first, second]);
  assert.deepEqual(backend.writes.map((entry) => [entry.generation, entry.snapshot.projects[0].name]), [[1, 'First'], [2, 'Second']]);
});

test('concurrent generation changes never overwrite and require an explicit reload', async () => {
  const { adapter, backend } = atomicAdapter({ generation: 1, snapshot: snapshot('Initial') });
  const first = createWorkspaceStore(adapter); const second = createWorkspaceStore(adapter);
  await Promise.all([first.load(), second.load()]); await first.save(snapshot('Other tab'));
  await assert.rejects(second.save(snapshot('Stale')), (error) => error instanceof StorageConflictError && error.code === 'E_STORAGE_CONFLICT');
  await assert.rejects(second.save(snapshot('Still stale')), StorageConflictError);
  assert.equal(backend.envelope.generation, 2); assert.deepEqual(backend.envelope.snapshot, snapshot('Other tab'));
  assert.deepEqual(await second.load(), snapshot('Other tab')); await second.save(snapshot('Reloaded edit'));
  assert.equal(backend.envelope.generation, 3);
});

test('a failed queued save does not advance the generation or poison later writes', async () => {
  const { adapter, backend } = atomicAdapter(); const store = createWorkspaceStore(adapter);
  backend.failWrite = true; const first = store.save(snapshot('Fails')); const second = store.save(snapshot('Succeeds'));
  await assert.rejects(first, /Transaction failed/u); await second;
  assert.deepEqual(backend.envelope, { generation: 1, snapshot: snapshot('Succeeds') }); assert.equal(backend.resets, 0);
});

test('confirmed reset bypasses stale generations and advances the current generation', async () => {
  const { adapter, backend } = atomicAdapter({ generation: 7, snapshot: snapshot('Initial') }); const store = createWorkspaceStore(adapter);
  await store.load(); backend.envelope = { generation: 9, snapshot: snapshot('External') };
  await assert.rejects(store.save(snapshot('Stale')), StorageConflictError);
  await store.reset(snapshot('Cleared'));
  assert.equal(backend.envelope.generation, 10); await store.save(snapshot('After reset'));
  assert.equal(backend.envelope.generation, 11); assert.equal(backend.resets, 1);
});

test('localStorage fallback detects exact raw changes and retains data on quota or JSON failure', async () => {
  const storage = memoryStorage('{ "version": 1 }'); const store = await openWorkspaceStore({ indexedDB: null, legacyStorage: storage });
  await store.load(); storage.setItem(KEY, '{"version":1}');
  await assert.rejects(store.save(snapshot('Stale')), StorageConflictError);
  assert.equal(storage.getItem(KEY), '{"version":1}');
  await store.load(); storage.failWrite = true; await assert.rejects(store.save(snapshot('Quota')), /Quota/u);
  assert.equal(storage.getItem(KEY), '{"version":1}'); storage.failWrite = false; await store.save(snapshot('Retry'));
  storage.setItem(KEY, '{ invalid'); await assert.rejects(store.load(), StorageCorruptionError);
  await assert.rejects(store.save(snapshot('Cannot discard')), StorageCorruptionError);
  assert.equal(storage.getItem(KEY), '{ invalid'); await store.reset(snapshot('Explicit clear'));
  assert.deepEqual(await store.load(), snapshot('Explicit clear'));
});

test('close drains accepted operations, closes once, and rejects new work', async () => {
  const gate = deferred(); const started = deferred(); const { adapter, backend } = atomicAdapter();
  backend.beforeWrite = async () => { started.resolve(); await gate.promise; };
  const store = createWorkspaceStore(adapter); const first = store.save(snapshot('One')); await started.promise;
  const second = store.save(snapshot('Two')); const closing = store.close(); assert.equal(store.close(), closing);
  await assert.rejects(store.load(), StorageUnavailableError); await assert.rejects(store.reset(snapshot('Rejected')), StorageUnavailableError);
  assert.equal(backend.closed, 0); gate.resolve(); await Promise.all([first, second, closing]);
  assert.equal(backend.closed, 1); assert.equal(backend.envelope.snapshot.projects[0].name, 'Two');
});

test('unsupported snapshot data is rejected before any adapter writes or reset', async () => {
  const { adapter, backend } = atomicAdapter(); const store = createWorkspaceStore(adapter); const cycle = {}; cycle.self = cycle;
  for (const value of [null, false, 0, '', 'text', [], Object.setPrototypeOf([], Object.prototype), new Date(), undefined, { bad: undefined }, { bad: NaN }, { bad() {} }, cycle, { when: new Date() }, [, 1]]) {
    await assert.rejects(store.save(value), TypeError); await assert.rejects(store.reset(value), TypeError);
  }
  assert.equal(backend.writes.length, 0); assert.equal(backend.resets, 0); assert.equal(backend.envelope, undefined);
});

test('plain object snapshots support nested JSON values without doing domain validation', async () => {
  const { adapter } = atomicAdapter(); const store = createWorkspaceStore(adapter);
  const value = Object.assign(Object.create(null), { arbitrary: [null, false, 0, '', { nested: true }] });
  await store.save(value); assert.deepEqual(await store.load(), { arbitrary: [null, false, 0, '', { nested: true }] });
  await store.reset({}); assert.deepEqual(await store.load(), {});
});

test('production IndexedDB adapter uses one atomic transaction for generation CAS and explicit reset', async () => {
  const { indexedDB, backend } = indexedDBBoundary(); const legacy = memoryStorage();
  const one = await openWorkspaceStore({ indexedDB, legacyStorage: legacy }); const two = await openWorkspaceStore({ indexedDB, legacyStorage: legacy });
  assert.equal(one.kind, 'indexeddb'); assert.deepEqual(backend.opens, [{ name: 'msc-studio', version: 1 }, { name: 'msc-studio', version: 1 }]);
  await Promise.all([one.load(), two.load()]);
  const outcomes = await Promise.allSettled([one.save(snapshot('First')), two.save(snapshot('Second'))]);
  assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1);
  assert.equal(outcomes.find((outcome) => outcome.status === 'rejected').reason.code, 'E_STORAGE_CONFLICT');
  assert.equal(backend.envelope.generation, 1); assert.equal(backend.envelope.snapshot.projects[0].name, 'First');
  await two.reset(snapshot('Confirmed')); assert.equal(backend.envelope.generation, 2);
  await assert.rejects(one.save(snapshot('Stale')), StorageConflictError);
  backend.envelope = { broken: true }; await assert.rejects(one.load(), StorageCorruptionError);
  await one.reset(snapshot('Recovered')); assert.equal(backend.envelope.generation, 1);
  assert.ok(backend.transactions.includes('readwrite')); await Promise.all([one.close(), two.close()]); assert.equal(backend.closes, 2);
});

test('production IndexedDB adapter waits for commit and never falls back after transaction failure', async () => {
  const { indexedDB, backend } = indexedDBBoundary(); const raw = JSON.stringify(snapshot('Legacy')); const legacy = memoryStorage(raw);
  const store = await openWorkspaceStore({ indexedDB, legacyStorage: legacy }); await store.load(); backend.failCommit = true;
  await assert.rejects(store.save(snapshot('Failed')), /Commit failed/u);
  assert.equal(store.kind, 'indexeddb'); assert.equal(backend.envelope, undefined); assert.equal(legacy.getItem(KEY), raw);
  await store.save(snapshot('Retried')); assert.equal(backend.envelope.generation, 1); assert.equal(legacy.getItem(KEY), null);
});
