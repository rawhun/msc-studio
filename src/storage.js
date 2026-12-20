const STORE_NAME = 'workspaces';
const WORKSPACE_KEY = 'workspace';
const DEFAULT_LEGACY_KEY = 'msc-studio.workspace.v1';
const plainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));

export class StorageConflictError extends Error {
  constructor(message = 'This workspace changed in another tab. Reload it before saving again.') {
    super(message); this.name = 'StorageConflictError'; this.code = 'E_STORAGE_CONFLICT';
  }
}

export class StorageCorruptionError extends Error {
  constructor(message = 'Stored workspace data could not be read. It has been retained for recovery.', options) {
    super(message, options); this.name = 'StorageCorruptionError'; this.code = 'E_STORAGE_CORRUPT';
  }
}

export class StorageUnavailableError extends Error {
  constructor(message = 'Browser storage is unavailable.', options) {
    super(message, options); this.name = 'StorageUnavailableError'; this.code = 'E_STORAGE_UNAVAILABLE';
  }
}

// Capture at save() invocation, before a queued operation can observe later edits.
// Workspaces are JSON data in both backends; reject values JSON would silently lose.
function capture(value, ancestors = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'object' || ancestors.has(value)) throw new TypeError('Workspace snapshots must contain only finite, acyclic JSON data.');
  const array = Array.isArray(value);
  if (!array && ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new TypeError('Workspace snapshots must contain plain JSON objects.');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors).filter((key) => !(array && key === 'length'));
  if (keys.some((key) => typeof key !== 'string' || !descriptors[key].enumerable || !Object.hasOwn(descriptors[key], 'value'))) throw new TypeError('Workspace snapshots cannot contain symbols, accessors, or hidden properties.');
  if (array && (keys.length !== value.length || keys.some((key, index) => key !== String(index)))) throw new TypeError('Workspace snapshots cannot contain sparse arrays or array properties.');
  ancestors.add(value);
  const result = array ? [] : {};
  for (const key of keys) Object.defineProperty(result, key, { value: capture(descriptors[key].value, ancestors), enumerable: true, writable: true, configurable: true });
  ancestors.delete(value);
  return result;
}

function captureSnapshot(value) {
  if (!plainObject(value)) throw new TypeError('A workspace snapshot must be a plain JSON object.');
  return capture(value);
}

function parseLegacy(raw) {
  if (raw === null) return null;
  let snapshot;
  try { snapshot = JSON.parse(raw); }
  catch (cause) { throw new StorageCorruptionError('The previous workspace contains invalid JSON. It has been retained for recovery.', { cause }); }
  if (!plainObject(snapshot)) throw new StorageCorruptionError('The previous workspace is not a workspace object. It has been retained for recovery.');
  return snapshot;
}

function envelopeGeneration(envelope) {
  if (envelope === undefined) return 0;
  if (!plainObject(envelope) || !Number.isSafeInteger(envelope.generation) || envelope.generation < 1 || !Object.hasOwn(envelope, 'snapshot') || !plainObject(envelope.snapshot)) throw new StorageCorruptionError('The stored workspace envelope is invalid. It has been retained for recovery.');
  return envelope.generation;
}

function nextGeneration(generation) {
  if (!Number.isSafeInteger(generation) || generation < 0 || generation >= Number.MAX_SAFE_INTEGER) throw new StorageCorruptionError('The workspace storage generation cannot be advanced safely.');
  return generation + 1;
}

/**
 * Coordinate an atomic adapter. read() returns an envelope or undefined; CAS and reset
 * return the committed generation. Only an explicit reset may replace corruption.
 */
export function createWorkspaceStore(adapter, { legacyStorage, legacyKey = DEFAULT_LEGACY_KEY } = {}) {
  if (!adapter || !['indexeddb', 'localstorage'].includes(adapter.kind) || typeof adapter.read !== 'function' || typeof adapter.compareAndSwap !== 'function' || typeof adapter.reset !== 'function') throw new TypeError('A workspace storage adapter is required.');
  let generation = 0;
  let initialized = false;
  let pendingLegacy = null;
  let queue = Promise.resolve();
  let closing = false;
  let closePromise;

  function enqueue(operation) {
    if (closing) return Promise.reject(new StorageUnavailableError('This workspace store is closed.'));
    const result = queue.then(operation);
    queue = result.catch(() => {});
    return result;
  }

  async function read() {
    // A failed reload must not leave an older successful observation authorized
    // for another save. A subsequent save has to read successfully again.
    initialized = false;
    const envelope = await adapter.read();
    const observed = envelopeGeneration(envelope);
    let snapshot = null;
    if (observed) {
      try { snapshot = captureSnapshot(envelope.snapshot); }
      catch (cause) { throw new StorageCorruptionError('The stored workspace snapshot is invalid. It has been retained for recovery.', { cause }); }
    }
    let legacy = null;
    if (!observed && adapter.kind === 'indexeddb' && legacyStorage) {
      const raw = legacyStorage.getItem(legacyKey);
      snapshot = parseLegacy(raw);
      if (raw !== null) legacy = { raw };
    }
    generation = observed; initialized = true; pendingLegacy = legacy;
    return snapshot;
  }

  // Cleanup runs only after a committed IndexedDB write. A changed or inaccessible
  // legacy copy is retained; a cleanup failure cannot undo the successful commit.
  function cleanLegacy(force = false) {
    if (adapter.kind !== 'indexeddb' || !legacyStorage || (!force && !pendingLegacy)) return;
    const pending = pendingLegacy; pendingLegacy = null;
    try {
      if (force || legacyStorage.getItem(legacyKey) === pending.raw) legacyStorage.removeItem(legacyKey);
    } catch { /* Retain the legacy copy when browser access or cleanup fails. */ }
  }

  function write(snapshot, reset) {
    let captured;
    try { captured = captureSnapshot(snapshot); } catch (error) { return Promise.reject(error); }
    return enqueue(async () => {
      if (!reset && !initialized) await read();
      const committed = reset ? await adapter.reset(captured) : await adapter.compareAndSwap(generation, captured);
      if (!Number.isSafeInteger(committed) || committed < 1) throw new StorageCorruptionError('The storage adapter returned an invalid committed generation.');
      generation = committed; initialized = true;
      cleanLegacy(reset);
    });
  }

  return {
    kind: adapter.kind,
    load: () => enqueue(read),
    save: (snapshot) => write(snapshot, false),
    reset: (snapshot) => write(snapshot, true),
    close() {
      if (!closePromise) { closing = true; closePromise = queue.then(() => adapter.close?.()); }
      return closePromise;
    }
  };
}

function localStorageAdapter(storage, key) {
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') throw new StorageUnavailableError('IndexedDB and local browser storage are unavailable.');
  let observedRaw;
  let generation = 0;
  function replace(snapshot) {
    const raw = JSON.stringify(snapshot);
    const next = nextGeneration(generation);
    storage.setItem(key, raw);
    observedRaw = raw; generation = next;
    return generation;
  }
  return {
    kind: 'localstorage',
    async read() {
      const raw = storage.getItem(key);
      const snapshot = parseLegacy(raw);
      observedRaw = raw; generation = raw === null ? 0 : 1;
      return raw === null ? undefined : { generation, snapshot };
    },
    async compareAndSwap(expected, snapshot) {
      // localStorage has no transactional CAS. This detects changes observed before
      // setItem; simultaneous cross-tab writes retain a small unavoidable race.
      if (expected !== generation || storage.getItem(key) !== observedRaw) throw new StorageConflictError();
      return replace(snapshot);
    },
    async reset(snapshot) { return replace(snapshot); },
    close() {}
  };
}

function idbAdapter(db) {
  function transaction(mode, update) {
    return new Promise((resolve, reject) => {
      let tx;
      let result;
      let failure;
      try { tx = db.transaction(STORE_NAME, mode); } catch (error) { reject(error); return; }
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(failure || tx.error || new StorageUnavailableError('The workspace storage transaction was aborted.'));
      tx.onerror = () => { failure ||= tx.error; };
      let request;
      try { request = tx.objectStore(STORE_NAME).get(WORKSPACE_KEY); } catch (error) { failure = error; tx.abort(); return; }
      request.onsuccess = () => {
        try {
          if (mode === 'readonly') { result = request.result; return; }
          const envelope = update(request.result);
          result = envelope.generation;
          tx.objectStore(STORE_NAME).put(envelope, WORKSPACE_KEY);
        } catch (error) { failure = error; tx.abort(); }
      };
    });
  }
  return {
    kind: 'indexeddb',
    read: () => transaction('readonly'),
    compareAndSwap: (expected, snapshot) => transaction('readwrite', (current) => {
      const observed = envelopeGeneration(current);
      if (observed !== expected) throw new StorageConflictError();
      return { generation: nextGeneration(observed), snapshot };
    }),
    reset: (snapshot) => transaction('readwrite', (current) => {
      let observed;
      try { observed = envelopeGeneration(current); } catch { observed = 0; }
      return { generation: nextGeneration(observed), snapshot };
    }),
    close: () => db.close()
  };
}

function openDatabase(indexedDB, name) {
  return new Promise((resolve, reject) => {
    let request;
    let settled = false;
    function fail(error) { if (!settled) { settled = true; reject(error); } }
    try { request = indexedDB.open(name, 1); } catch (error) { fail(error); return; }
    request.onerror = () => fail(request.error || new StorageUnavailableError('IndexedDB could not be opened.'));
    request.onblocked = () => fail(new StorageUnavailableError('Another tab blocked the workspace database from opening.'));
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => {
      const db = request.result;
      if (settled) { db.close(); return; }
      settled = true; db.onversionchange = () => db.close(); resolve(db);
    };
  });
}

function browserStorage(name) {
  try { return globalThis[name]; } catch { return undefined; }
}

/** Prefer IndexedDB; only an opening failure may select the weaker localStorage fallback. */
export async function openWorkspaceStore(options = {}) {
  const indexedDB = options.indexedDB === undefined ? browserStorage('indexedDB') : options.indexedDB;
  const legacyStorage = options.legacyStorage === undefined ? browserStorage('localStorage') : options.legacyStorage;
  const legacyKey = options.legacyKey ?? DEFAULT_LEGACY_KEY;
  const databaseName = options.databaseName ?? 'msc-studio';
  if (indexedDB && typeof indexedDB.open === 'function') {
    let db;
    try { db = await openDatabase(indexedDB, databaseName); } catch { /* Fall back only when opening is unavailable. */ }
    if (db) return createWorkspaceStore(idbAdapter(db), { legacyStorage, legacyKey });
  }
  return createWorkspaceStore(localStorageAdapter(legacyStorage, legacyKey));
}
