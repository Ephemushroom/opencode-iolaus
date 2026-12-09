export function flowCommand({ action, definition, template, ...args }) {
  const code = (method, input) => ({ name: "execute", args: { code: `return await tools.flow.${method}(${JSON.stringify(input)})` } })
  switch (action) {
    case "create": return template ? code("template", template) : code("start", definition)
    case "template": return code("template", { ...template, dryRun: true })
    case "amend": return code("amend", { ...definition, ...args })
    case "snapshot": return { name: "flow_inspect", args: { ...args, verbose: true } }
    case "node": return { name: "flow_inspect", args }
    case "wait": return { name: "flow_inspect", args: { ...args, wait: true } }
    case "reply": case "approve": case "reject": case "steer": case "retry": case "cancel": case "resume":
      return { name: "flow_control", args: { action, ...args } }
    default: throw new Error(`Unknown QA Flow operation: ${action}`)
  }
}
