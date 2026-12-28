export interface Member {
  id: string
  agent: string
}

export interface TaskSpec {
  id: string
  title: string
  assignee?: string
  dependsOn?: string[]
}

export interface Task extends TaskSpec {
  status: "ready" | "blocked" | "working" | "done"
  owner?: string
  report?: string
  interrupted?: true
  runID?: string
  attempt?: number
}

export interface TeamMessage {
  from: string
  to: string
  text: string
  at: number
}

export interface TeamBoard {
  id: string
  goal: string
  status: "active" | "completed" | "cancelled"
  members: Member[]
  tasks: Task[]
  messages: TeamMessage[]
}

export interface TeamView extends TeamBoard {
  runs: { runID: string; status: string; members: { id: string; status: string }[] }[]
}
