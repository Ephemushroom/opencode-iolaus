export interface HomeRepoSession {
  readonly agent?: string
  readonly parentID?: string
  readonly metadata?: Readonly<Record<string, unknown>>
  readonly location?: { readonly directory: string }
}

export async function homeRepoMutationAncestry(sessionID: string, get: (sessionID: string) => Promise<HomeRepoSession>) {
  const ancestry: { sessionID: string; session: HomeRepoSession }[] = []
  const seen = new Set<string>()
  let current = sessionID
  for (let depth = 0; depth <= 8; depth++) {
    if (seen.has(current)) throw new Error("Caller ancestry contains a cycle")
    seen.add(current)
    const session = await get(current)
    if (!session) throw new Error("Caller ancestry is unavailable")
    if (session.metadata?.iolaus_dag_node !== undefined || session.metadata?.iolaus_dag_run !== undefined) {
      throw new Error("Scheduled Flow children and their descendants cannot mutate Home Repo worktrees or bindings")
    }
    ancestry.push({ sessionID: current, session })
    if (session.parentID === undefined) return ancestry
    if (!session.parentID) throw new Error("Caller ancestry is unavailable")
    current = session.parentID
  }
  throw new Error("Caller ancestry exceeds eight parent edges")
}
