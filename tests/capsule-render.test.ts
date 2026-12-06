import { expect, test } from "bun:test"

test("capsules stay inside adjacent cards, upgrade reactively, paint exact surfaces and clean up", async () => {
  const child = Bun.spawn([process.execPath, "--preload", "@opentui/solid/preload", "tests/fixtures/capsule-render.tsx"], { cwd: process.cwd(), stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
  expect(stdout).toContain("CAPSULE_RENDER_PASS")
  expect(stdout).toContain("CAPSULE_CARD_LAYOUTS_PASS 1440")
  expect(stdout).toContain("CAPSULE_ICON_COLORS_PASS")
  expect(stdout).toContain("CAPSULE_TEXT_LAYOUTS_PASS 32")
  expect(stdout).toContain("CAPSULE_COMPACT_LAYOUTS_PASS 10")
}, 45000)
