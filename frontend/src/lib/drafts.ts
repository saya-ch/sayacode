export type DraftStorageMode = "session" | "local";

export const DRAFT_MODE_KEY = "sayacode:draft-mode:v1";
export const DRAFT_PREFIX = "sayacode:draft:v1:";

export interface DraftRecord {
  text: string;
  version: number;
  updatedAt: number;
}

interface MemoryDraftEntry extends DraftRecord {
  deleted?: boolean;
}

export interface SaveDraftResult extends DraftRecord {
  persisted: boolean;
}

export interface SetModeResult {
  ok: boolean;
  mode: DraftStorageMode;
  migrated: number;
  failed: number;
}

export interface DraftStoreOptions {
  mode?: DraftStorageMode;
  storage?: Storage | null;
  preferenceStorage?: Storage | null;
}

export interface DraftStore {
  getMode: (preferenceStorage?: Storage | null) => DraftStorageMode;
  setMode: (mode: DraftStorageMode, options?: DraftStoreOptions) => SetModeResult;
  read: (workspaceId: string, threadId: string, options?: DraftStoreOptions) => DraftRecord | null;
  save: (
    workspaceId: string,
    threadId: string,
    text: string,
    options?: DraftStoreOptions,
  ) => SaveDraftResult;
  clearIfVersion: (
    workspaceId: string,
    threadId: string,
    expectedVersion: number,
    options?: DraftStoreOptions,
  ) => boolean;
  clear: (workspaceId: string, threadId: string, options?: DraftStoreOptions) => void;
  clearWorkspace: (workspaceId: string, options?: DraftStoreOptions) => void;
  clearAll: (options?: DraftStoreOptions) => void;
  onCleared: (listener: () => void) => () => void;
}

export function draftKey(workspaceId: string, threadId: string): string {
  return `${DRAFT_PREFIX}${encodeURIComponent(workspaceId)}:${encodeURIComponent(threadId)}`;
}

export function workspaceDraftPrefix(workspaceId: string): string {
  return `${DRAFT_PREFIX}${encodeURIComponent(workspaceId)}:`;
}

function resolveBrowserStorage(kind: DraftStorageMode): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

function parseDraftRecord(raw: string | null): DraftRecord | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.text !== "string") return null;
    const version =
      typeof record.version === "number" && Number.isFinite(record.version) && record.version >= 1
        ? Math.floor(record.version)
        : 1;
    const updatedAt =
      typeof record.updatedAt === "number" && Number.isFinite(record.updatedAt)
        ? record.updatedAt
        : 0;
    return { text: record.text, version, updatedAt };
  } catch {
    return null;
  }
}

function collectKeysWithPrefix(storage: Storage, prefix: string): string[] {
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key && key.startsWith(prefix)) keys.push(key);
  }
  return keys;
}

function readFromStorage(
  storage: Storage | null,
  key: string,
): {
  ok: boolean;
  record: DraftRecord | null;
} {
  if (!storage) return { ok: false, record: null };
  try {
    return { ok: true, record: parseDraftRecord(storage.getItem(key)) };
  } catch {
    return { ok: false, record: null };
  }
}

function removeFromStorage(storage: Storage | null, key: string): boolean {
  if (!storage) return false;
  try {
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

function writeToStorage(storage: Storage | null, key: string, record: DraftRecord): boolean {
  if (!storage) return false;
  try {
    storage.setItem(
      key,
      JSON.stringify({
        text: record.text,
        version: record.version,
        updatedAt: record.updatedAt,
      }),
    );
    return true;
  } catch {
    return false;
  }
}

export function createDraftStore(): DraftStore {
  const memory = new Map<string, MemoryDraftEntry>();
  const versions = new Map<string, number>();
  const clearedListeners = new Set<() => void>();

  function getMode(preferenceStorage?: Storage | null): DraftStorageMode {
    const store =
      preferenceStorage !== undefined ? preferenceStorage : resolveBrowserStorage("local");
    if (!store) return "session";
    try {
      return store.getItem(DRAFT_MODE_KEY) === "local" ? "local" : "session";
    } catch {
      return "session";
    }
  }

  function resolveStorage(options?: DraftStoreOptions): Storage | null {
    if (options && "storage" in options && options.storage !== undefined) {
      return options.storage;
    }
    const mode = options?.mode ?? getMode(options?.preferenceStorage);
    return resolveBrowserStorage(mode);
  }

  function read(
    workspaceId: string,
    threadId: string,
    options?: DraftStoreOptions,
  ): DraftRecord | null {
    const key = draftKey(workspaceId, threadId);
    const storage = resolveStorage(options);
    const result = readFromStorage(storage, key);
    const mem = memory.get(key) ?? null;

    if (result.ok && result.record) {
      if (mem && mem.version >= result.record.version) {
        if (mem.version > (versions.get(key) ?? 0)) versions.set(key, mem.version);
        return mem.deleted
          ? null
          : { text: mem.text, version: mem.version, updatedAt: mem.updatedAt };
      }
      const known = versions.get(key) ?? 0;
      if (result.record.version > known) versions.set(key, result.record.version);
      return result.record;
    }

    if (!mem) return null;
    if (mem.version > (versions.get(key) ?? 0)) versions.set(key, mem.version);
    return mem.deleted ? null : { text: mem.text, version: mem.version, updatedAt: mem.updatedAt };
  }

  function save(
    workspaceId: string,
    threadId: string,
    text: string,
    options?: DraftStoreOptions,
  ): SaveDraftResult {
    const key = draftKey(workspaceId, threadId);
    const storage = resolveStorage(options);
    const existing = read(workspaceId, threadId, options);
    const nextVersion = Math.max(versions.get(key) ?? 0, existing?.version ?? 0) + 1;
    const updatedAt = Date.now();
    versions.set(key, nextVersion);

    if (text === "") {
      const removed = removeFromStorage(storage, key);
      if (removed) {
        memory.delete(key);
      } else {
        memory.set(key, { text: "", version: nextVersion, updatedAt, deleted: true });
      }
      return { text: "", version: nextVersion, updatedAt, persisted: removed };
    }

    const record: DraftRecord = { text, version: nextVersion, updatedAt };
    const persisted = writeToStorage(storage, key, record);
    if (persisted) {
      memory.delete(key);
    } else {
      memory.set(key, record);
    }
    return { ...record, persisted };
  }

  function clear(workspaceId: string, threadId: string, options?: DraftStoreOptions): void {
    const key = draftKey(workspaceId, threadId);
    const existing = read(workspaceId, threadId, options);
    const nextVersion = Math.max(versions.get(key) ?? 0, existing?.version ?? 0) + 1;
    versions.set(key, nextVersion);
    const removed = removeFromStorage(resolveStorage(options), key);
    if (removed) {
      memory.delete(key);
    } else {
      memory.set(key, { text: "", version: nextVersion, updatedAt: Date.now(), deleted: true });
    }
  }

  function clearIfVersion(
    workspaceId: string,
    threadId: string,
    expectedVersion: number,
    options?: DraftStoreOptions,
  ): boolean {
    const current = read(workspaceId, threadId, options);
    if (!current || current.version !== expectedVersion) return false;
    clear(workspaceId, threadId, options);
    return true;
  }

  function markTombstone(key: string, storage: Storage | null): void {
    const existing = storage ? readFromStorage(storage, key).record : null;
    const prevMem = memory.get(key);
    const nextVersion =
      Math.max(versions.get(key) ?? 0, existing?.version ?? 0, prevMem?.version ?? 0) + 1;
    versions.set(key, nextVersion);
    memory.set(key, { text: "", version: nextVersion, updatedAt: Date.now(), deleted: true });
  }

  function clearKeysWithTombstone(storage: Storage | null, prefix: string): void {
    const seen = new Set<string>();
    for (const key of [...memory.keys()]) {
      if (key.startsWith(prefix)) seen.add(key);
    }
    if (storage) {
      try {
        for (const key of collectKeysWithPrefix(storage, prefix)) {
          seen.add(key);
        }
      } catch {
        // 无法枚举时，仍清理/标记已知内存键。
      }
    }
    for (const key of seen) {
      if (storage && removeFromStorage(storage, key)) {
        memory.delete(key);
      } else {
        markTombstone(key, storage);
      }
    }
  }

  function clearWorkspace(workspaceId: string, options?: DraftStoreOptions): void {
    const prefix = workspaceDraftPrefix(workspaceId);
    clearKeysWithTombstone(resolveStorage(options), prefix);
  }

  function clearAll(options?: DraftStoreOptions): void {
    const targets: (Storage | null)[] =
      options && "storage" in options && options.storage !== undefined
        ? [options.storage]
        : [resolveBrowserStorage("session"), resolveBrowserStorage("local")];
    if (targets.length === 0) {
      for (const key of [...memory.keys()]) {
        markTombstone(key, null);
      }
    } else {
      const seen = new Set<string>([...memory.keys()]);
      for (const storage of targets) {
        if (!storage) continue;
        try {
          for (const key of collectKeysWithPrefix(storage, DRAFT_PREFIX)) {
            seen.add(key);
          }
        } catch {
          // 忽略受限存储枚举异常。
        }
      }
      for (const key of seen) {
        let allRemoved = true;
        for (const storage of targets) {
          if (storage && !removeFromStorage(storage, key)) {
            allRemoved = false;
            markTombstone(key, storage);
          }
        }
        if (allRemoved) {
          memory.delete(key);
        }
      }
    }
    for (const listener of clearedListeners) {
      listener();
    }
  }

  function onCleared(listener: () => void): () => void {
    clearedListeners.add(listener);
    return () => {
      clearedListeners.delete(listener);
    };
  }

  function setMode(nextMode: DraftStorageMode, options?: DraftStoreOptions): SetModeResult {
    const prefStore =
      options?.preferenceStorage !== undefined
        ? options.preferenceStorage
        : resolveBrowserStorage("local");
    const prevMode = getMode(prefStore);
    if (prevMode === nextMode) {
      return { ok: true, mode: prevMode, migrated: 0, failed: 0 };
    }

    const prevStorage = resolveBrowserStorage(prevMode);
    const nextStorage = resolveBrowserStorage(nextMode);
    let keys: string[] = [];
    if (prevStorage) {
      try {
        keys = collectKeysWithPrefix(prevStorage, DRAFT_PREFIX);
      } catch {
        return { ok: false, mode: prevMode, migrated: 0, failed: 1 };
      }
    }

    if (keys.length > 0 && !nextStorage) {
      return { ok: false, mode: prevMode, migrated: 0, failed: keys.length };
    }

    let migrated = 0;
    let failed = 0;
    const toRemoveFromSource: string[] = [];
    const writtenNewKeys: string[] = [];

    if (prevStorage && nextStorage) {
      for (const key of keys) {
        let parsed: DraftRecord | null = null;
        try {
          parsed = parseDraftRecord(prevStorage.getItem(key));
        } catch {
          failed += 1;
          continue;
        }
        if (!parsed) {
          toRemoveFromSource.push(key);
          continue;
        }
        // Check for existing destination record with a strictly newer version to avoid overwriting.
        const destExisting = readFromStorage(nextStorage, key);
        if (
          destExisting.ok &&
          destExisting.record &&
          destExisting.record.version > parsed.version
        ) {
          toRemoveFromSource.push(key);
          migrated += 1;
          continue;
        }
        const hadPrevDest = destExisting.ok && destExisting.record !== null;
        const wrote = writeToStorage(nextStorage, key, parsed);
        if (!wrote) {
          failed += 1;
          continue;
        }
        const verify = readFromStorage(nextStorage, key);
        if (
          !verify.ok ||
          !verify.record ||
          verify.record.version !== parsed.version ||
          verify.record.text !== parsed.text
        ) {
          failed += 1;
          continue;
        }
        if (!hadPrevDest) writtenNewKeys.push(key);
        toRemoveFromSource.push(key);
        migrated += 1;
      }
    }

    // Only switch mode and remove source keys after every draft is written & verified in destination.
    if (failed > 0) {
      if (nextStorage) {
        for (const key of writtenNewKeys) {
          removeFromStorage(nextStorage, key);
        }
      }
      return { ok: false, mode: prevMode, migrated, failed };
    }

    if (prefStore) {
      try {
        prefStore.setItem(DRAFT_MODE_KEY, nextMode);
      } catch {
        if (nextStorage) {
          for (const key of writtenNewKeys) {
            removeFromStorage(nextStorage, key);
          }
        }
        return { ok: false, mode: prevMode, migrated, failed: 1 };
      }
    }

    if (prevStorage) {
      for (const key of toRemoveFromSource) {
        removeFromStorage(prevStorage, key);
      }
    }

    return { ok: true, mode: nextMode, migrated, failed: 0 };
  }

  return {
    getMode,
    setMode,
    read,
    save,
    clearIfVersion,
    clear,
    clearWorkspace,
    clearAll,
    onCleared,
  };
}

const defaultStore = createDraftStore();

export const getDraftStorageMode = defaultStore.getMode;
export const setDraftStorageMode = defaultStore.setMode;
export const readDraft = defaultStore.read;
export const saveDraft = defaultStore.save;
export const clearDraftIfVersion = defaultStore.clearIfVersion;
export const clearDraft = defaultStore.clear;
export const clearWorkspaceDrafts = defaultStore.clearWorkspace;
export const clearAllDrafts = defaultStore.clearAll;
export const onDraftsCleared = defaultStore.onCleared;
