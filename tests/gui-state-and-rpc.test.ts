import { describe, expect, test } from "bun:test"
import {
  createIolausRpcClient,
  extractRpcFailure,
  parseIolausServerEvent,
  unwrapRpcPayload,
  type RpcResponse,
  type RpcTransport,
} from "../gui/rpc"
import { createIolausController, scopeKey, syncServerConnections } from "../gui/state"
import type { DagListView, DagView, DagViewRun, ScopeTarget } from "../gui/types"

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

function makeRun(id: string, overrides: Partial<DagViewRun> = {}): DagViewRun {
  return {
    runID: id,
    name: `Run ${id}`,
    generation: 2,
    status: "paused",
    createdAt: 1000,
    updatedAt: 2000,
    nodes: [
      {
        id: "work",
        title: "Implement feature",
        status: "completed",
        kind: "agent",
        agent: "deep-low",
        model: "anthropic/claude-sonnet-4-5",
        attempt: 1,
        dependsOn: [],
        sessionID: "ses_child_1",
        task: "Do work",
        result: JSON.stringify({ text: "Done" }),
        truncatedTask: false,
        truncatedResult: true,
        timeline: [
          { type: "node.started", createdAt: 1100 },
          { type: "node.completed", createdAt: 1900 },
        ],
      },
      {
        id: "accept",
        title: "Human approval",
        status: "waiting_approval",
        kind: "gate",
        agent: "",
        model: "",
        attempt: 1,
        dependsOn: ["work"],
        prompt: "Approve changes?",
      },
    ],
    ...overrides,
  }
}

describe("GUI RPC client, state isolation, races, and nativeGatePending", () => {
  test("connection changes follow keyed health even with no route; active reads recover without a reconnect event", async () => {
    const a = { server: "a", directory: "/same", sessionId: "ses_same" }
    const b = { ...a, server: "b" }
    let active: ScopeTarget | undefined = b
    let fail = false
    let healthy = true
    const servers = {
      List: () => [a, b].map(s => ({ key: s.server, state: "ready" })),
      Health: (key: string) => ({ healthy: key !== a.server || healthy }),
    }
    const rpc = createIolausRpcClient({
      IsLive: () => true,
      async RpcAsync(_, method) {
        if (fail) return { ok: false, status: 0, text: "offline" }
        const json = method === "homeRepo" ? { repositories: [] } : { total: 1, runs: [makeRun("r")] }
        return { ok: true, status: 200, text: "", json }
      },
    })
    const c = createIolausController({ rpc, onChange() {}, isServerLive: () => true, isScopeActive: s => s.server === active?.server })
    await c.refreshDetail(b, "r")
    const run = c.getResolvedRun(b, "r")!
    expect(c.beginGateDecision(b, run, run.nodes[1]!, "approve")).toBe(true)
    healthy = false
    syncServerConnections(servers, c)
    expect(c.getInspector().confirm?.scope).toEqual(b)
    expect(c.isOffline(b)).toBe(false)
    expect(c.isOffline(a)).toBe(true)
    active = undefined
    c.handleRouteChanged(active)
    healthy = true
    syncServerConnections(servers, c)
    expect(c.isOffline(a)).toBe(false)
    active = a
    fail = true
    await c.refreshDetail(a, "r")
    expect(c.isOffline(a)).toBe(true)
    fail = false
    await c.refreshDetail(a, "r")
    expect(c.isOffline(a)).toBe(false)
    const fresh = c.getResolvedRun(a, "r")!
    expect(c.beginGateDecision(a, fresh, fresh.nodes[1]!, "approve")).toBe(true)
    c.setConnected(false, "a")
    await c.refreshHomeRepo(a)
    expect(c.isOffline(a)).toBe(false)
    expect(c.getScope(a).homeRepoStatus).toBe("ready")
    expect(c.beginGateDecision(a, fresh, fresh.nodes[1]!, "approve")).toBe(false)
    c.dispose()
  })

  test("same IDs on two servers: remote approval stays pinned across switch, delayed events and reconnect", async () => {
    const local = { directory: "/same", sessionId: "ses_same", server: "local" }
    const remote = { ...local, server: "remote:1" }
    let active = remote
    const pending = deferred<RpcResponse>()
    const actions: unknown[] = []
    const response = (name: string) => ({ ok: true, status: 200, text: "", json: { total: 1, runs: [makeRun("r", { name })] } })
    let failRemote = false
    const rpc = createIolausRpcClient({
      IsLive: () => true,
      async RpcAsync(_, method, input, options) {
        if (method === "action") {
          actions.push({ options, input })
          return pending.promise
        }
        if (failRemote && options?.server === remote.server) return { ok: false, status: 0, text: "offline" }
        return response(options!.server!)
      },
    })
    const c = createIolausController({ rpc, onChange() {}, isServerLive: () => true, isScopeActive: s => s.server === active.server })
    const begin = (scope: ScopeTarget) => {
      const run = c.getResolvedRun(scope, "r")!
      return c.beginGateDecision(scope, run, run.nodes[1]!, "approve")
    }
    await c.refreshList(remote)
    await c.refreshDetail(remote, "r")
    expect(begin(remote)).toBe(true)
    const result = c.submitGateDecision("remote only")
    expect(actions).toEqual([{ options: { server: remote.server, directory: "/same" }, input: {
      sessionID: local.sessionId, action: "approve", generation: 2, runID: "r", nodeID: "accept", attempt: 1, note: "remote only",
    } }])
    active = local
    c.handleRouteChanged(local)
    await c.refreshList(local)
    await c.refreshDetail(local, "r")
    expect(begin(local)).toBe(true)
    failRemote = true
    await c.refreshDetail(remote, "r")
    expect(c.isOffline(remote)).toBe(true)
    expect(c.isOffline(local)).toBe(false)
    c.setConnected(false, remote.server)
    c.handleServerEvent({ kind: "hostPromptChanged", server: remote.server, sessionID: local.sessionId })
    pending.resolve(response("old response"))
    expect((await result).scopeChanged).toBe(true)
    await Bun.sleep(175)
    expect(c.getInspector().confirm?.scope).toEqual(local)
    expect(c.getResolvedRun(local)?.name).toBe("local")
    expect(c.getResolvedRun(remote)?.name).toBe(remote.server)
    active = remote
    c.handleRouteChanged(remote)
    expect(begin(remote)).toBe(false)
    failRemote = false
    c.setConnected(true, remote.server)
    expect(begin(remote)).toBe(false)
    await Bun.sleep(0)
    expect(begin(remote)).toBe(true)
    c.setConnected(false, remote.server)
    active = local
    c.handleRouteChanged(local)
    await c.refreshList(remote)
    expect(c.isOffline(remote)).toBe(true)
    active = remote
    c.handleRouteChanged(remote)
    // Reconnection happened while the window was on local, without a signal.
    await c.refreshList(remote)
    await c.refreshDetail(remote, "r")
    expect(begin(remote)).toBe(true)
    c.handleServerEvent({ kind: "hostPromptChanged", server: remote.server, sessionID: remote.sessionId })
    expect(c.getInspector().confirm).toBeNull()
    expect((await c.submitGateDecision()).ok).toBe(false)
    expect(actions).toHaveLength(1)
    c.dispose()
  })

  test("unwrapRpcPayload handles both { output } envelope and direct result", () => {
    const direct: DagView = { total: 1, runs: [makeRun("r1")] }
    expect(unwrapRpcPayload<DagView>(direct)).toEqual(direct)
    expect(unwrapRpcPayload<DagView>({ output: direct })).toEqual(direct)

    const failure = extractRpcFailure({
      status: 400,
      text: "",
      json: {
        _tag: "RpcError",
        type: "rejected",
        message: "stale_generation: expected generation 3",
        data: { reason: "stale_generation: expected generation 3", code: "stale_generation" },
      },
    })
    expect(failure.ok).toBe(false)
    expect(failure.stale).toBe(true)
    expect(failure.code).toBe("stale_generation")
    expect(failure.message).toContain("expected generation 3")
  })

  test("strictly isolates cache by (server, directory, sessionId) and discards superseded responses", async () => {
    const scopeA: ScopeTarget = { server: "local", directory: "/repo/a", sessionId: "ses_a" }
    const scopeB: ScopeTarget = { server: "local", directory: "/repo/b", sessionId: "ses_b" }

    const firstCall = deferred<RpcResponse<unknown>>()
    const secondCall = deferred<RpcResponse<unknown>>()
    let listCalls = 0

    const transport: RpcTransport = {
      IsLive: () => true,
      RpcAsync: async (_rpcId, method, input, opts) => {
        if (method === "list") {
          listCalls += 1
          if (opts?.directory === "/repo/a") {
            return listCalls === 1 ? firstCall.promise : secondCall.promise
          }
          return {
            ok: true,
            status: 200,
            text: "",
            json: { output: { total: 1, runs: [makeRun("run-b", { name: "Repo B flow" })] } },
          }
        }
        return {
          ok: true,
          status: 200,
          text: "",
          json: { total: 1, runs: [makeRun(String((input as { runID?: string }).runID ?? "run-a"))] },
        }
      },
    }

    const controller = createIolausController({
      rpc: createIolausRpcClient(transport),
      onChange: () => {},
      isServerLive: () => true,
    })

    const p1 = controller.refreshList(scopeA)
    const p2 = controller.refreshList(scopeA)
    await controller.refreshList(scopeB)

    // Resolve newer request for scopeA first, then older request late
    secondCall.resolve({
      ok: true,
      status: 200,
      text: "",
      json: { total: 1, runs: [makeRun("run-a-new", { name: "New A" })] },
    })
    await p2

    firstCall.resolve({
      ok: true,
      status: 200,
      text: "",
      json: { total: 1, runs: [makeRun("run-a-stale", { name: "Stale A" })] },
    })
    await p1

    expect(controller.getScope(scopeA).runs.map((r) => r.runID)).toEqual(["run-a-new"])
    expect(controller.getScope(scopeB).runs.map((r) => r.runID)).toEqual(["run-b"])
    controller.dispose()
  })

  test("disconnect fences in-flight data; an unrelated result never replaces the requested run", async () => {
    const scope = { server: "local", directory: "/repo", sessionId: "ses_one" }
    const pending = deferred<any>()
    const transport: RpcTransport = {
      IsLive: () => true,
      RpcAsync: async (_id, method) => method === "list" ? pending.promise :
        { ok: true, status: 200, text: "", json: { total: 1, runs: [makeRun("unrelated")] } },
    }
    const c = createIolausController({ rpc: createIolausRpcClient(transport), onChange() {}, isServerLive: () => true })
    const read = c.refreshList(scope)
    c.setConnected(false, scope.server)
    pending.resolve({ ok: true, status: 200, text: "", json: { total: 1, runs: [makeRun("old")] } })
    await read
    expect(c.isOffline(scope)).toBe(true)
    expect(c.getScope(scope).runs).toHaveLength(0)
    c.setConnected(true, scope.server)
    await c.refreshDetail(scope, "wanted")
    expect(c.getScope(scope).detailByRunId.size).toBe(0)
    expect(c.getResolvedRun(scope, "wanted")).toBeUndefined()
    c.dispose()
  })

  test("pagination merges older pages without duplicating runs", async () => {
    const scope: ScopeTarget = { server: "local", directory: "/repo/a", sessionId: "ses_1" }
    const transport: RpcTransport = {
      IsLive: () => true,
      RpcAsync: async (_rpcId, method, input) => {
        if (method === "list") {
          const cursor = (input as { cursor?: { runID: string } }).cursor
          const page: DagListView = !cursor
            ? {
                total: 2,
                runs: [makeRun("r2", { updatedAt: 200 })],
                more: true,
                nextCursor: { updatedAt: 200, runID: "r2" },
              }
            : {
                total: 2,
                runs: [makeRun("r2", { updatedAt: 200 }), makeRun("r1", { updatedAt: 100 })],
              }
          return { ok: true, status: 200, text: "", json: { output: page } }
        }
        return { ok: true, status: 200, text: "", json: { total: 2, runs: [makeRun("r2")] } }
      },
    }

    const controller = createIolausController({
      rpc: createIolausRpcClient(transport),
      onChange: () => {},
      isServerLive: () => true,
    })

    await controller.refreshList(scope)
    expect(controller.getScope(scope).runs.map((r) => r.runID)).toEqual(["r2"])
    expect(controller.getScope(scope).nextCursor).toEqual({ updatedAt: 200, runID: "r2" })

    await controller.loadOlder(scope)
    expect(controller.getScope(scope).runs.map((r) => r.runID)).toEqual(["r2", "r1"])
    expect(controller.getScope(scope).pageCount).toBe(2)
    expect(controller.getScope(scope).nextCursor).toBeUndefined()
    controller.dispose()
  })

  test("nativeGatePending blocks local approval and unlocks once subsequent detail clears it", async () => {
    const scope: ScopeTarget = { server: "local", directory: "/repo/a", sessionId: "ses_1" }
    let nativePending = true
    const actionCalls: unknown[] = []

    const transport: RpcTransport = {
      IsLive: () => true,
      RpcAsync: async (_rpcId, method, input) => {
        if (method === "list") {
          return { ok: true, status: 200, text: "", json: { total: 1, runs: [makeRun("r1")] } }
        }
        if (method === "detail") {
          const run = makeRun("r1")
          const nodes = run.nodes.map((n) =>
            n.id === "accept" ? { ...n, ...(nativePending ? { nativeGatePending: true } : {}) } : n,
          )
          return { ok: true, status: 200, text: "", json: { output: { total: 1, runs: [{ ...run, nodes }] } } }
        }
        if (method === "action") {
          actionCalls.push(input)
          const settled = makeRun("r1", {
            status: "completed",
            nodes: makeRun("r1").nodes.map((n) => (n.id === "accept" ? { ...n, status: "completed" } : n)),
          })
          return { ok: true, status: 200, text: "", json: { total: 1, runs: [settled] } }
        }
        return { ok: false, status: 404, text: "not found" }
      },
    }

    const controller = createIolausController({
      rpc: createIolausRpcClient(transport),
      onChange: () => {},
      isServerLive: () => true,
      isScopeActive: (s) => scopeKey(s) === scopeKey(scope),
    })

    await controller.refreshList(scope)
    await controller.refreshDetail(scope, "r1")

    const runWithNative = controller.getResolvedRun(scope, "r1")!
    const gateWithNative = runWithNative.nodes.find((n) => n.id === "accept")!
    expect(gateWithNative.nativeGatePending).toBe(true)

    // Local approval MUST be refused while nativeGatePending is true
    expect(controller.beginGateDecision(scope, runWithNative, gateWithNative, "approve")).toBe(false)
    expect(controller.getInspector().confirm).toBeNull()

    // A dismissal does not change the run's updatedAt or include a run ID.
    controller.setPanelVisible(scope, true)
    nativePending = false
    controller.handleServerEvent({ kind: "hostPromptChanged", server: "local", sessionID: scope.sessionId })
    await Bun.sleep(175)
    const runAfterDismiss = controller.getResolvedRun(scope, "r1")!
    const gateAfterDismiss = runAfterDismiss.nodes.find((n) => n.id === "accept")!
    expect(gateAfterDismiss.nativeGatePending).toBeUndefined()

    expect(controller.beginGateDecision(scope, runAfterDismiss, gateAfterDismiss, "approve")).toBe(true)
    const outcome = await controller.submitGateDecision("Looks good")
    expect(outcome.ok).toBe(true)
    expect(actionCalls.length).toBe(1)
    expect(actionCalls[0]).toEqual({
      sessionID: "ses_1",
      action: "approve",
      runID: "r1",
      generation: 2,
      nodeID: "accept",
      attempt: 1,
      note: "Looks good",
    })
    controller.dispose()
  })

  test("refuses delivery and clears confirmation if route/server switches or disconnects before submit", async () => {
    const scopeA: ScopeTarget = { server: "local", directory: "/repo/a", sessionId: "ses_a" }
    const scopeB: ScopeTarget = { server: "remote:1", directory: "/repo/b", sessionId: "ses_b" }
    let activeScope: ScopeTarget = scopeA
    let actionCalls = 0

    const transport: RpcTransport = {
      IsLive: () => true,
      RpcAsync: async (_rpcId, method) => {
        if (method === "action") {
          actionCalls += 1
          return { ok: true, status: 200, text: "", json: { total: 1, runs: [makeRun("r1")] } }
        }
        return { ok: true, status: 200, text: "", json: { total: 1, runs: [makeRun("r1")] } }
      },
    }

    const controller = createIolausController({
      rpc: createIolausRpcClient(transport),
      onChange: () => {},
      isServerLive: () => true,
      isScopeActive: (s) => scopeKey(s) === scopeKey(activeScope),
    })

    await controller.refreshList(scopeA)
    await controller.refreshDetail(scopeA, "r1")
    const run = controller.getResolvedRun(scopeA, "r1")!
    const gate = run.nodes.find((n) => n.id === "accept")!

    // Start confirm on scopeA, then switch active route to scopeB before submitting
    expect(controller.beginGateDecision(scopeA, run, gate, "reject")).toBe(true)
    activeScope = scopeB
    const switchedResult = await controller.submitGateDecision("Nope")
    expect(switchedResult.ok).toBe(false)
    expect(switchedResult.scopeChanged).toBe(true)
    expect(controller.getInspector().confirm).toBeNull()
    expect(actionCalls).toBe(0)

    // Switch back to scopeA, start confirm, then simulate disconnect
    activeScope = scopeA
    expect(controller.beginGateDecision(scopeA, run, gate, "approve")).toBe(true)
    controller.setConnected(false, scopeA.server)
    expect(controller.isOffline(scopeA)).toBe(true)
    expect(controller.getScope(scopeA).stale).toBe(true)
    expect(controller.getInspector().confirm).toBeNull()
    expect(controller.beginGateDecision(scopeA, run, gate, "approve")).toBe(false)
    expect(actionCalls).toBe(0)

    // Reconnect reconciles visible scope
    controller.setPanelVisible(scopeA, true)
    controller.setConnected(true, scopeA.server)
    expect(controller.isOffline(scopeA)).toBe(false)
    controller.dispose()
  })

  test("stale server rejection does not auto-retry and refreshes latest state; Calls stay read-only", async () => {
    const scope: ScopeTarget = { server: "local", directory: "/repo/a", sessionId: "ses_1" }
    let detailCalls = 0
    let actionCalls = 0

    const transport: RpcTransport = {
      IsLive: () => true,
      RpcAsync: async (_rpcId, method) => {
        if (method === "detail") {
          detailCalls += 1
          return { ok: true, status: 200, text: "", json: { total: 1, runs: [makeRun("r1")] } }
        }
        if (method === "action") {
          actionCalls += 1
          return {
            ok: false,
            status: 400,
            text: "",
            json: {
              _tag: "RpcError",
              type: "rejected",
              message: "stale_attempt: attempt changed",
              data: { reason: "stale_attempt: attempt changed", code: "stale_attempt" },
            },
          }
        }
        return { ok: true, status: 200, text: "", json: { total: 1, runs: [makeRun("r1")] } }
      },
    }

    const controller = createIolausController({
      rpc: createIolausRpcClient(transport),
      onChange: () => {},
      isServerLive: () => true,
    })

    await controller.refreshList(scope)
    await controller.refreshDetail(scope, "r1")
    const beforeDetailCalls = detailCalls

    const run = controller.getResolvedRun(scope, "r1")!
    const gate = run.nodes.find((n) => n.id === "accept")!
    expect(controller.beginGateDecision(scope, run, gate, "approve")).toBe(true)

    const outcome = await controller.submitGateDecision()
    expect(outcome.ok).toBe(false)
    expect(outcome.stale).toBe(true)
    expect(actionCalls).toBe(1) // Never auto-retried!
    expect(detailCalls).toBeGreaterThan(beforeDetailCalls) // Refreshed from server!

    // Calls (observed runs) never allow gate decisions
    const observedRun = makeRun("call-1", { observed: true })
    expect(controller.beginGateDecision(scope, observedRun, observedRun.nodes[1], "approve")).toBe(false)

    // Worktrees tab cannot be activated when homeRepo references == 0
    controller.setTab(scope, "worktrees")
    expect(controller.getScope(scope).tab).toBe("flows")

    controller.dispose()
  })

  test("child session navigation opens native tab and reports clear error when unavailable", async () => {
    const scope: ScopeTarget = { server: "local", directory: "/repo/a", sessionId: "ses_1" }
    const opened: Array<{ sessionID: string; directory?: string }> = []
    let allowOpen = true

    const controller = createIolausController({
      rpc: createIolausRpcClient({
        IsLive: () => true,
        RpcAsync: async () => ({ ok: true, status: 200, text: "", json: { total: 1, runs: [makeRun("r1")] } }),
      }),
      onChange: () => {},
      isServerLive: () => true,
      openSessionTab: (_s, sessionID, directory) => {
        if (!allowOpen) return false
        opened.push({ sessionID, directory })
        return true
      },
    })

    const run = makeRun("r1")
    expect(controller.openChildSession(scope, run, run.nodes[0])).toBe(true)
    expect(opened).toEqual([{ sessionID: "ses_child_1", directory: undefined }])

    // Gate has no child session
    expect(controller.openChildSession(scope, run, run.nodes[1])).toBe(false)
    expect(controller.getInspector().sessionError).toBe("gate")

    // Host refuses opening tab
    allowOpen = false
    expect(controller.openChildSession(scope, run, run.nodes[0])).toBe(false)
    expect(controller.getInspector().sessionError).toBe("failed:ses_child_1")

    controller.dispose()
  })

  test("coalesces bursty server events, filters by scope, and cleans up timers on dispose", async () => {
    const scope: ScopeTarget = { server: "local", directory: "/repo/a", sessionId: "ses_1" }
    let listCalls = 0
    let changeEvents = 0

    const controller = createIolausController({
      rpc: createIolausRpcClient({
        IsLive: () => true,
        RpcAsync: async (_rpcId, method) => {
          if (method === "list") listCalls += 1
          return { ok: true, status: 200, text: "", json: { total: 1, runs: [makeRun("r1")] } }
        },
      }),
      onChange: () => {
        changeEvents += 1
      },
      isServerLive: () => true,
      coalesceMs: 25,
    })

    controller.setPanelVisible(scope, true)
    await Bun.sleep(10)
    const baseline = listCalls

    // Event for another session must be ignored
    const foreign = parseIolausServerEvent({
      type: "rpc.iolaus-dag.updated",
      serverId: "local",
      directory: "/repo/a",
      data: { sessionID: "ses_other", runID: "r99", sequence: 1, type: "node.started" },
    })
    expect(foreign?.kind).toBe("updated")
    controller.handleServerEvent(foreign!)

    // 5 bursty events for our scope coalesce into 1 refresh
    for (let i = 0; i < 5; i++) {
      const ev = parseIolausServerEvent({
        type: "rpc.iolaus-dag.updated",
        serverId: "local",
        directory: "/repo/a",
        data: { sessionID: "ses_1", runID: "r1", sequence: i, type: "node.started" },
      })
      controller.handleServerEvent(ev!)
    }

    await Bun.sleep(60)
    expect(listCalls).toBe(baseline + 1)

    // Schedule another event, then dispose before coalesce fires -> zero leaked callbacks!
    const beforeDispose = changeEvents
    controller.handleServerEvent({
      kind: "updated",
      server: "local",
      directory: "/repo/a",
      sessionID: "ses_1",
      runID: "r1",
    })
    controller.dispose()
    await Bun.sleep(60)
    expect(changeEvents).toBe(beforeDispose)
  })
})
