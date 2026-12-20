import type {
  DagListCursor,
  DagListView,
  DagView,
  HomeRepoView,
  ScopeTarget,
} from "./types"

export const IOLAUS_RPC_ID = "iolaus-dag"
export const IOLAUS_EVENT_PREFIX = "rpc.iolaus-dag."

export interface RpcFailure {
  readonly ok: false
  readonly message: string
  readonly code?: string
  readonly status: number
  readonly stale: boolean
}

export interface RpcSuccess<T> {
  readonly ok: true
  readonly data: T
}

export type RpcResult<T> = RpcSuccess<T> | RpcFailure

export interface RpcRequestOptions {
  readonly server?: string
  readonly directory?: string
  readonly headers?: Record<string, string>
  readonly timeout?: number
}

export interface RpcResponse<T = unknown> {
  readonly ok: boolean
  readonly status: number
  readonly json?: T
  readonly text: string
  readonly error?: string
}

export interface RpcServerEvent<T = unknown> {
  readonly type: string
  readonly data: T
  readonly serverId: string
  readonly server?: string
  readonly directory?: string
}

export interface RpcTransport {
  RpcAsync(
    rpcId: string,
    method: string,
    input?: Record<string, unknown>,
    options?: RpcRequestOptions,
  ): Promise<RpcResponse<unknown>>
  IsLive(): boolean
}

export function unwrapRpcPayload<T>(raw: unknown): T | undefined {
  if (raw === null || raw === undefined) return undefined
  if (typeof raw === "object" && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>
    if (
      Object.prototype.hasOwnProperty.call(record, "output") &&
      !Object.prototype.hasOwnProperty.call(record, "runs") &&
      !Object.prototype.hasOwnProperty.call(record, "repositories") &&
      !Object.prototype.hasOwnProperty.call(record, "homeRoot")
    ) {
      return record.output as T
    }
  }
  return raw as T
}

function isStaleOrConflict(code: string | undefined, message: string): boolean {
  if (code) {
    const lower = code.toLowerCase()
    if (
      lower.includes("stale") ||
      lower.includes("conflict") ||
      lower.includes("generation") ||
      lower.includes("attempt") ||
      lower.includes("not_waiting") ||
      lower.includes("already")
    ) {
      return true
    }
  }
  return /\b(?:stale|conflict|generation|attempt|already decided|already settled|not waiting)\b/i.test(message)
}

export function extractRpcFailure(res: Pick<RpcResponse<unknown>, "status" | "json" | "text" | "error">): RpcFailure {
  let message = ""
  let code: string | undefined
  const body = res.json
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const obj = body as Record<string, unknown>
    const data = obj.data && typeof obj.data === "object" && !Array.isArray(obj.data)
      ? (obj.data as Record<string, unknown>)
      : undefined
    if (typeof data?.code === "string") code = data.code
    else if (typeof obj.code === "string") code = obj.code
    else if (typeof obj.type === "string") code = obj.type

    if (typeof data?.reason === "string" && data.reason.trim()) message = data.reason.trim()
    else if (typeof obj.message === "string" && obj.message.trim()) message = obj.message.trim()
    else if (typeof obj.error === "string" && obj.error.trim()) message = obj.error.trim()
  }
  if (!message && typeof res.error === "string" && res.error.trim()) {
    message = res.error.trim()
  }
  if (!message && typeof res.text === "string" && res.text.trim()) {
    message = res.text.trim().slice(0, 300)
  }
  if (!message) {
    message = res.status ? `HTTP ${res.status}` : "Server unreachable"
  }
  return {
    ok: false,
    message,
    ...(code ? { code } : {}),
    status: res.status,
    stale: isStaleOrConflict(code, message),
  }
}

export interface GateDecisionInput {
  readonly runID: string
  readonly generation: number
  readonly nodeID: string
  readonly attempt: number
  readonly action: "approve" | "reject"
  readonly note?: string
}

export interface HomeRepoRequestOptions {
  readonly includeDirty?: boolean
  readonly preview?: boolean
  readonly cachedRegistry?: boolean
}

export interface IolausRpcClient {
  list(scope: ScopeTarget, cursor?: DagListCursor): Promise<RpcResult<DagListView>>
  snapshot(scope: ScopeTarget, runID?: string): Promise<RpcResult<DagView>>
  detail(scope: ScopeTarget, runID: string): Promise<RpcResult<DagView>>
  homeRepo(scope: ScopeTarget, opts?: HomeRepoRequestOptions): Promise<RpcResult<HomeRepoView>>
  decideGate(scope: ScopeTarget, input: GateDecisionInput): Promise<RpcResult<DagView>>
}

function requestOptions(scope: ScopeTarget): RpcRequestOptions {
  return {
    ...(scope.server ? { server: scope.server } : {}),
    ...(scope.directory ? { directory: scope.directory } : {}),
  }
}

export function createIolausRpcClient(transport: RpcTransport): IolausRpcClient {
  async function call<T>(scope: ScopeTarget, method: string, input: Record<string, unknown>): Promise<RpcResult<T>> {
    try {
      const res = await transport.RpcAsync(
        IOLAUS_RPC_ID,
        method,
        input,
        requestOptions(scope),
      )
      if (!res.ok) return extractRpcFailure(res)
      const payload = unwrapRpcPayload<T>(res.json)
      if (payload === undefined) {
        return { ok: false, message: "Empty RPC response", status: res.status, stale: false }
      }
      return { ok: true, data: payload }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
        status: 0,
        stale: false,
      }
    }
  }

  return {
    list(scope, cursor) {
      return call<DagListView>(scope, "list", {
        sessionID: scope.sessionId,
        ...(cursor ? { cursor } : {}),
      })
    },

    snapshot(scope, runID) {
      return call<DagView>(scope, "snapshot", {
        sessionID: scope.sessionId,
        ...(runID ? { runID } : {}),
      })
    },

    detail(scope, runID) {
      return call<DagView>(scope, "detail", {
        sessionID: scope.sessionId,
        runID,
      })
    },

    homeRepo(scope, opts) {
      return call<HomeRepoView>(scope, "homeRepo", {
        sessionID: scope.sessionId,
        ...(opts?.includeDirty !== undefined ? { includeDirty: opts.includeDirty } : {}),
        ...(opts?.preview !== undefined ? { preview: opts.preview } : {}),
        ...(opts?.cachedRegistry !== undefined ? { cachedRegistry: opts.cachedRegistry } : {}),
      })
    },

    decideGate(scope, input) {
      const trimmedNote = input.note?.trim()
      return call<DagView>(scope, "action", {
        sessionID: scope.sessionId,
        action: input.action,
        runID: input.runID,
        generation: input.generation,
        nodeID: input.nodeID,
        attempt: input.attempt,
        ...(trimmedNote ? { note: trimmedNote.slice(0, 4000) } : {}),
      })
    },
  }
}

export interface ParsedIolausEvent {
  readonly kind: "updated" | "hostPromptChanged" | "homeRepoChanged"
  readonly server: string
  readonly directory?: string
  readonly sessionID?: string
  readonly runID?: string
  readonly homeRoot?: string
}

export function parseIolausServerEvent(event: RpcServerEvent<unknown>): ParsedIolausEvent | undefined {
  if (!event.type.startsWith(IOLAUS_EVENT_PREFIX) || !event.serverId || (event.server && event.server !== event.serverId)) return undefined
  const suffix = event.type.slice(IOLAUS_EVENT_PREFIX.length)
  if (suffix !== "updated" && suffix !== "hostPromptChanged" && suffix !== "homeRepoChanged") {
    return undefined
  }
  const data = event.data && typeof event.data === "object" && !Array.isArray(event.data)
    ? (event.data as Record<string, unknown>)
    : {}
  return {
    kind: suffix,
    server: event.serverId,
    ...(event.directory ? { directory: event.directory } : {}),
    ...(typeof data.sessionID === "string" ? { sessionID: data.sessionID } : {}),
    ...(typeof data.runID === "string" ? { runID: data.runID } : {}),
    ...(typeof data.homeRoot === "string" ? { homeRoot: data.homeRoot } : {}),
  }
}
