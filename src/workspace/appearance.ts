export const themeSettings = {
  "obsidian-minimal-settings": {
    lightScheme: "minimal-nord-light",
    darkScheme: "minimal-nord-dark",
    lineWidth: 80,
    lineWidthWide: 100,
    lineHeight: 1.7,
  },
  "obsidian-style-settings": {
    "minimal-style@@p-spacing": "1.25rem",
    "minimal-style@@heading-spacing": "2em",
  },
}

// Accept literal family names, never CSS expressions, escapes or control characters.
function stack(value: unknown, fallback: string): string {
  if (typeof value !== "string" || value.length > 512 || /[^\p{L}\p{M}\p{N} ,.'"_-]/u.test(value)) return fallback
  const names = value.split(",").map(name => name.trim())
  for (const name of names) {
    const quoted = name.startsWith('"') || name.startsWith("'")
    if (quoted && !name.endsWith(name[0])) return fallback
    const family = quoted ? name.slice(1, -1) : name
    if (!/^[\p{L}\p{N}_-][\p{L}\p{M}\p{N} ._-]*$/u.test(family)) return fallback
    if (!quoted && /^(initial|inherit|unset|revert|revert-layer|default)$/i.test(family)) return fallback
  }
  return names.join(", ")
}

export function appearanceFiles(appearance: Record<string, unknown> = {}, style: Record<string, unknown> = {}): Record<string, string> {
  const size = appearance.baseFontSize
  const font = (key: string, fallback: string) => stack(style[`blue-topaz-theme@@${key}`], fallback)
  const serif = '"Songti SC", "Noto Serif CJK SC", serif'
  const mono = stack(appearance.monospaceFontFamily, "ui-monospace, monospace")
  const json = (data: Record<string, unknown>) => JSON.stringify(data, null, 2) + "\n"
  return {
    ".obsidian/appearance.json": json({
      theme: "system", cssTheme: "Minimal", enabledCssSnippets: ["iolaus-typography"],
      baseFontSize: typeof size === "number" && Number.isInteger(size) && size >= 12 && size <= 32 ? size : 19,
      interfaceFontFamily: stack(appearance.interfaceFontFamily, "system-ui"),
      textFontFamily: stack(appearance.textFontFamily, ""),
      monospaceFontFamily: mono,
    }),
    ".obsidian/app.json": json({ defaultViewMode: "preview", readableLineLength: true }),
    ".obsidian/snippets/iolaus-typography.css": `body.minimal-theme {
  --h1-font: ${font("h1-font", serif)};
  --h2-font: ${font("h2-font", serif)};
  --h3-font: ${font("h3-font", serif)};
  --h4-font: ${font("h4-font", serif)};
  --h5-font: var(--h4-font);
  --h6-font: var(--h4-font);
}
body.minimal-theme :is(.nav-folder-title, .nav-file-title) {
  font-family: ${font("font-family-folder-file-title", "var(--font-interface)")};
}
body.minimal-theme :is(.markdown-rendered :not(pre) > code, .cm-inline-code) {
  font-family: ${font("font-family-inline-code", mono)};
}
/* Minimal Settings writes rem widths on body; measure prose locally in characters. */
body.minimal-theme :is(.markdown-preview-view, .markdown-source-view):not(.wide, .max) {
  --line-width: 80ch;
}
body.minimal-theme :is(.markdown-preview-view, .markdown-source-view).engineering-document {
  --line-width: 80ch;
  overflow-wrap: anywhere;
}
body.minimal-theme :is(.markdown-preview-view, .markdown-source-view).wide-page {
  --line-width: var(--line-width-wide, 100rem);
}
`,
  }
}
