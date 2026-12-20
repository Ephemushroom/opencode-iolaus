import { describe, expect, test } from "bun:test"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { MODEL_ICONS, resolveModelFamily as resolveTuiModelFamily } from "../src/tui/model-icons"
import { MODEL_ICON_PNG as TUI_PNG, MODEL_ICON_VERSION as TUI_VERSION } from "../src/tui/model-icons.generated"
import { generateGuiModelIcons } from "../script/sync-gui"
import {
  MODEL_ICON_META,
  MODEL_ICON_PNG,
  MODEL_ICON_VERSION,
  modelIconDataUrl,
  resolveModelFamily as resolveGuiModelFamily,
} from "../gui/model-icons.generated"

const root = resolve(import.meta.dir, "..")
const guiDir = resolve(root, "gui")

function parseSimpleToml(text: string): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const raw of text.split("\n")) {
    const line = raw.trim()
    if (!line || line.startsWith("#")) continue
    const eq = line.indexOf("=")
    if (eq < 0) continue
    const key = line.slice(0, eq).trim()
    const val = line.slice(eq + 1).trim()
    result[key] = JSON.parse(val)
  }
  return result
}

function collectFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) collectFiles(full, acc)
    else acc.push(full)
  }
  return acc
}

function placeholders(text: string): string[] {
  return [...text.matchAll(/\{\{([^}]+)\}\}/g)].map((m) => m[1]).sort()
}

describe("GUI manifest, assets, icons, and i18n", () => {
  test("gui/model-icons.generated.ts is in sync with TUI source via script/sync-gui.ts", () => {
    const onDisk = readFileSync(resolve(guiDir, "model-icons.generated.ts"), "utf8")
    expect(onDisk).toBe(generateGuiModelIcons())
    expect(MODEL_ICON_VERSION).toBe(TUI_VERSION)
    expect(onDisk).toContain("LobeHub Icons")
    expect(onDisk).toContain("MIT")
  })

  test("all 13 model families match TUI metadata, PNG assets, light/dark variants, and unknown models", () => {
    const tuiFamilies = Object.keys(MODEL_ICONS).sort()
    const guiFamilies = Object.keys(MODEL_ICON_META).sort()
    expect(guiFamilies).toEqual(tuiFamilies)
    expect(guiFamilies.length).toBe(13)

    for (const family of tuiFamilies) {
      const f = family as keyof typeof MODEL_ICONS
      expect(MODEL_ICON_META[f].label).toBe(MODEL_ICONS[f].label)
      expect(MODEL_ICON_META[f].glyph).toBe(MODEL_ICONS[f].glyph)
      expect(MODEL_ICON_META[f].color).toEqual(MODEL_ICONS[f].color)
      expect(MODEL_ICON_PNG[f]).toEqual(TUI_PNG[f])
      expect(modelIconDataUrl(f, false).startsWith("data:image/png;base64,")).toBe(true)
      expect(modelIconDataUrl(f, true).startsWith("data:image/png;base64,")).toBe(true)
    }

    // OpenAI, Kimi, Grok have distinct dark variants in TUI source
    expect(modelIconDataUrl("openai", true)).not.toBe(modelIconDataUrl("openai", false))
    expect(modelIconDataUrl("kimi", true)).not.toBe(modelIconDataUrl("kimi", false))
    expect(modelIconDataUrl("grok", true)).not.toBe(modelIconDataUrl("grok", false))

    const samples = [
      "anthropic/claude-opus-4-5",
      "claude-sonnet-4-5#high",
      "openai/gpt-5.2",
      "proxy-codex/gpt-6.3-astra",
      "openai/o3-mini",
      "google/gemini-2.5-pro",
      "deepseek/deepseek-r1",
      "moonshot/k2p5",
      "kimi/k3-thinking",
      "qwen/qwq-32b",
      "zai/glm-4.7",
      "xai/grok-4",
      "minimax/minimax-m2",
      "mistral/devstral-small",
      "meta/llama-4-maverick",
      "cohere/command-a",
      "perplexity/sonar-pro",
      "custom/mystery-local-model",
      "",
    ]
    for (const sample of samples) {
      expect(resolveGuiModelFamily(sample)).toBe(resolveTuiModelFamily(sample))
    }
    expect(resolveGuiModelFamily("custom/mystery-local-model")).toBeUndefined()
    expect(resolveGuiModelFamily("")).toBeUndefined()
  })

  test("gui/plugin.toml conforms to the installed GUI schema, contract 1.22 and minimal capabilities", () => {
    const schema = JSON.parse(
      readFileSync(resolve(root, "node_modules/@opencode/plugin/gui-experimental/plugin.schema.json"), "utf8"),
    ) as {
      required: string[]
      properties: Record<string, { pattern?: string; items?: { enum?: string[] } }>
    }
    const manifest = parseSimpleToml(readFileSync(resolve(guiDir, "plugin.toml"), "utf8"))

    for (const req of schema.required) {
      expect(manifest[req]).toBeDefined()
    }
    for (const key of Object.keys(manifest)) {
      expect(key in schema.properties).toBe(true)
    }

    expect(manifest.id).toBe("iolaus")
    expect(manifest.contract).toBe("1.22")
    expect(manifest.entry).toBe("init.ts")
    expect(manifest.capabilities).toEqual(["server-rpc"])
    expect(new RegExp(schema.properties.id.pattern!).test(String(manifest.id))).toBe(true)
    expect(new RegExp(schema.properties.version.pattern!).test(String(manifest.version))).toBe(true)
    expect(new RegExp(schema.properties.contract.pattern!).test(String(manifest.contract))).toBe(true)
    expect(new RegExp(schema.properties.entry.pattern!).test(String(manifest.entry))).toBe(true)

    const allowedCaps = new Set(schema.properties.capabilities.items?.enum ?? [])
    for (const cap of manifest.capabilities as string[]) {
      expect(allowedCaps.has(cap)).toBe(true)
    }
  })

  test("all GUI files stay under 2 MiB, use no Node built-ins, and custom SVGs are sanitized", () => {
    const files = collectFiles(guiDir)
    expect(files.length).toBeGreaterThan(10)

    for (const file of files) {
      const stat = statSync(file)
      expect(stat.size).toBeLessThan(2 * 1024 * 1024)
      if (file.endsWith(".ts") || file.endsWith(".tsx")) {
        const text = readFileSync(file, "utf8")
        expect(text).not.toMatch(/from\s+["']node:/)
        expect(text).not.toMatch(/require\(["']node:/)
        expect(text).not.toMatch(/\bprocess\.env\b/)
      }
      if (file.endsWith(".svg")) {
        const svg = readFileSync(file, "utf8")
        expect(svg).toContain("<svg")
        expect(svg).toContain("viewBox=")
        expect(svg).toContain("currentColor")
        expect(svg).not.toMatch(/<script|javascript:|onload=/i)
      }
    }
  })

  test("en, zh, and zht locale catalogs share identical keys and placeholders", () => {
    const en = JSON.parse(readFileSync(resolve(guiDir, "locales/en.json"), "utf8")) as Record<string, string>
    const zh = JSON.parse(readFileSync(resolve(guiDir, "locales/zh.json"), "utf8")) as Record<string, string>
    const zht = JSON.parse(readFileSync(resolve(guiDir, "locales/zht.json"), "utf8")) as Record<string, string>

    const enKeys = Object.keys(en).sort()
    expect(Object.keys(zh).sort()).toEqual(enKeys)
    expect(Object.keys(zht).sort()).toEqual(enKeys)

    for (const key of enKeys) {
      expect(en[key].trim().length).toBeGreaterThan(0)
      expect(zh[key].trim().length).toBeGreaterThan(0)
      expect(zht[key].trim().length).toBeGreaterThan(0)
      expect(placeholders(zh[key])).toEqual(placeholders(en[key]))
      expect(placeholders(zht[key])).toEqual(placeholders(en[key]))
    }

    expect(zh["gate.hostFormNotice"]).toBe("请在当前会话的审批表单处理")
  })
})
