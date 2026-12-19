import { expect, test } from "bun:test"
import { runDialogReviewSummary as terminalReview } from "../src/tui/view"
import { runDialogReviewSummary as desktopReview, settledCount } from "../gui/view-model"
import { MODEL_ICONS, resolveModelFamily as terminalModel } from "../src/tui/model-icons"
import { MODEL_ICON_META, MODEL_ICON_PNG, resolveModelFamily as desktopModel } from "../gui/model-icons.generated"

// The two hosts cannot load each other's rendering modules. Compare their public
// decisions on the same inputs rather than snapshotting labels or CSS.
test("the desktop recognizes terminal model aliases and uses the same themed assets", () => {
  expect(Object.keys(MODEL_ICON_META).sort()).toEqual(Object.keys(MODEL_ICONS).sort())
  for (const [id, spec] of Object.entries(MODEL_ICONS)) {
    for (const mode of ["light", "dark"]) {
      expect(MODEL_ICON_PNG[id][mode] ?? MODEL_ICON_PNG[id].light).toBe(Buffer.from(spec.png(mode)).toString("base64"))
    }
    expect(MODEL_ICON_META[id].glyph).toBe(spec.glyph)
  }
  for (const model of ["proxy-codex/gpt-5.5#high", "openai/claude-sonnet", "proxy/google/Gemini-3", "kimi/k3", "zai/glm-5", "unknown"]) {
    expect(desktopModel(model)).toBe(terminalModel(model))
  }
})

test("a later or parallel review wave has the same verdict and round in both clients", () => {
  const states = ["pending", "ready", "starting", "running", "waiting_input", "waiting_approval", "failed", "cancelled", "skipped", "reused", "completed"]
  const projected = value => value && [value.state, value.round, value.totalRounds, value.variant]
  for (const status of states) for (const verdict of [undefined, "pass", "fail"]) {
    const run = { reviewRounds: 3, nodes: [
      { id: "old", dependsOn: [], status: "completed", review: { round: 3, verdict: "fail" } },
      { id: "left", dependsOn: ["old"], status: "completed", review: { round: 2, verdict: "pass" } },
      { id: "right", dependsOn: ["old"], status, review: { round: 2, verdict } },
      { id: "gate", dependsOn: ["left", "right"], status: "waiting_approval", kind: "gate" },
    ] }
    expect(projected(desktopReview(run))).toEqual(projected(terminalReview(run)))
    expect(settledCount(run)).toBe(["completed", "skipped", "reused"].includes(status) ? 3 : 2)
    expect(desktopReview({ ...run, observed: true })).toBeUndefined()
  }
})
