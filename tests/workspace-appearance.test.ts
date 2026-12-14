import { expect, test } from "bun:test"
import { appearanceFiles, themeSettings } from "../src/workspace/appearance"

const appearance = ".obsidian/appearance.json"
const snippet = ".obsidian/snippets/iolaus-typography.css"

test("Minimal settings own schemes and spacing; vault files scope typography to Minimal", () => {
  expect(themeSettings["obsidian-minimal-settings"]).toEqual({
    lightScheme: "minimal-nord-light", darkScheme: "minimal-nord-dark", lineHeight: 1.7, lineWidth: 80, lineWidthWide: 100,
  })
  expect(themeSettings["obsidian-style-settings"]["minimal-style@@p-spacing"]).toBe("1.25rem")
  const files = appearanceFiles()
  expect(Object.keys(files).sort()).toEqual([".obsidian/app.json", appearance, snippet])
  expect(JSON.parse(files[appearance])).toEqual({
    theme: "system", cssTheme: "Minimal", enabledCssSnippets: ["iolaus-typography"], baseFontSize: 19,
    interfaceFontFamily: "system-ui", textFontFamily: "", monospaceFontFamily: "ui-monospace, monospace",
  })
  expect(JSON.parse(files[".obsidian/app.json"])).toEqual({ defaultViewMode: "preview", readableLineLength: true })
  for (const token of ["body.minimal-theme", "80ch", ".wide-page", ".engineering-document", "Noto Serif CJK SC", "--h6-font: var(--h4-font)"]) {
    expect(files[snippet]).toContain(token)
  }
})

test("only source typography is inherited, including literal CJK stacks", () => {
  const fonts = `"思源宋体 CN", 'Songti SC', serif`
  const files = appearanceFiles({
    baseFontSize: 21, interfaceFontFamily: "UI", textFontFamily: fonts, monospaceFontFamily: "Mono",
    cssTheme: "private", enabledCssSnippets: ["private"], extra: "private",
  }, {
    ...Object.fromEntries([1, 2, 3, 4].map(i => [`blue-topaz-theme@@h${i}-font`, fonts])),
    "blue-topaz-theme@@h5-font": "private", "minimal-style@@h1-font": "private",
    "blue-topaz-theme@@font-family-folder-file-title": "目录", "blue-topaz-theme@@font-family-inline-code": "Code Font",
  })
  expect(JSON.parse(files[appearance])).toMatchObject({ baseFontSize: 21, interfaceFontFamily: "UI", textFontFamily: fonts, monospaceFontFamily: "Mono" })
  for (const i of [1, 2, 3, 4]) expect(files[snippet]).toContain(`--h${i}-font: ${fonts};`)
  expect(files[snippet]).toContain("font-family: 目录;")
  expect(files[snippet]).toContain("font-family: Code Font;")
  expect(JSON.stringify(files)).not.toContain("private")
})

test("rejects malformed stacks and out-of-range sizes without copying any portion", () => {
  const defaults = appearanceFiles()
  for (const size of [0, 999, 17.5, Infinity, "20", null]) expect(appearanceFiles({ baseFontSize: size })).toEqual(defaults)
  for (const value of ["a; } body { color:red", "url(https://example.org)", "a, var(--x)", "a\\62", "a\nb", "'bad\"", "a,,b", "a".repeat(513), ["a"], {}]) {
    expect(appearanceFiles({ monospaceFontFamily: value }, { "blue-topaz-theme@@h1-font": value })).toEqual(defaults)
  }
})
