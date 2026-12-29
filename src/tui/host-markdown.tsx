import type { Context } from "@opencode/plugin/tui/context"
import { SyntaxStyle, type ColorInput, type NativeResourceOwner, type ThemeTokenStyle } from "@opentui/core"
import { createDynamic, type JSX } from "@opentui/solid"
import { createMemo, onCleanup, type Accessor } from "solid-js"
import { trace } from "../shared/trace"

function markdownStyle(theme: Context["theme"], owner: NativeResourceOwner): SyntaxStyle {
  const scope = (names: string[], foreground: ColorInput, extra: Omit<ThemeTokenStyle["style"], "foreground"> = {}): ThemeTokenStyle => ({ scope: names, style: { foreground, ...extra } })
  const { markdown, syntax } = theme
  return SyntaxStyle.fromTheme([
    scope(["default", "spell", "nospell"], theme.text.base),
    scope(["conceal", "markup.strikethrough", "markup.list.unchecked"], theme.text.muted),
    scope(["markup.heading", "markup.heading.2", "markup.heading.3", "markup.heading.4", "markup.heading.5", "markup.heading.6"], markdown.heading, { bold: true }),
    scope(["markup.heading.1"], markdown.heading, { bold: true, underline: true }),
    scope(["markup.bold", "markup.strong"], markdown.strong, { bold: true }),
    scope(["markup.italic"], markdown.emphasis, { italic: true }),
    scope(["markup.list"], markdown.listItem),
    scope(["markup.list.checked"], theme.text.feedback.success.base),
    scope(["markup.quote"], markdown.blockQuote, { italic: true }),
    scope(["markup.raw", "markup.raw.block", "markup.raw.inline"], markdown.code),
    scope(["markup.link", "markup.link.url", "string.special.url"], markdown.link, { underline: true }),
    scope(["markup.link.label", "label"], markdown.linkText),
    scope(["comment"], syntax.comment, { italic: true }),
    scope(["string"], syntax.string),
    scope(["number", "boolean", "constant"], syntax.number),
    scope(["keyword"], syntax.keyword, { italic: true }),
    scope(["function", "function.call", "function.method"], syntax.function),
    scope(["variable", "property", "parameter"], syntax.variable),
    scope(["type", "module", "class"], syntax.type),
    scope(["operator", "punctuation.special"], syntax.operator),
    scope(["punctuation", "punctuation.bracket", "punctuation.delimiter"], syntax.punctuation),
  ], owner)
}

export function useMarkdownStyle(context: Context, theme: Accessor<Context["theme"]>) {
  return createMemo(() => {
    const owner = context.renderer.nativeScene?.resourceContext
    if (!owner) return
    const style = markdownStyle(theme(), owner)
    // The previous frame may still be drawing with this scene's native style.
    onCleanup(() => {
      const idle = context.renderer.idle?.()
      if (!idle) { style.destroy(); return }
      void idle.then(() => style.destroy(), (error: unknown) => {
        trace("iolaus.tui.markdown.idle.failed", { error: String(error) })
        style.destroy()
      })
    })
    return style
  })
}

export function HostMarkdown(props: Omit<JSX.IntrinsicElements["markdown"], "syntaxStyle"> & { syntaxStyle?: SyntaxStyle }) {
  return createDynamic(() => "markdown", props)
}
