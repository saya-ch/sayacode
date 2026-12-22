import { describe, expect, it } from "vitest";
import { createDraftStore, DRAFT_MODE_KEY, DRAFT_PREFIX, draftKey } from "./drafts";

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map(Object.entries(initial));
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => {
      data.delete(key);
    },
    setItem: (key, value) => {
      data.set(key, String(value));
    },
  };
}

function createBrokenStorage(): Storage {
  return {
    length: 0,
    clear: () => {
      throw new Error("denied");
    },
    getItem: () => {
      throw new Error("denied");
    },
    key: () => {
      throw new Error("denied");
    },
    removeItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("quota exceeded");
    },
  };
}

describe("drafts", () => {
  it("isolates drafts by workspaceId and threadId without key collisions", () => {
    const storage = createMemoryStorage();
    const store = createDraftStore();

    expect(draftKey("a:b", "c")).not.toBe(draftKey("a", "b:c"));

    store.save("ws-1", "main", "main draft", { storage });
    store.save("ws-1", "sub-1", "child draft", { storage });
    store.save("ws-2", "main", "other workspace draft", { storage });

    expect(store.read("ws-1", "main", { storage })?.text).toBe("main draft");
    expect(store.read("ws-1", "sub-1", { storage })?.text).toBe("child draft");
    expect(store.read("ws-2", "main", { storage })?.text).toBe("other workspace draft");
  });

  it("uses versioned clear so late ack never wipes newer typing", () => {
    const storage = createMemoryStorage();
    const store = createDraftStore();

    const v1 = store.save("ws-1", "t-1", "first message", { storage });
    const v2 = store.save("ws-1", "t-1", "first message + edit", { storage });
    expect(v2.version).toBeGreaterThan(v1.version);

    // Late enqueue ack for v1 must NOT clear v2
    expect(store.clearIfVersion("ws-1", "t-1", v1.version, { storage })).toBe(false);
    expect(store.read("ws-1", "t-1", { storage })?.text).toBe("first message + edit");

    // Matching ack clears v2
    expect(store.clearIfVersion("ws-1", "t-1", v2.version, { storage })).toBe(true);
    expect(store.read("ws-1", "t-1", { storage })).toBeNull();
  });

  it("falls back to monotonic versions even after clearing text to empty", () => {
    const storage = createMemoryStorage();
    const store = createDraftStore();

    const v1 = store.save("ws-1", "t-1", "draft 1", { storage });
    store.save("ws-1", "t-1", "", { storage });
    expect(store.read("ws-1", "t-1", { storage })).toBeNull();

    const v2 = store.save("ws-1", "t-1", "draft 2", { storage });
    expect(v2.version).toBeGreaterThan(v1.version);
    expect(store.clearIfVersion("ws-1", "t-1", v1.version, { storage })).toBe(false);
    expect(store.read("ws-1", "t-1", { storage })?.text).toBe("draft 2");
  });

  it("falls back gracefully to in-memory map when storage is disabled or full", () => {
    const broken = createBrokenStorage();
    const store = createDraftStore();

    const saved = store.save("ws-1", "t-1", "safe in memory", { storage: broken });
    expect(saved.persisted).toBe(false);
    expect(store.read("ws-1", "t-1", { storage: broken })?.text).toBe("safe in memory");

    expect(store.clearIfVersion("ws-1", "t-1", saved.version, { storage: broken })).toBe(true);
    expect(store.read("ws-1", "t-1", { storage: broken })).toBeNull();
  });

  it("clears single thread, workspace, or all drafts without touching unrelated keys", () => {
    const storage = createMemoryStorage({ "other:key": "keep" });
    const store = createDraftStore();

    store.save("ws-1", "t-1", "one", { storage });
    store.save("ws-1", "t-2", "two", { storage });
    store.save("ws-2", "t-1", "three", { storage });

    store.clear("ws-1", "t-1", { storage });
    expect(store.read("ws-1", "t-1", { storage })).toBeNull();
    expect(store.read("ws-1", "t-2", { storage })?.text).toBe("two");

    store.clearWorkspace("ws-1", { storage });
    expect(store.read("ws-1", "t-2", { storage })).toBeNull();
    expect(store.read("ws-2", "t-1", { storage })?.text).toBe("three");

    store.clearAll({ storage });
    expect(store.read("ws-2", "t-1", { storage })).toBeNull();
    expect(storage.getItem("other:key")).toBe("keep");
  });

  it("defaults storage mode to session and persists explicit local opt-in", () => {
    const prefs = createMemoryStorage();
    const store = createDraftStore();

    expect(store.getMode(prefs)).toBe("session");
    store.setMode("local", { preferenceStorage: prefs });
    expect(prefs.getItem(DRAFT_MODE_KEY)).toBe("local");
    expect(store.getMode(prefs)).toBe("local");
  });

  it("stores only text, version, and updatedAt fields", () => {
    const storage = createMemoryStorage();
    const store = createDraftStore();

    store.save("ws-1", "t-1", "hello", { storage });
    const raw = storage.getItem(draftKey("ws-1", "t-1"));
    expect(raw).not.toBeNull();
    expect(Object.keys(JSON.parse(raw!)).sort()).toEqual(["text", "updatedAt", "version"]);
    expect(draftKey("ws-1", "t-1").startsWith(DRAFT_PREFIX)).toBe(true);
  });

  it("ignores corrupted draft JSON safely", () => {
    const key = draftKey("ws-1", "t-1");
    const storage = createMemoryStorage({ [key]: "{corrupted" });
    const store = createDraftStore();

    expect(store.read("ws-1", "t-1", { storage })).toBeNull();
  });
});
