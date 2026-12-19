// Native layout probes. Only the test copy of the entry module receives the
// synthetic RPC transport; panels and dialogs are the actual built components.
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import assert from "node:assert/strict"

const source = resolve(import.meta.dirname, "../dist/gui")
const root = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-layout-")))
const binary = process.env.QA_DESKTOP_BIN || "/Applications/OpenCode.app/Contents/MacOS/OpenCode"
console.log(root)
const names = ["梳理请求链路与协议边界", "注入追踪头并补充回归测试", "网关日志关联与重试策略", "跨仓验证与兼容性评审", "人工验收"]
const models = ["google/gemini-2.5-flash", "anthropic/claude-sonnet-4-5", "openai/gpt-5.5"]
const branches = [[], [0], [0], [1, 2], [3]]
const merge = [[], [], [], [0, 1, 2]]
const tap = (key, t = .85) => ({ type: "tap", key, t })
const cases = {
  parallel: { edges: names.map(() => []), size: "1400x860" },
  inspect: { edges: merge, size: "1920x1040", inspect: true },
  reading: { edges: merge, size: "1440x920", inspect: true, events: [tap("inspector:toggle-map")] },
  resize: { edges: merge, size: "1920x1040", inspect: true, events: [{type:"drag", x:774, y:340, dx:150, dy:0, t:.85, dur:.25}] },
  zoom: { edges: merge, size: "1920x1040", inspect: true, events: [tap("insp:qa-run:in")] },
  fit: { edges: merge, size: "1920x1040", inspect: true, events: [tap("insp:qa-run:out"), tap("insp:qa-run:fit",1.25)] },
  skip: { edges: [[], [0], [1], [0,2]], size: "1400x920" },
  graph: { edges: branches, size: "1160x960" },
  narrow: { edges: branches, size: "980x800", inspect: true },
  drill: { edges: merge, size: "720x810", inspect: true, events: [tap("inspector:back-to-path")] },
  pan: { edges: merge, size: "980x800", inspect: true, events: [{type:"move", x:160, y:234,t:.8},{type:"scroll", x:160,y:234,dx:-400,dy:0,t:.9,dur:.25}] },
  select: { edges: branches, size: "1420x960", events: [tap("panel:qa-run:node:n2")] },
  long: { size: "730x720", worktrees: true },
  worktrees: { size: "1440x920", worktrees: true },
  fold: { size: "1400x860", worktrees: true, events: [tap("worktrees:collapse-all"),tap("worktrees:refresh",1.1)] },
  group: { size: "1400x860", worktrees: true, events: [tap("worktrees:toggle:/mock/.git")] },
  return: { size: "1400x860", worktrees: true, events: [tap("worktrees:toggle:/mock/.git",.68), tap("wt:/next/.git:/next",.95), tap("worktree:close",1.32)] },
  expand: { size: "1400x860", worktrees: true, events: [tap("worktrees:collapse-all"),tap("worktrees:expand-all",1.2)] },
  toggle: { size: "1400x860", worktrees: true, events: [tap("worktrees:toggle:/mock/.git"),tap("tab-warnings",1.2)] },
  scroll: { size: "1440x920", worktrees: true, events: [{type:"move",x:711,y:538,t:.75},{type:"scroll", x:711,y:538,dy:-300,t:.9,dur:.3}] },
}
const repo = { alias: "sample", commonDir: "/mock/.git", mainRoot: "/mock", containerDir: "/mock-wt", prodBranch: "main", staleBindings: [],
  worktrees: [{ role: "main", branch: "main", path: "/mock", dirtyCount: 18, bindings: [], claims: [],
    changes: Array.from({ length: 18 }, (_, i) => ({ path: `src/features/workspace/component-${i}.ts`, status: "M" })) },
  { role: "linked", branch: "feature/desktop-layout", path: "/mock-wt/desktop-layout", bindings: [], claims: [], dirtyCount: 0 }],
}
function probe(name, spec) {
  const dir = join(root, name)
  const plugin = join(dir, "plugins/iolaus")
  mkdirSync(dir)
  cpSync(source, plugin, { recursive: true })
  const gate = spec.edges === branches
  const run = { name: "Hermes · 请求追踪", runID: "qa-run", status: gate ? "paused" : "completed", generation: 1, createdAt: 1000, updatedAt: 167000,
    nodes: (spec.edges || [[]]).map((deps, i) => ({ id: `n${i}`, title: !gate && i === 4 ? "准备离线浏览与操作验证" : names[i], agent: ["explore", "visual-engineering", "deep-high", "momus", "deep-low"][i], model: models[i % 3],
      kind: gate && i === 4 ? "gate" : "agent", dependsOn: deps.map(k => `n${k}`), status: gate && i === 4 ? "waiting_approval" : "completed", attempt: 1,
      ...(gate && i === 4 ? { prompt: "请确认是否接受本轮改动。" } : { result: JSON.stringify({ text: "**请求链路**\n\n同一逻辑请求的重试应复用追踪 ID。\n\n- 插件负责在首次发送前生成 ID。\n- 网关负责旧客户端兼容。" }), timeline: [{ type: "node.started", createdAt: 1000 }, { type: "node.completed", createdAt: 19000 + i * 13000 }] }),
      ...(i === 3 ? { review: { round: 1, verdict: "pass" } } : {}),
    })) }
  const path = join(plugin, "init.ts")
  const entry = readFileSync(path, "utf8")
  const sample = structuredClone(repo)
  if (name === "long") {
    sample.worktrees[0].path = "/workspace/" + "deeply-nested-folder/".repeat(10) + "checkout"
    sample.worktrees[0].bindings = [{scopeKind:"task",scopeKey:"issue-".repeat(33),stale:false}]
    sample.worktrees[0].changes[0].path = "workspace/".repeat(18) + "module.ts"
  }
  const additional = { ...repo, alias: "other", commonDir: "/next/.git", mainRoot: "/next", worktrees: [{ role: "main", branch: "stable", path: "/next", dirtyCount: 0, bindings: [], claims: [] }] }
  const replacement = `const fixture=${JSON.stringify(run)};const repo=${JSON.stringify(sample)}
    fixture.createdAt=System.Now()-166000;fixture.updatedAt=System.Now()-46000
    const reply=async()=>({ok:true,data:{total:1,homeRepo:{references:2,bindings:0},runs:[fixture]}})
    const rpc={list:reply,detail:reply,homeRepo:async()=>({ok:true,data:{homeRoot:'/mock',isHomeRepo:true,syncStatus:'ok',repositories:[repo,${JSON.stringify(additional)}],observedAt:1}})}`
  const start = `setTimeout(()=>{const scope=routedScope();if(!scope)return;Layout.OpenPanel('main');controller.refreshList(scope)
    ${spec.worktrees ? `setTimeout(()=>{controller.setTab(scope,'worktrees');${["worktrees", "scroll", "long"].includes(name) ? `setTimeout(()=>controller.openWorktreeModal(scope,buildRepoRows(repo)[0].id),120)` : ""}},150)` : spec.inspect ? `setTimeout(()=>controller.openInspector(scope,fixture.runID,'n0'),350)` : ""}
  },200)`
  assert.ok(entry.includes("const rpc = createIolausRpcClient(Server)") && entry.includes("ctx.BindHotState"))
  writeFileSync(path, `import {buildRepoRows} from './view-model'\n` + entry.replace("const rpc = createIolausRpcClient(Server)", replacement).replace("ctx.BindHotState", start + "\n ctx.BindHotState"))
  const out = join(dir, "view")
  const env = { HOME: dir, TMPDIR: dir, RUNE_DIRS_ROOT: dir + "/rune", XDG_CONFIG_HOME: dir + "/cfg", XDG_DATA_HOME: dir + "/data", XDG_CACHE_HOME: dir + "/cache", XDG_STATE_HOME: dir + "/state", PATH: "/usr/bin:/bin" }
  const args = ["--plugin-dir", dir + "/plugins", "--plugins-eager", "--session", "ses_demo", "--scene", "session", "--tree", out + ".json", "--snap", out + ".png", "--size", spec.size, "--scale", "1", "--at", "1.6", "--theme", name === "graph" ? "dark" : "light"]
  if (spec.events) {
    writeFileSync(out + "-input.json", JSON.stringify({events:spec.events}))
    args.push("--script", out + "-input.json")
  }
  execFileSync(binary, args, { env, cwd: dir, stdio: "pipe", timeout: 15000 })
  const tree = JSON.parse(readFileSync(out + ".json", "utf8"))
  assert.deepEqual(tree.warnings.filter(v => v.includes("iolaus")), [])
  const elements = tree.elements
  const dialog = elements.find(n => n.key?.startsWith("plugin-dialog-iolaus."))?.rect
  const cards = elements.filter(n => n.key?.startsWith((spec.inspect ? "insp" : "panel") + ":qa-run:node:"))
  const reader = elements.find(n => n.key === "reader-root")?.rect
  const rows = new Set(cards.map(c => c.rect[1]))
  console.log(name, JSON.stringify({ dialog, reader, nodes: cards.length, rows: rows.size, card: cards[0]?.rect }))
  const canvas = elements.find(e => e.key === (spec.inspect ? "insp" : "panel") + ":qa-run:canvas")?.rect
  for (const { rect: [x,y,w,h] } of cards) {
    assert.ok(canvas && x >= canvas[0] && x+w <= canvas[0]+canvas[2]+1 && y >= canvas[1] && y+h <= canvas[1]+canvas[3]+1, "card outside canvas")
  }
  if (name === "pan") {
    const viewport = elements.find(e => e.key === "insp:qa-run:viewport").rect
    assert.ok(canvas[0] < viewport[0] && cards[2].rect[0]+cards[2].rect[2] < viewport[0]+viewport[2], "horizontal pan failed")
  } else if (name === "select") {
    assert.ok(dialog && elements.some(e => e.path.includes("plugin-dialog") && e.text === names[2]), "canvas intercepted card press")
  } else if (name === "drill") {
    assert.ok(dialog && !reader && cards.length === 4, "narrow path unavailable")
  } else if (name === "long") {
    assert.ok(dialog && elements.some(e => e.key === "worktree:close"))
    for (const n of elements.filter(e => e.path.includes("plugin-dialog") && e.text?.length > 100)) {
      assert.ok(n.rect[0] + n.rect[2] <= dialog[0]+dialog[2] && n.rect[3] > 18, `long text clipped: ${n.rect}`)
    }
  } else if (name === "reading") {
    assert.ok(reader?.[2] > 1300 && !canvas, "reader did not expand")
  } else if (name === "scroll") {
    const last = elements.find(e => e.key === "chg:17")
    assert.ok(last && last.rect[1] < 745 && elements.some(e => e.key === "worktree:close" && e.rect[1] > 745), "scroll or footer failed")
  } else if (name === "worktrees") {
    const label = elements.find(n => n.text === "@sample" && n.path.includes("plugin-dialog"))
    assert.ok(dialog?.[2] >= 800 && dialog[3] >= 600 && label && label.rect[1] < dialog[1] + dialog[3], "clipped worktree body")
  } else if (spec.worktrees) {
    const groups = elements.filter(e => e.key?.startsWith("worktrees:toggle:"))
    const wt = elements.filter(e => e.key?.startsWith("wt:"))
    assert.equal(groups.length, name === "toggle" ? 1 : 2)
    assert.equal(wt.length, name === "expand" ? 3 : name === "group" || name === "return" ? 1 : 0)
    if (name === "return" || name === "group") assert.equal(wt[0].key, "wt:/next/.git:/next")
    assert.ok(!dialog, "worktree details should be closed")
    assert.ok(elements.some(e => e.text?.includes("⚠ 1")), "warning lost on collapse")
  } else if (name === "parallel") {
    assert.ok(rows.size === 2 && cards.length === 5 && cards[0].rect[2] >= 200, "parallel titles squeezed into one row")
  } else if (spec.inspect) {
    assert.ok(dialog && dialog[2] >= tree.viewport[0] * .9 && reader && cards.length === spec.edges.length, "small dialog or graph replaced by a list")
    if (name === "zoom") assert.ok(cards[0].rect[2] > 230, "zoom not applied")
    if (name === "fit") assert.ok(cards[0].rect[2] > 210 && cards[0].rect[2] < 225, "fit not restored")
    if (name === "resize") assert.ok(reader[0] > 880 && canvas[2] > 830, "split did not update canvas")
  } else if (name === "graph") assert.equal(cards.length, 5)
  else if (name === "skip") assert.equal(cards.length, 4)
}
for (const [name, spec] of Object.entries(cases)) {
  if (process.argv.length > 2 && !process.argv.slice(2).includes(name)) continue
  try { probe(name, spec) } catch (e) { console.error(name, e.message.slice(0, 350)); process.exitCode = 1 }
}
