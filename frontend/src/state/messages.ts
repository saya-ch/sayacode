import type { StreamEvent, ThreadSnapshot } from "../api/types";

// Inbox acknowledgements follow the model response. A wake already owns its
// triggering input while the persisted queue can still say "pending".
export function projectInbox(snapshot: ThreadSnapshot | null, events: StreamEvent[]) {
  if (!snapshot) return snapshot;
  const queue = snapshot.queued_messages ?? [];
  const active = snapshot.active_run;
  const wake = active?.source === "inbox" ? active.run_id : null;
  if (!queue.length && !wake) return snapshot;
  const accepted = new Set<string>();
  const known = new Set(
    snapshot.messages.filter((m) => m.role === "human" || m.role === "user").map((m) => m.id),
  );
  let preview: StreamEvent | undefined;
  for (const event of events) {
    if (event.thread_id !== snapshot.thread_id) continue;
    const id = event.data.message_id;
    if (event.type === "message.delivered" && typeof id === "string") accepted.add(id);
    if (event.type === "run.completed" && event.run_id?.startsWith("wake-"))
      accepted.add(event.run_id.slice(5));
    // The event can precede the response to the first queue refresh.
    if (
      (event.type === "message.queued" || event.type === "message.queue_updated") &&
      typeof id === "string" &&
      wake === `wake-${id}` &&
      !known.has(id) &&
      !queue.some((row) => row.message_id === id) &&
      typeof event.data.text === "string"
    ) {
      preview = event;
    }
  }
  const messages = [...snapshot.messages];
  const remaining = queue.filter((row) => {
    const id = row.message_id;
    if (known.has(id)) return false;
    if (wake !== `wake-${id}` && !accepted.has(id)) return true;
    const text = [row.text, ...row.attachments.map((file) => file.name)].filter(Boolean).join("\n");
    messages.push({ id, role: "human", text, created_at: row.created_at });
    known.add(id);
    return false;
  });
  if (preview) {
    const { message_id, text, attachments } = preview.data;
    const names = Array.isArray(attachments) ? attachments.map((file) => file?.name) : [];
    messages.push({
      id: String(message_id),
      role: "human",
      text: [text, ...names].filter(Boolean).join("\n"),
      created_at: preview.at,
    });
  }
  return remaining.length === queue.length && messages.length === snapshot.messages.length
    ? snapshot
    : { ...snapshot, messages, queued_messages: remaining };
}

export function appendUserMessage(
  snapshot: ThreadSnapshot | null,
  threadId: string,
  runId: string,
  text: string,
): ThreadSnapshot | null {
  if (!snapshot || snapshot.thread_id !== threadId) return snapshot;
  const id = `pending-${runId}`;
  if (snapshot.messages.some((message) => message.id === id)) return snapshot;
  return { ...snapshot, messages: [...snapshot.messages, { id, role: "human", text }] };
}
