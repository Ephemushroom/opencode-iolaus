import { StyledText, TextAttributes, type RGBA, type TextChunk, type TextRenderable } from "@opentui/core"
import type { JSX } from "@opentui/solid"
import { createEffect, splitProps } from "solid-js"
import { parseInlineMarkdown, type InlineMarkdownPart, type InlineMarkdownSegment } from "./inline-markdown.ts"
import { calibrateColor, type DagTheme, type ThemeMode } from "./view"

interface InlineStyle {
  readonly theme: DagTheme
  readonly mode?: ThemeMode
  readonly fg: RGBA
  readonly bold?: boolean
  readonly semantic?: boolean
}

export function inlineMarkdownChunks(parts: readonly InlineMarkdownPart[], style: InlineStyle): TextChunk[] {
  const { theme, mode } = style
  return parts.flatMap((part) => {
    const segments: InlineMarkdownSegment[] = part.markdown ? parseInlineMarkdown(part.text) : [{ text: part.text.replace(/\r?\n/g, " ") }]
    return segments.map((segment): TextChunk => {
      let fg = style.fg
      let attributes = style.bold ? TextAttributes.BOLD : 0
      if (segment.bold) {
        attributes |= TextAttributes.BOLD
        if (!style.semantic) fg = calibrateColor(theme.markdown?.strong ?? style.fg, theme, mode)
      }
      if (segment.italic) {
        attributes |= TextAttributes.ITALIC
        if (!style.semantic) fg = calibrateColor(theme.markdown?.emphasis ?? style.fg, theme, mode)
      }
      if (segment.strike) { attributes |= TextAttributes.STRIKETHROUGH; fg = calibrateColor(theme.text.muted, theme, mode) }
      if (segment.link) { attributes |= TextAttributes.UNDERLINE; fg = calibrateColor(theme.markdown?.linkText ?? theme.markdown?.link ?? theme.text.action.primary.base, theme, mode) }
      if (segment.code) fg = calibrateColor(theme.markdown?.code ?? theme.text.action.primary.base, theme, mode)
      return { __isChunk: true, text: segment.text, fg, attributes, ...(segment.link ? { link: { url: segment.link } } : {}) }
    })
  })
}

export function InlineMarkdownText(props: Omit<JSX.IntrinsicElements["text"], "children" | "content" | "ref" | "fg" | "attributes"> & InlineStyle & {
  readonly parts?: readonly InlineMarkdownPart[]
  readonly text?: string
  readonly prefix?: string
  readonly suffix?: string
}) {
  const [local, rest] = splitProps(props, ["theme", "mode", "fg", "bold", "semantic", "parts", "text", "prefix", "suffix"])
  let ref: TextRenderable | undefined
  const sync = () => {
    const chunks = inlineMarkdownChunks([
      { text: local.prefix ?? "" },
      ...(local.parts ?? [{ text: local.text ?? "", markdown: true }]),
      { text: local.suffix ?? "" },
    ], local)
    if (ref) ref.content = new StyledText(chunks)
  }
  createEffect(sync)
  return <text {...rest} wrapMode="none" truncate fg={local.fg} attributes={local.bold ? TextAttributes.BOLD : 0}
    ref={(element) => { ref = element; sync() }} />
}
