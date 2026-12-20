import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { join } from "node:path"

// Only called by qa-desktop with its disposable loopback host. The Rune shell
// exposes accessibility nodes over a canvas; send pointer events to their bounds.
export async function checkWeb({ url, password, sandbox, definition }) {
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/)
  const session = `iolaus-web-${process.pid}`
  const browser = (...args) => {
    const run = spawnSync("agent-browser", ["--session", session, ...args], {
      encoding: "utf8", timeout: 30000, cwd: sandbox,
    })
    // Never print CLI arguments or captured headers on authentication failure.
    assert.equal(run.status, 0, `agent-browser ${args[0]} failed: ${run.error?.code ?? run.status}`)
    return run.stdout.trim()
  }
  const waitText = text => browser("wait", "--text", text, "--timeout", "15000")
  const clickButton = label => {
    const row = browser("snapshot", "-i").split("\n").find(line => line.includes(`button "${label}"`))
    const ref = row?.match(/ref=(e\d+)/)?.[1]
    assert.ok(ref, `Missing button: ${label}`)
    const [x, y, width, height] = browser("get", "box", `@${ref}`).split("\n").map(line => Number(line.split(":")[1]))
    browser("mouse", "move", String(x + width / 2), String(y + height / 2))
    browser("mouse", "down", "left")
    browser("mouse", "up", "left")
  }
  const waitRole = async label => {
    const end = Date.now() + 10000
    while (Date.now() < end) {
      if (browser("snapshot", "-i").includes(label)) return
      await new Promise(resolve => setTimeout(resolve, 120))
    }
    throw Error(`Missing Web control: ${label}`)
  }
  const search = async text => {
    browser("press", process.platform === "darwin" ? "Meta+k" : "Control+k")
    await waitRole('listbox "Search files, commands, and sessions"')
    browser("keyboard", "type", text)
    await waitRole(`option "${text}" [selected`)
    browser("press", "Enter")
  }
  let verified = false
  try {
    const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
    browser("--webgpu", "--headers", JSON.stringify({ authorization }), "open", url)
    waitText('Enable plugin "Iolaus"?')
    assert.match(browser("snapshot"), /server-rpc/)
    clickButton("Enable")
    waitText("New session")
    await search("Iolaus QA owner")
    waitText("QA_START")
    await search("Iolaus: Toggle panel")
    waitText(definition.name)
    assert.equal(browser("eval", `performance.getEntriesByType('resource').some(r => {
      const u = new URL(r.name); return u.pathname === '/api/plugin/gui' && u.searchParams.get('include') === 'files'
    })`), "true")
    const label = `${definition.nodes[0].title} (Done)`
    await waitRole(`button "${label}"`)
    // The side pane animates in; wait for the canvas hit target to settle.
    await new Promise(resolve => setTimeout(resolve, 400))
    clickButton(label)
    await waitRole('tab "Task"')
    browser("press", "t")
    waitText(definition.nodes[0].prompt)
    browser("screenshot", join(sandbox, "web-inspector.png"))
    verified = true
  } finally {
    try { browser("close") } catch (error) {
      if (verified) throw error
      console.warn("Could not close the isolated QA browser after a failed check")
    }
  }
}
