export type DraftStorageMode = "session" | "local";

export const DRAFT_MODE_KEY = "sayacode:draft-mode:v1";
export const DRAFT_PREFIX = "sayacode:draft:v1:";

export interface DraftRecord {
  text: string;
  version: number;
  updatedAt: number;
}

export interface SaveDraftResult extends DraftRecord {
  persisted: boolean;
}

export interface DraftStoreOptions {
  mode?: DraftStorageMode;
  storage?: Storage | null;
  preferenceStorage?: Storage | null;
}

export interface DraftStore {
  getMode: (preferenceStorage?: Storage | null) => DraftStorageMode;
  setMode: (mode: DraftStorageMode, options?: DraftStoreOptions) => void;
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
  const memory = new Map<string, DraftRecord>();
  const versions = new Map<string, number>();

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
    if (result.ok) {
      if (result.record) {
        const known = versions.get(key) ?? 0;
        if (result.record.version > known) versions.set(key, result.record.version);
        return result.record;
      }
      // If storage is readable and has no key, fall back to memory only when a previous
      // write failed to persist into this storage.
      return memory.get(key) ?? null;
    }
    return memory.get(key) ?? null;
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
      memory.delete(key);
      const removed = removeFromStorage(storage, key);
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
    memory.delete(key);
    removeFromStorage(resolveStorage(options), key);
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

  function clearWorkspace(workspaceId: string, options?: DraftStoreOptions): void {
    const prefix = workspaceDraftPrefix(workspaceId);
    for (const key of memory.keys()) {
      if (key.startsWith(prefix)) memory.delete(key);
    }
    const storage = resolveStorage(options);
    if (!storage) return;
    try {
      for (const key of collectKeysWithPrefix(storage, prefix)) {
        storage.removeItem(key);
      }
    } catch {
      // 存储不可用时已清理内存副本。
    }
  }

  function clearAll(options?: DraftStoreOptions): void {
    memory.clear();
    const targets: (Storage | null)[] =
      options && "storage" in options && options.storage !== undefined
        ? [options.storage]
        : [resolveBrowserStorage("session"), resolveBrowserStorage("local")];
    for (const storage of targets) {
      if (!storage) continue;
      try {
        for (const key of collectKeysWithPrefix(storage, DRAFT_PREFIX)) {
          storage.removeItem(key);
        }
      } catch {
        // 忽略受限存储异常。
      }
    }
  }

  function setMode(nextMode: DraftStorageMode, options?: DraftStoreOptions): void {
    const prevMode = getMode(options?.preferenceStorage);
    const prefStore =
      options?.preferenceStorage !== undefined
        ? options.preferenceStorage
        : resolveBrowserStorage("local");
    if (prefStore) {
      try {
        prefStore.setItem(DRAFT_MODE_KEY, nextMode);
      } catch {
        // 忽略存储写入异常。
      }
    }
    if (prevMode === nextMode) return;
    const prevStorage = resolveBrowserStorage(prevMode);
    const nextStorage = resolveBrowserStorage(nextMode);
    if (!prevStorage) return;
    try {
      const keys = collectKeysWithPrefix(prevStorage, DRAFT_PREFIX);
      for (const key of keys) {
        const parsed = parseDraftRecord(prevStorage.getItem(key));
        if (parsed && nextStorage) {
          writeToStorage(nextStorage, key, parsed);
        }
        prevStorage.removeItem(key);
      }
    } catch {
      // 忽略迁移异常，保留现有可用数据。
    }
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
