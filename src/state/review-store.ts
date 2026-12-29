import { openDatabase } from "./database"
import type { compareSnapshots, ReviewSnapshot } from "../review/snapshot"
import type { NativeDecision } from "../review/contract"
import type { reviewEvidence } from "../dag/inputs"

export interface NativeReview {
  turn: string
  dispatch?: string
  paths: string[]
  /** Only known risk labels, never raw code, paths copied from a prompt or tool output. */
  signals?: string[]
  outside?: boolean
  coverageGap?: boolean
  before: ReviewSnapshot
  evidence?: ReturnType<typeof reviewEvidence>
  previous?: NativeDecision
  delta?: ReturnType<typeof compareSnapshots> & { priorHead?: string }
}

/** No transcript, commands or file contents. The host remains the authority on ancestry. */
export class ReviewStore {
  private readonly db
  constructor(path: string) {
    this.db = openDatabase(path)
    this.db.exec(`CREATE TABLE IF NOT EXISTS native_reviews (
      owner TEXT NOT NULL, child TEXT NOT NULL, directory TEXT NOT NULL, turn TEXT NOT NULL,
      record_json TEXT NOT NULL, PRIMARY KEY(owner,child,directory))`)
  }
  get(owner: string, child: string, directory: string): NativeReview | undefined {
    const row = this.db.query<{record_json: string}, string[]>("SELECT record_json FROM native_reviews WHERE owner=? AND child=? AND directory=?").get(owner, child, directory)
    if (row) return JSON.parse(row.record_json)
  }
  begin(owner: string, child: string, directory: string, previousTurn: string | undefined, record: NativeReview) {
    this.db.run(`INSERT INTO native_reviews VALUES (?,?,?,?,?) ON CONFLICT(owner,child,directory) DO UPDATE SET
      turn=excluded.turn, record_json=excluded.record_json WHERE native_reviews.turn=? AND native_reviews.turn<>excluded.turn`,
    [owner, child, directory, record.turn, JSON.stringify(record), previousTurn ?? null])
    const saved = this.get(owner, child, directory)
    return saved?.turn === record.turn ? saved : undefined
  }
  markGap(owner: string, child: string, directory: string, record: NativeReview) {
    this.db.run(`UPDATE native_reviews SET record_json=? WHERE owner=? AND child=? AND directory=? AND turn=?`,
      [JSON.stringify({ ...record, coverageGap: true }), owner, child, directory, record.turn])
  }
  close() { this.db.close() }
}
