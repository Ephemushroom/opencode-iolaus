export const themeSettings = {
  "obsidian-minimal-settings": {
    lightScheme: "minimal-default-light",
    darkScheme: "minimal-default-dark",
    lineWidth: 80,
    lineWidthWide: 100,
    lineHeight: 1.7,
    textSmall: 14,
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

export function appearanceFiles(appearance: Record<string, unknown> = {}): Record<string, string> {
  const size = appearance.baseFontSize
  const json = (data: Record<string, unknown>) => JSON.stringify(data, null, 2) + "\n"
  return {
    ".obsidian/appearance.json": json({
      theme: "system", cssTheme: "Minimal",
      baseFontSize: typeof size === "number" && Number.isInteger(size) && size >= 12 && size <= 32 ? size : 19,
      interfaceFontFamily: stack(appearance.interfaceFontFamily, "iA Writer Duo V, LXGW ZhenKai GB, PingFang SC"),
      textFontFamily: stack(appearance.textFontFamily, ""),
      monospaceFontFamily: stack(appearance.monospaceFontFamily, ""),
    }),
    ".obsidian/app.json": json({ defaultViewMode: "preview", readableLineLength: true }),
  }
}
