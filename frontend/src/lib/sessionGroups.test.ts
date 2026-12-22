import { describe, expect, it } from "vitest";
import { getSessionGroupKey, groupSessionsByTime, SESSION_GROUP_LABELS } from "./sessionGroups";

interface TestSession {
  id: string;
  updated_at: string | null;
}

describe("sessionGroups", () => {
  it("groups sessions by local calendar day including cross-midnight and cross-month", () => {
    // 2026-03-02 00:05 local time (cross-month back into Feb)
    const now = new Date(2026, 2, 2, 0, 5, 0);
    const sessions: TestSession[] = [
      { id: "today-early", updated_at: new Date(2026, 2, 2, 0, 1, 0).toISOString() },
      { id: "yesterday-late", updated_at: new Date(2026, 2, 1, 23, 59, 0).toISOString() },
      { id: "day-2", updated_at: new Date(2026, 1, 28, 12, 0, 0).toISOString() },
      { id: "day-6", updated_at: new Date(2026, 1, 24, 0, 0, 0).toISOString() },
      { id: "day-7", updated_at: new Date(2026, 1, 23, 23, 59, 59).toISOString() },
      { id: "invalid", updated_at: "not-a-date" },
      { id: "missing", updated_at: null },
    ];

    const groups = groupSessionsByTime(sessions, now);
    expect(groups.map((group) => [group.key, group.labelKey])).toEqual([
      ["today", SESSION_GROUP_LABELS.today],
      ["yesterday", SESSION_GROUP_LABELS.yesterday],
      ["last7Days", SESSION_GROUP_LABELS.last7Days],
      ["earlier", SESSION_GROUP_LABELS.earlier],
    ]);
    expect(groups.map((group) => group.items.map((item) => item.id))).toEqual([
      ["today-early"],
      ["yesterday-late"],
      ["day-2", "day-6"],
      ["day-7", "invalid", "missing"],
    ]);
  });

  it("hides empty groups", () => {
    const now = new Date(2026, 5, 15, 14, 0, 0);
    const sessions: TestSession[] = [
      { id: "only-today", updated_at: new Date(2026, 5, 15, 9, 0, 0).toISOString() },
    ];
    const groups = groupSessionsByTime(sessions, now);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.key).toBe("today");
  });

  it("sorts descending by updated_at and preserves input order on ties", () => {
    const now = new Date(2026, 5, 15, 18, 0, 0);
    const sameTime = new Date(2026, 5, 15, 12, 0, 0).toISOString();
    const sessions: TestSession[] = [
      { id: "tie-first", updated_at: sameTime },
      { id: "newer", updated_at: new Date(2026, 5, 15, 15, 0, 0).toISOString() },
      { id: "tie-second", updated_at: sameTime },
      { id: "older", updated_at: new Date(2026, 5, 15, 8, 0, 0).toISOString() },
    ];
    const [today] = groupSessionsByTime(sessions, now);
    expect(today?.items.map((item) => item.id)).toEqual([
      "newer",
      "tie-first",
      "tie-second",
      "older",
    ]);
  });

  it("places invalid dates last inside earlier group", () => {
    const now = new Date(2026, 5, 15, 12, 0, 0);
    const sessions: TestSession[] = [
      { id: "null-first", updated_at: null },
      { id: "valid-old", updated_at: new Date(2026, 0, 1, 0, 0, 0).toISOString() },
      { id: "bad-second", updated_at: "invalid" },
    ];
    const [earlier] = groupSessionsByTime(sessions, now);
    expect(earlier?.items.map((item) => item.id)).toEqual([
      "valid-old",
      "null-first",
      "bad-second",
    ]);
  });

  it("treats slight future timestamps as today and invalid timestamps as earlier", () => {
    const now = new Date(2026, 5, 15, 12, 0, 0);
    expect(getSessionGroupKey(new Date(2026, 5, 15, 12, 5, 0).toISOString(), now)).toBe("today");
    expect(getSessionGroupKey(undefined, now)).toBe("earlier");
    expect(getSessionGroupKey("", now)).toBe("earlier");
  });
});
