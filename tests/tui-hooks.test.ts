import { expect, test } from "bun:test"
import type { AttentionNotifyOptions } from "@opencode/plugin/tui/context"
import { createDagNotifier } from "../src/tui/hooks"
import type { DagViewRun } from "../src/tui/view"

test("attention notifier emits question/permission sounds and deduplicates repeated events and reconciles", () => {
  const calls: AttentionNotifyOptions[] = []
  const notifier = createDagNotifier(async (options) => {
    calls.push(options)
    return { ok: true, notification: true, sound: true }
  })

  notifier.onUpdated("owner-1", { runID: "run-1", sequence: 3, type: "node.waiting_input" }, 1_000)
  notifier.onUpdated("owner-1", { runID: "run-1", sequence: 3, type: "node.waiting_input" }, 1_001)
  expect(calls).toHaveLength(1)
  expect(calls[0]).toEqual({
    title: "Iolaus Flow",
    message: "A Flow agent is waiting for your reply",
    notification: { when: "always" },
    sound: { name: "question", when: "always" },
  })

  // Reconciling the refreshed snapshot right after the event does not double-notify for the same question.
  const runs: DagViewRun[] = [
    {
      runID: "run-1",
      name: "flow",
      generation: 1,
      status: "paused",
      createdAt: 100,
      updatedAt: 1_000,
      nodes: [
        {
          id: "worker",
          status: "waiting_input",
          kind: "agent",
          agent: "sisyphus",
          model: "openai/gpt-5.5",
          attempt: 1,
          dependsOn: [],
          question: { id: "q-1", text: "Proceed?", phase: "awaiting_answer", createdAt: 900 },
        },
      ],
    },
  ]
  notifier.reconcile("owner-1", runs, 1_100)
  notifier.reconcile("owner-1", runs, 4_000)
  expect(calls).toHaveLength(1)

  // Host permission prompt uses "permission" sound; removed does not notify; form uses "question".
  notifier.onHostPromptChanged("owner-1", {
    sessionID: "owner-1",
    runID: "run-1",
    nodeID: "worker",
    promptSessionID: "child-1",
    kind: "permission",
    id: "perm-1",
    change: "added",
  })
  notifier.onHostPromptChanged("owner-1", {
    sessionID: "owner-1",
    runID: "run-1",
    nodeID: "worker",
    promptSessionID: "child-1",
    kind: "permission",
    id: "perm-1",
    change: "removed",
  })
  notifier.onHostPromptChanged("owner-1", {
    sessionID: "owner-1",
    runID: "run-1",
    nodeID: "worker",
    promptSessionID: "child-1",
    kind: "form",
    id: "form-1",
    change: "added",
  })
  expect(calls).toHaveLength(3)
  expect(calls[1].sound).toEqual({ name: "permission", when: "always" })
  expect(calls[2].sound).toEqual({ name: "question", when: "always" })

  // Reconciling a snapshot that already includes those prompts does not repeat notifications.
  notifier.reconcile(
    "owner-1",
    [
      {
        ...runs[0],
        nodes: [
          {
            ...runs[0].nodes[0],
            hostPrompts: [
              { kind: "permission", id: "perm-1", sessionID: "child-1", directory: "/p", action: "bash", resources: ["ls"] },
              { kind: "form", id: "form-1", sessionID: "child-1", directory: "/p", title: "Login" },
            ],
          },
        ],
      },
    ],
    2_000,
  )
  expect(calls).toHaveLength(3)

  // Gate waiting keeps "question" sound and deduplicates.
  notifier.onUpdated("owner-1", { runID: "run-1", sequence: 8, type: "node.waiting" }, 3_000)
  expect(calls).toHaveLength(4)
  expect(calls[3]).toEqual({
    title: "Iolaus Flow",
    message: "A gate is waiting for your decision",
    notification: { when: "always" },
    sound: { name: "question", when: "always" },
  })
})
