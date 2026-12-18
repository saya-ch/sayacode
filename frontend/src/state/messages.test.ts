import { expect, it } from "vitest";
import type { ThreadSnapshot } from "../api/types";
import { appendUserMessage, projectInbox } from "./messages";

it("快照落后于启动事件时，先显示最新的用户输入和附件名称，快照追上后不重复", () => {
  const snapshot: ThreadSnapshot = {
    thread_id: "thread",
    workspace_id: "w",
    title: "SAYA",
    status: "running",
    messages: [],
    active_skills: [],
    todos: [],
    tasks: [],
    active_run: { source: "inbox", run_id: "wake-1", status: "running", started_at: "now" },
  };
  const event = {
    instance_id: "server",
    seq: 1,
    type: "message.queued",
    thread_id: "thread",
    workspace_id: "w",
    data: { message_id: "1", text: "原文" },
  };
  const edited = {
    ...event,
    seq: 2,
    type: "message.queue_updated",
    data: { ...event.data, text: "新内容", attachments: [{ name: "notes.txt" }] },
  };
  const projected = projectInbox(snapshot, [event, edited]);
  expect(projected?.messages).toMatchObject([
    { id: "1", role: "human", text: "新内容\nnotes.txt" },
  ]);
  expect(projectInbox(projected, [event, edited])).toBe(projected);
});

it("跨标签即时用户事件与本地 POST 回执只保留同一条消息", () => {
  const snapshot: ThreadSnapshot = {
    thread_id: "thread-1",
    workspace_id: "w",
    title: "SAYA",
    status: "idle",
    messages: [],
    active_skills: [],
    todos: [],
    tasks: [],
  };
  const first = appendUserMessage(snapshot, "thread-1", "run-1", "检查仓库");
  const second = appendUserMessage(first, "thread-1", "run-1", "检查仓库");
  expect(second?.messages).toHaveLength(1);
  expect(appendUserMessage(second, "thread-1", "run-2", "检查仓库")?.messages).toHaveLength(2);
});

it("仅匹配当前线程的送达凭据，模型未接收的追加输入仍显示在队列中", () => {
  const snapshot: ThreadSnapshot = {
    thread_id: "thread",
    workspace_id: "w",
    title: "SAYA",
    status: "running",
    messages: [],
    active_skills: [],
    todos: [],
    tasks: [],
    active_run: { source: "inbox", run_id: "wake-other", status: "running", started_at: "now" },
    queued_messages: [
      {
        message_id: "m",
        thread_id: "thread",
        status: "pending",
        text: "跟进",
        attachments: [],
        created_at: "now",
      },
    ],
  };
  const event = {
    instance_id: "test",
    seq: 1,
    type: "message.delivered",
    thread_id: "child",
    workspace_id: "w",
    data: { message_id: "m" },
  };
  expect(projectInbox(snapshot, [event])).toBe(snapshot);
  const next = projectInbox(snapshot, [{ ...event, thread_id: "thread" }]);
  expect(next?.queued_messages).toEqual([]);
  expect(next?.messages).toMatchObject([{ id: "m", text: "跟进" }]);
});
