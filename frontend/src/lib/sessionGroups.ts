export type SessionGroupKey = "today" | "yesterday" | "last7Days" | "earlier";

export interface SessionGroup<T> {
  key: SessionGroupKey;
  labelKey: string;
  items: T[];
}

export const SESSION_GROUP_ORDER: readonly SessionGroupKey[] = [
  "today",
  "yesterday",
  "last7Days",
  "earlier",
];

export const SESSION_GROUP_LABELS: Record<SessionGroupKey, string> = {
  today: "今天",
  yesterday: "昨天",
  last7Days: "过去 7 天",
  earlier: "更早",
};

const MS_PER_DAY = 86_400_000;

export function parseSessionTimestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

function localDayDiff(targetTimestamp: number, now: Date): number {
  const target = new Date(targetTimestamp);
  const utcNow = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const utcTarget = Date.UTC(target.getFullYear(), target.getMonth(), target.getDate());
  return Math.floor((utcNow - utcTarget) / MS_PER_DAY);
}

export function getSessionGroupKey(
  updatedAt: string | null | undefined,
  now: Date = new Date(),
): SessionGroupKey {
  const timestamp = parseSessionTimestamp(updatedAt);
  if (timestamp === null) return "earlier";
  const diffDays = localDayDiff(timestamp, now);
  if (diffDays <= 0) return "today";
  if (diffDays === 1) return "yesterday";
  if (diffDays <= 6) return "last7Days";
  return "earlier";
}

export function groupSessionsByTime<T extends { updated_at: string | null | undefined }>(
  sessions: readonly T[],
  now: Date = new Date(),
): SessionGroup<T>[] {
  const buckets: Record<SessionGroupKey, { item: T; timestamp: number | null; index: number }[]> = {
    today: [],
    yesterday: [],
    last7Days: [],
    earlier: [],
  };

  sessions.forEach((item, index) => {
    const timestamp = parseSessionTimestamp(item.updated_at);
    const key = getSessionGroupKey(item.updated_at, now);
    buckets[key].push({ item, timestamp, index });
  });

  const groups: SessionGroup<T>[] = [];
  for (const key of SESSION_GROUP_ORDER) {
    const entries = buckets[key];
    if (entries.length === 0) continue;
    entries.sort((left, right) => {
      if (left.timestamp === null && right.timestamp === null) return left.index - right.index;
      if (left.timestamp === null) return 1;
      if (right.timestamp === null) return -1;
      if (right.timestamp !== left.timestamp) return right.timestamp - left.timestamp;
      return left.index - right.index;
    });
    groups.push({
      key,
      labelKey: SESSION_GROUP_LABELS[key],
      items: entries.map((entry) => entry.item),
    });
  }
  return groups;
}
