import { expect, test } from "bun:test"

for (const fixture of ["flow-graph-render", "dialog-actions", "run-chrome-render", "list-chrome-render", "node-details-render", "homerepo-dialog-render", "sidebar-render", "sidebar-placements", "team-dashboard-render"]) {
  test(`${fixture}: extracted dialog behavior remains stable`, async () => {
    const child = Bun.spawn([process.execPath, "--preload", "@opentui/solid/preload", `tests/fixtures/${fixture}.tsx`], { cwd: process.cwd(), stdout: "pipe", stderr: "pipe" })
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
    expect(stdout).toContain("PASS")
  }, 30000)
}
