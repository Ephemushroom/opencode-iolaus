import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { createDagController, type DagControllerOptions } from "../src/dag/controller"
import { runnerFromPromise, type DagRunnerPromise } from "../src/dag/runner"
import { createFlowTools } from "../src/dag/tool"
import { openDatabase } from "../src/state/database"
import { createBoard } from "../src/team/board"
import { enrollTeam, TeamStore } from "../src/team/store"
import { teamWave } from "../src/team/tools"

const cleanup: (() => void)[] = []
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close() })

async function setup(cancel: DagRunnerPromise["cancel"], options: {
  delayAlice?: Promise<void>
  verify?: DagRunnerPromise["verify"]
  onEvent?: DagControllerOptions["onEvent"]
} = {}) {
  const directory = mkdtempSync(join(tmpdir(), "iolaus-team-stop-"))
  const databasePath = join(directory, "state.db")
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const connect = () => {
    const teams = new TeamStore(databasePath, directory)
    cleanup.push(() => teams.close())
    return teams
  }
  const teams = connect()
  const board = createBoard("team", "Check", [{ id: "alice", agent: "quick" }, { id: "bob", agent: "quick" }], [{ id: "task", title: "Check" }])
  const target = { worktree: false }
  const ready = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  let arrived = 0
  const arrive = () => { if (++arrived === 2) ready.resolve() }
  const runner = runnerFromPromise({
    async start({ node, identity, attempt, runID }) {
      if (node.id === "alice" && options.delayAlice) { arrive(); await options.delayAlice }
      return { nodeID: node.id, identity, sessionID: `${runID}-${node.id}`, directory, attempt }
    },
    async wait() {
      arrive()
      await finish.promise
      return { payload: { text: "done" } }
    },
    verify: options.verify, cancel,
  })
  const confirmations: string[] = [], notifications: (string | undefined)[] = []
  const interrupt = runner.cancel
  runner.cancel = (ref, confirmIdle) => {
    if (confirmIdle) confirmations.push(ref.nodeID)
    return interrupt(ref, confirmIdle)
  }
  const open = () => createDagController({ directory, databasePath, defaultModel: () => "test/mock", runner, onEvent: options.onEvent,
    onManagedStop: owner => Effect.sync(() => { notifications.push(teams.latest(owner)?.runs.at(-1)?.status) }),
  })
  let controller = open()
  cleanup.push(() => { finish.resolve(); Effect.runSync(controller.close) })
  const restart = () => { Effect.runSync(controller.close); controller = open(); return controller }
  const wave = (previous?: string, wake?: string) => Effect.runPromise(controller.create(teamWave(board, target, previous, wake), "owner", undefined, undefined, enrollTeam(board, target, previous, wake)))
  const { runID } = await wave()
  await ready.promise
  return { teams, connect, databasePath, runID, wave, controller, restart, confirmations, notifications,
    stop: () => Effect.runPromise(controller.cancel(runID, "owner")) }
}

test("a wave cannot dispatch or close between committed cancellation and the last child stop", async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const { teams, connect, runID, stop, wave, controller, confirmations, notifications } = await setup(async ref => {
    if (ref.nodeID === "bob") { entered.resolve(); await release.promise }
  })
  const stopping = stop()
  await entered.promise
  try {
    const other = connect()
    expect((await Effect.runPromise(controller.snapshot(runID, "owner"))).run.status).toBe("cancelled")
    expect(other.latest("owner")?.runs[0].status).toBe("stop_pending")
    expect(confirmations).toEqual(["alice", "bob"])
    expect(notifications).toEqual([])
    other.lead("owner", "team", { action: "send", to: "alice", text: "check" })
    expect(() => other.dispatch("owner", "team")).toThrow("stop_pending")
    expect(() => teams.lead("owner", "team", { action: "cancel" })).toThrow("stop_pending")
    expect(() => teams.lead("owner", "team", { action: "complete" })).toThrow("stop_pending")
    await expect(wave(runID)).rejects.toThrow("stop_pending")
    await expect(wave(runID, "alice")).rejects.toThrow("stop_pending")
    expect(await Effect.runPromise(controller.countRuns("owner"))).toBe(1)
  } finally {
    release.resolve()
    await stopping
  }
  expect(teams.dispatch("owner", "team").runs[0].status).toBe("cancelled")
  expect(notifications).toEqual(["cancelled"])
  await wave(runID)
})

test("one failed child stop blocks the next wave even on a new connection", async () => {
  const { connect, stop, wave, runID } = await setup(async ref => {
    if (ref.nodeID === "alice") throw new Error("could not interrupt")
  })
  expect((await stop()).nodes[0].error).toContain("could not interrupt")
  await stop() // No host verifier: the second cancel cannot authorize a retry.
  const other = connect()
  expect(other.latest("owner")?.runs[0].status).toBe("stop_failed")
  expect(() => other.dispatch("owner", "team")).toThrow("stop_failed")
  expect(() => other.lead("owner", "team", { action: "cancel" })).toThrow("stop_failed")
  expect(() => other.lead("owner", "team", { action: "complete" })).toThrow("stop_failed")
  await expect(wave(runID)).rejects.toThrow("stop_failed")
})

test("after restart flow_control cancel retries only failed stops, with fresh owner, generation and session checks", async () => {
  const attempts: string[] = []
  let drift = false
  const { runID, teams, restart, stop, confirmations, notifications } = await setup(async ref => {
    attempts.push(ref.nodeID)
    if (attempts.length === 1) throw new Error("not stopped")
  }, { async verify() { if (drift) throw new Error("session changed") } })
  await stop()
  const controller = restart()
  const control = createFlowTools(controller).find(tool => tool.name === "flow_control")!
  const retry = () => Effect.runPromise(control.execute({ action: "cancel", run_id: runID } as never, { sessionID: "owner" } as never))
  await expect(Effect.runPromise(controller.cancel(runID, "other"))).rejects.toThrow("belongs")
  await expect(Effect.runPromise(controller.cancel(runID, "owner", 2))).rejects.toThrow("generation")
  drift = true
  await retry()
  expect(attempts).toEqual(["alice", "bob"])
  expect(teams.latest("owner")?.runs[0].status).toBe("stop_failed")
  drift = false
  await retry()
  await retry()
  expect(attempts).toEqual(["alice", "bob", "alice"])
  expect(confirmations).toEqual(attempts)
  expect(notifications).toEqual(["stop_failed", "stop_failed", "cancelled"])
  const { run, events } = await Effect.runPromise(controller.snapshot(runID, "owner"))
  expect(events.filter(event => event.type === "run.cancelled")).toHaveLength(1)
  expect(run.nodes[0].error).toBeUndefined()
  expect(teams.dispatch("owner", "team").runs[0].status).toBe("cancelled")
  expect(teams.lead("owner", "team", { action: "cancel" }).status).toBe("cancelled")
})

test("stop recovery refuses a retired dispatch even when the host still accepts the stored ref", async () => {
  const attempts: string[] = []
  const { teams, databasePath, stop, runID } = await setup(async ref => {
    attempts.push(ref.nodeID)
    if (ref.nodeID === "alice") throw new Error("not stopped")
  }, { async verify() {} })
  await stop()
  const db = openDatabase(databasePath)
  try {
    db.run("UPDATE dag_session_dispatches SET token='later-turn' WHERE run_id=? AND node_id='alice'", [runID])
  } finally { db.close() }
  await expect(stop()).rejects.toThrow("Cannot confirm")
  expect(attempts).toEqual(["alice", "bob"])
  expect(() => teams.dispatch("owner", "team")).toThrow("stop_failed")
})

test("cancellation while a member is starting without a ref cannot certify the wave from the known stops", async () => {
  const launch = Promise.withResolvers<void>(), late = Promise.withResolvers<void>()
  const stopped: string[] = []
  const { teams, stop, wave, runID } = await setup(async ref => {
    stopped.push(ref.nodeID)
    if (ref.nodeID === "alice") late.resolve()
  }, { delayAlice: launch.promise, async verify() {} })
  await stop()
  expect(stopped).toEqual(["bob"])
  expect(teams.latest("owner")?.runs[0].status).toBe("stop_unconfirmed")
  await expect(wave(runID)).rejects.toThrow("stop_unconfirmed")
  launch.resolve()
  await late.promise
  await stop()
  expect(stopped).toEqual(["bob", "alice"])
  expect(() => teams.lead("owner", "team", { action: "cancel" })).toThrow("stop_unconfirmed")
})

test("failure immediately after run.cancelled publication leaves the fence durable and non-stealable", async () => {
  const stopped: string[] = []
  const { teams, runID, stop, restart, wave } = await setup(async ref => { stopped.push(ref.nodeID) }, {
    async verify() {},
    onEvent(event) { if (event.type === "run.cancelled") throw new Error("lost controller") },
  })
  await expect(stop()).rejects.toThrow("lost controller")
  restart()
  await stop()
  expect(stopped).toEqual([])
  expect(teams.latest("owner")?.runs[0].status).toBe("stop_pending")
  await expect(wave(runID)).rejects.toThrow("stop_pending")
  expect(() => teams.lead("owner", "team", { action: "complete" })).toThrow("stop_pending")
  expect(() => teams.lead("owner", "team", { action: "cancel" })).toThrow("stop_pending")
})

test("a legacy cancelled wave without a stop receipt is not proof of settlement", async () => {
  const { teams, databasePath, runID, stop } = await setup(async () => {}, { async verify() {} })
  await stop()
  expect(teams.dispatch("owner", "team").runs[0].status).toBe("cancelled")
  const db = openDatabase(databasePath)
  try { db.run("DELETE FROM dag_managed_stops WHERE run_id=?", [runID]) } finally { db.close() }
  await stop()
  expect(teams.latest("owner")?.runs[0].status).toBe("stop_unconfirmed")
  expect(() => teams.dispatch("owner", "team")).toThrow("stop_unconfirmed")
})
