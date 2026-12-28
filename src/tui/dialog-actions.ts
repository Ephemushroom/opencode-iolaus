import type { Context } from "@opencode/plugin/tui/context"
import { createEffect, createMemo, createSignal, on, onCleanup, type Accessor, type JSX } from "solid-js"
import type { HostPrompt } from "../dag/rpc"
import { trace } from "../shared/trace"
import type { useDagData } from "./hooks"
import { openNodeSession, sessionUnavailable } from "./navigation"
import {
  isFormFieldVisible, mergeNodeHostPrompts, parseQuestionOptions, validateFormFieldValue,
  type DagViewNode, type DagViewRun, type SyncedFormEntry,
} from "./view"

type FormInfo = NonNullable<ReturnType<Context["data"]["session"]["form"]["list"]>>[number]
type FormField = FormInfo["fields"][number]
type FormAnswerValue = string | number | boolean | string[]
type FormOutcome =
  | { readonly action: "submit"; readonly answer: Record<string, FormAnswerValue> }
  | { readonly action: "cancel" }
  | { readonly action: "open" }
  | { readonly action: "back" }

const CUSTOM_REPLY_SENTINEL = "__iolaus_custom_reply__"
const MULTISEL_DONE = "__iolaus_multiselect_done__"
const MULTISEL_CUSTOM = "__iolaus_multiselect_custom__"

export async function collectFormOutcome(context: Pick<Context, "ui">, form: FormInfo): Promise<FormOutcome> {
  const answer: Record<string, FormAnswerValue> = {}
  for (const field of form.fields as readonly FormField[]) {
    if (!isFormFieldVisible(field, answer)) continue
    const title = field.title ?? field.key
    if (field.type === "external") {
      const choice = await context.ui.dialog.select({
        title,
        placeholder: field.description ?? `External authentication required: ${field.url}`,
        options: [
          { title: "Open child session in host UI", value: "open" as const, description: field.url },
          { title: "Cancel host form", value: "cancel" as const },
          { title: "Back", value: "back" as const },
        ],
      })
      if (choice === "open") return { action: "open" }
      if (choice === "cancel") return { action: "cancel" }
      return { action: "back" }
    }
    if (field.type === "boolean") {
      const yes = { title: "Yes (true)", value: true }
      const no = { title: "No (false)", value: false }
      const choice = await context.ui.dialog.select({
        title,
        placeholder: field.description ?? "Select true or false",
        options: field.default === false ? [no, yes] : [yes, no],
        current: field.default,
      })
      if (choice === undefined) return { action: "back" }
      answer[field.key] = choice
      continue
    }
    if (field.type === "multiselect") {
      const selected = new Set<string>(field.default ?? [])
      while (true) {
        const currentList = [...selected]
        const options = [
          { title: `Done (${currentList.length} selected)`, value: MULTISEL_DONE, description: currentList.join(", ") || "No items selected" },
          ...field.options.map((opt) => ({
            title: `${selected.has(opt.value) ? "[x]" : "[ ]"} ${opt.label}`,
            value: opt.value,
            description: opt.description,
          })),
          ...(field.custom ? [{ title: "Add custom value...", value: MULTISEL_CUSTOM }] : []),
        ]
        const pick = await context.ui.dialog.select({ title, placeholder: field.description ?? "Toggle options, then choose Done", options })
        if (pick === undefined) return { action: "back" }
        if (pick === MULTISEL_DONE) {
          if (field.required && selected.size === 0) {
            context.ui.toast.show({ variant: "info", title: "Iolaus Flow", message: "Select at least one option." })
            continue
          }
          if (field.minItems !== undefined && selected.size < field.minItems) {
            context.ui.toast.show({ variant: "info", title: "Iolaus Flow", message: `Select at least ${field.minItems} option(s).` })
            continue
          }
          if (field.maxItems !== undefined && selected.size > field.maxItems) {
            context.ui.toast.show({ variant: "info", title: "Iolaus Flow", message: `Select at most ${field.maxItems} option(s).` })
            continue
          }
          answer[field.key] = currentList
          break
        }
        if (pick === MULTISEL_CUSTOM) {
          const custom = await context.ui.dialog.prompt({ title: `${title} (custom)`, description: field.description })
          if (custom !== undefined && custom.trim()) selected.add(custom.trim())
          continue
        }
        if (selected.has(pick)) selected.delete(pick)
        else selected.add(pick)
      }
      continue
    }
    if (field.type === "string" && field.options?.length) {
      const pick = await context.ui.dialog.select({
        title,
        placeholder: field.description ?? "Select an option",
        options: [
          ...field.options.map((opt) => ({ title: opt.label, value: opt.value, description: opt.description })),
          ...(field.custom ? [{ title: "Custom value...", value: CUSTOM_REPLY_SENTINEL }] : []),
        ],
        current: field.default,
      })
      if (pick === undefined) return { action: "back" }
      if (pick !== CUSTOM_REPLY_SENTINEL) {
        answer[field.key] = pick
        continue
      }
    }
    let initial = field.default !== undefined && typeof field.default !== "boolean" && !Array.isArray(field.default) ? String(field.default) : undefined
    while (true) {
      const raw = await context.ui.dialog.prompt({
        title,
        description: field.description,
        placeholder: (field.type === "string" ? field.placeholder : undefined) ?? (field.required ? undefined : "Leave blank to skip"),
        value: initial,
      })
      if (raw === undefined) return { action: "back" }
      const checked = validateFormFieldValue(field, raw)
      if (!checked.ok) {
        initial = raw
        context.ui.toast.show({ variant: "info", title: "Iolaus Flow", message: checked.error })
        continue
      }
      if (checked.omit) delete answer[field.key]
      else answer[field.key] = checked.value
      break
    }
  }
  const finalChoice = await context.ui.dialog.select({
    title: `Form: ${form.title}`,
    placeholder: `${Object.keys(answer).length} field(s) ready`,
    options: [
      { title: "Submit form", value: "submit" as const },
      { title: "Open child session", value: "open" as const },
      { title: "Cancel host form", value: "cancel" as const },
      { title: "Back", value: "back" as const },
    ],
  })
  if (finalChoice === "submit") return { action: "submit", answer }
  if (finalChoice === "cancel") return { action: "cancel" }
  if (finalChoice === "open") return { action: "open" }
  return { action: "back" }
}

export type DialogActions = ReturnType<typeof useDialogActions>

export function useDialogActions(options: {
  readonly context: Context
  readonly sessionID: string
  readonly runID: string
  readonly run: Accessor<DagViewRun | undefined>
  readonly current: Accessor<DagViewNode | undefined>
  readonly detailOpen: Accessor<boolean>
  readonly rpc: ReturnType<typeof useDagData>["rpc"]
  readonly target: ReturnType<typeof useDagData>["target"]
  readonly refresh: ReturnType<typeof useDagData>["refresh"]
  readonly renderDialog: (runID: string, nodeID: string, detailOpen: boolean) => JSX.Element
}) {
  const { context, run, current, detailOpen, rpc, target, refresh } = options
  const [busy, setBusy] = createSignal<string>()
  const [syncedForms, setSyncedForms] = createSignal<ReadonlyMap<string, readonly SyncedFormEntry[]>>(new Map())
  const effectiveHostPrompts = createMemo(() => {
    const node = current()
    return node ? mergeNodeHostPrompts(node, syncedForms()) : []
  })
  let alive = true
  onCleanup(() => { alive = false })
  const stillOnSession = () => {
    const route = context.ui.router.current()
    return route.type === "session" && route.sessionID === options.sessionID
  }
  const restoreDialog = (runID: string, nodeID: string, openDetail: boolean) => {
    if (!alive && stillOnSession()) {
      trace("iolaus.tui.dialog.open", { sessionID: options.sessionID, runID, nodeID })
      context.ui.dialog.show(() => options.renderDialog(runID, nodeID, openDetail))
    }
  }

  // Sync live host forms for promptSessions of the selected node so forms created across reloads appear cleanly.
  const syncSelectedForms = async (sessions: readonly { readonly sessionID: string; readonly directory: string }[]) => {
    const formApi = context.data?.session?.form
    if (!formApi || sessions.length === 0) return
    const next = new Map(syncedForms())
    let changed = false
    for (const session of sessions) {
      try {
        await formApi.sync(session.sessionID, { directory: session.directory })
        const list = formApi.list(session.sessionID, { directory: session.directory })
        if (list !== undefined) {
          next.set(session.sessionID, list.map((form) => ({ id: form.id, title: form.title, directory: form.location?.directory ?? session.directory })))
          changed = true
        }
      } catch (error) {
        trace("iolaus.tui.form.sync.failed", { sessionID: session.sessionID, error: String(error) })
      }
    }
    if (alive && changed) setSyncedForms(next)
  }
  createEffect(on(() => current()?.promptSessions, (sessions) => {
    if (sessions?.length) void syncSelectedForms(sessions)
  }))

  const open = async () => {
    const node = current()
    if (await openNodeSession(context.ui, node)) trace("iolaus.tui.open", { runID: options.runID, nodeID: node!.id, sessionID: node!.sessionID })
  }
  const waiting = () => !busy() && current()?.status === "waiting_approval"
  const answerable = () => !busy() && current()?.question?.phase === "awaiting_answer"
  const hasPendingPrompt = () => !busy() && effectiveHostPrompts().length > 0
  const hasSession = () => sessionUnavailable(current()) === undefined
  // An observed run records native subagent calls; the controller refuses to retry, resume or amend it, so the
  // action is not offered. Re-run the subagent, or author a graph with tools.flow.start when the work needs scheduling.
  // Observed and team-managed runs cannot be retried manually (dispatch a new team wave instead).
  const retryable = () => !busy() && !run()?.observed && !run()?.managed && ["failed", "needs_retry", "interrupted"].includes(current()?.status ?? "")
  const cancellable = () => !busy() && (run()?.status === "running" || run()?.status === "paused")
  const decide = async (action: "approve" | "reject" | "retry" | "cancel") => {
    const node = current(), value = run()
    if (!node || !value || busy()) return
    if ((action === "approve" || action === "reject") && !waiting()) return
    if ((action === "retry" && !retryable()) || (action === "cancel" && !cancellable())) return
    if (action === "cancel") {
      const openDetail = detailOpen()
      const confirmed = await context.ui.dialog.confirm({ title: "Cancel flow?", message: `Stop "${value.name}" and interrupt its running agents. Finished nodes keep their results.`, label: { confirm: "Cancel flow", cancel: "Keep running" } })
      // The confirm prompt takes over the dialog slot; bring the details back whatever the answer.
      restoreDialog(value.runID, node.id, openDetail)
      if (!confirmed) return
      trace("iolaus.tui.cancel.confirmed", { runID: value.runID })
    }
    setBusy(action)
    const destination = target()
    try {
      await rpc.action({ sessionID: destination.sessionID, action, runID: value.runID, generation: value.generation, ...(action === "cancel" ? {} : { nodeID: node.id }) }, { location: { directory: destination.directory } })
      trace("iolaus.tui.action", { action, runID: value.runID, nodeID: node.id })
    } catch (error) {
      context.ui.toast.show({ variant: "error", title: "Iolaus Flow", message: error instanceof Error ? error.message : String(error) })
    } finally { if (alive) { setBusy(undefined); void refresh() } }
  }

  const replyToQuestion = async () => {
    const node = current(), value = run(), question = node?.question
    if (!node || !value || !question || question.phase !== "awaiting_answer" || busy()) return
    const captured = { runID: value.runID, generation: value.generation, nodeID: node.id, questionID: question.id, text: question.text, openDetail: detailOpen() }
    const destination = target()
    const parsed = parseQuestionOptions(captured.text)
    let answer: string | undefined
    if (parsed.options.length > 0) {
      const pick = await context.ui.dialog.select({
        title: `Reply to ${captured.nodeID}`,
        placeholder: parsed.body.slice(0, 120),
        options: [
          ...parsed.options.map((option, index) => ({ title: `${index + 1}. ${option}`, value: option })),
          { title: "Custom reply...", value: CUSTOM_REPLY_SENTINEL },
        ],
      })
      if (pick === undefined) {
        restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
        return
      }
      if (pick === CUSTOM_REPLY_SENTINEL) {
        answer = await context.ui.dialog.prompt({ title: `Reply to ${captured.nodeID}`, description: parsed.body, placeholder: "Type your reply..." })
      } else answer = pick
    } else {
      answer = await context.ui.dialog.prompt({ title: `Reply to ${captured.nodeID}`, description: captured.text, placeholder: "Type your reply..." })
    }
    if (answer === undefined) {
      restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
      return
    }
    const trimmed = answer.trim()
    if (!trimmed) {
      context.ui.toast.show({ variant: "info", title: "Iolaus Flow", message: "Reply cannot be empty." })
      restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
      return
    }
    if (!stillOnSession()) return
    setBusy("reply")
    try {
      await rpc.action({ sessionID: destination.sessionID, action: "reply", runID: captured.runID, generation: captured.generation, nodeID: captured.nodeID, questionID: captured.questionID, answer: trimmed }, { location: { directory: destination.directory } })
      trace("iolaus.tui.action", { action: "reply", runID: captured.runID, nodeID: captured.nodeID, questionID: captured.questionID })
    } catch (error) {
      context.ui.toast.show({ variant: "error", title: "Iolaus Flow", message: error instanceof Error ? error.message : String(error) })
    } finally {
      if (alive) { setBusy(undefined); void refresh() }
      else restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
    }
  }

  const handleHostPrompt = async (explicit?: HostPrompt) => {
    const node = current(), value = run()
    const prompts = effectiveHostPrompts()
    if (!node || !value || prompts.length === 0 || busy()) return
    const captured = { runID: value.runID, generation: value.generation, nodeID: node.id, openDetail: detailOpen() }
    const destination = target()
    let prompt = explicit
    if (!prompt) {
      if (prompts.length === 1) prompt = prompts[0]
      else {
        prompt = await context.ui.dialog.select({
          title: `Host prompts (${prompts.length})`,
          placeholder: "Select a pending permission or form",
          options: prompts.map((item) => ({
            title: item.kind === "permission" ? `Permission: ${item.action}` : `Form: ${item.title}`,
            value: item,
            description: item.kind === "permission" ? item.resources.join(", ") || item.message : `Session ${item.sessionID.slice(-8)}`,
          })),
        })
        if (!prompt) {
          restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
          return
        }
      }
    }
    if (prompt.kind === "permission") {
      const decision = await context.ui.dialog.select({
        title: `Permission: ${prompt.action}`,
        placeholder: prompt.resources.join(", ") || prompt.message || "Choose an action",
        options: [
          { title: "Allow once", value: "once" as const, description: prompt.resources.join(", ") || prompt.message },
          { title: "Reject", value: "reject" as const, description: "Deny this permission request" },
          { title: "Back", value: "back" as const, description: "Return to Flow details" },
        ],
      })
      if (decision === undefined || decision === "back") {
        restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
        return
      }
      if (!stillOnSession()) return
      setBusy("permissionReply")
      try {
        await rpc.action({ sessionID: destination.sessionID, action: "permissionReply", runID: captured.runID, generation: captured.generation, nodeID: captured.nodeID, promptSessionID: prompt.sessionID, requestID: prompt.id, decision }, { location: { directory: destination.directory } })
        trace("iolaus.tui.action", { action: "permissionReply", runID: captured.runID, nodeID: captured.nodeID, decision })
      } catch (error) {
        context.ui.toast.show({ variant: "error", title: "Iolaus Flow", message: error instanceof Error ? error.message : String(error) })
      } finally {
        if (alive) { setBusy(undefined); void refresh() }
        else restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
      }
      return
    }
    const formApi = context.data?.session?.form
    if (!formApi) {
      context.ui.toast.show({ variant: "info", title: "Iolaus Flow", message: "Open the child session to answer this form." })
      restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
      return
    }
    const location = { directory: prompt.directory }
    let form: FormInfo | undefined
    try {
      await formApi.sync(prompt.sessionID, location)
      form = formApi.list(prompt.sessionID, location)?.find((item) => item.id === prompt.id)
    } catch (error) {
      context.ui.toast.show({ variant: "error", title: "Iolaus Flow", message: error instanceof Error ? error.message : String(error) })
      restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
      return
    }
    if (!form) {
      context.ui.toast.show({ variant: "info", title: "Iolaus Flow", message: "Form is no longer pending." })
      restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
      return
    }
    const outcome = await collectFormOutcome(context, form)
    if (outcome.action === "back") {
      restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
      return
    }
    if (outcome.action === "open") {
      try {
        await context.ui.router.navigate({ type: "session", sessionID: prompt.sessionID })
        context.ui.dialog.clear()
      } catch (error) {
        context.ui.toast.show({ variant: "error", title: "Iolaus Flow", message: error instanceof Error ? error.message : String(error) })
        restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
      }
      return
    }
    if (!stillOnSession()) return
    setBusy("form")
    try {
      if (outcome.action === "submit") await formApi.reply({ sessionID: prompt.sessionID, formID: form.id, answer: outcome.answer }, location)
      else await formApi.cancel({ sessionID: prompt.sessionID, formID: form.id }, location)
      formApi.invalidate(prompt.sessionID, location)
      await syncSelectedForms(node.promptSessions ?? [{ sessionID: prompt.sessionID, directory: prompt.directory }])
    } catch (error) {
      context.ui.toast.show({ variant: "error", title: "Iolaus Flow", message: error instanceof Error ? error.message : String(error) })
    } finally {
      if (alive) { setBusy(undefined); void refresh() }
      else restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
    }
  }

  return { busy, effectiveHostPrompts, open, waiting, answerable, hasPendingPrompt, hasSession, retryable, cancellable, decide, replyToQuestion, handleHostPrompt }
}
