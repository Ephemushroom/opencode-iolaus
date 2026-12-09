import { expect, test } from "bun:test"

test("native compat host renders dialogs and owns keyboard focus without OpenTUI resources", async () => {
  const child = Bun.spawn([process.execPath, "--preload", "@opentui/solid/preload", "tests/fixtures/native-compat.tsx"], { cwd: process.cwd(), stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
  expect(stdout).toContain("NATIVE_COMPAT_PASS")
}, 30000)

for (const mode of ["numeric", "inert", "missing", "nonfinite", "no-bun"]) {
  test(`cell widths: ${mode}`, async () => {
    const child = Bun.spawn([process.execPath, "tests/fixtures/measure-cell-width.ts", mode], { cwd: process.cwd(), stdout: "pipe", stderr: "pipe" })
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
    expect(stdout).toContain("MEASURE_CELL_WIDTH_PASS")
  })
}
