import { expect, test } from "bun:test"
import { appearanceFiles, themeSettings } from "../src/workspace/appearance"

const appearance = ".obsidian/appearance.json"
test("Minimal owns layout, headings and code without any custom CSS", () => {
  expect(themeSettings["obsidian-minimal-settings"]).toEqual({
    lightScheme: "minimal-default-light", darkScheme: "minimal-default-dark", lineHeight: 1.7, lineWidth: 80, lineWidthWide: 100, textSmall: 14,
  })
  expect(themeSettings["obsidian-style-settings"]["minimal-style@@p-spacing"]).toBe("1.25rem")
  expect(Object.keys(themeSettings["obsidian-style-settings"]).filter(key => key.includes("@@tx2@@"))).toEqual([])
  const files = appearanceFiles()
  expect(Object.keys(files).sort()).toEqual([".obsidian/app.json", appearance])
  expect(JSON.parse(files[appearance])).toEqual({
    theme: "system", cssTheme: "Minimal", baseFontSize: 19,
    interfaceFontFamily: "iA Writer Duo V, LXGW ZhenKai GB, PingFang SC", textFontFamily: "", monospaceFontFamily: "",
  })
  expect(JSON.parse(files[".obsidian/app.json"])).toEqual({ defaultViewMode: "preview", readableLineLength: true })
})

test("only source typography is inherited, including literal CJK stacks", () => {
  const fonts = `"思源宋体 CN", 'Songti SC', serif`
  const files = appearanceFiles({
    baseFontSize: 21, interfaceFontFamily: "UI", textFontFamily: fonts, monospaceFontFamily: "Mono",
    cssTheme: "private", enabledCssSnippets: ["private"], extra: "private",
  })
  expect(JSON.parse(files[appearance])).toMatchObject({ baseFontSize: 21, interfaceFontFamily: "UI", textFontFamily: fonts, monospaceFontFamily: "Mono" })
  expect(JSON.stringify(files)).not.toContain("private")
})

test("rejects malformed stacks and out-of-range sizes without copying any portion", () => {
  const defaults = appearanceFiles()
  for (const size of [0, 999, 17.5, Infinity, "20", null]) expect(appearanceFiles({ baseFontSize: size })).toEqual(defaults)
  for (const value of ["a; } body { color:red", "url(https://example.org)", "a, var(--x)", "a\\62", "a\nb", "'bad\"", "a,,b", "a".repeat(513), ["a"], {}]) {
    expect(appearanceFiles({ monospaceFontFamily: value })).toEqual(defaults)
  }
})
