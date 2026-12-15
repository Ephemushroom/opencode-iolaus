import { stringify } from "yaml"

const navigation = "[[views/Specs.base#All specs|All specs]] · [[views/Tickets.base#All tickets|All tickets]]"

export const planHomeSection = `## Plans

${navigation}

### Proposed specs

![[views/Specs.base#Proposed]]

### Specs in progress

![[views/Specs.base#In progress]]

### Pending tickets

![[views/Tickets.base#Pending]]

### Tickets in progress

![[views/Tickets.base#In progress]]`

export const planInsightsSection = `## Specs and tickets

${navigation}

\`\`\`dataview
TABLE WITHOUT ID key AS Status, length(rows) AS Count, map(rows, (s) => link(s.file.path, s.title)) AS Specs
FROM "work/plans"
WHERE type = "spec" AND file.path = "work/plans/" + id + "/spec.md"
GROUP BY status
\`\`\`

### Tickets by spec and status

\`\`\`dataview
TABLE WITHOUT ID rows[0].spec AS Spec, rows[0].status AS Status, length(rows) AS Count, rows.file.link AS Tickets
FROM "work/plans"
WHERE type = "ticket" AND regexmatch("work/plans/[^/]+/tickets/[0-9]{2,3}-[^/]+[.]md", file.path)
GROUP BY file.folder + ":" + status
\`\`\``

function table(name: string, order: string[], status?: string) {
  return { name, type: "table", order, ...(status ? { filters: { and: [`note.status == "${status}"`] } } : {}) }
}

export function planViewFiles(): Record<string, string> {
  const title = "file.asLink(note.title)"
  const specs = ["formula.Title", "note.status", "formula.Count", "formula.Tickets", "note.tasks", "formula.LinkedTasks", "note.knowledge", "note.updated", "note.created"]
  const tickets = ["formula.Title", "note.spec", "note.id", "note.status", "note.repo", "note.blocked_by"]
  return {
    "views/Specs.base": stringify({
      filters: { and: ['note.type == "spec"', 'file.path == "work/plans/" + note.id + "/spec.md"', '!note.id.toString().contains("/")'] },
      formulas: {
        Title: title,
        Tickets: 'file.backlinks.filter(value.asFile().folder == file.folder + "/tickets" && value.asFile().properties.type == "ticket" && /^[0-9]{2,3}-.+/.matches(value.asFile().name))',
        Count: "formula.Tickets.length",
        LinkedTasks: 'file.backlinks.filter(value.asFile().folder == "work/tasks" && value.asFile().properties.type == "task")',
      },
      views: [table("All specs", specs), table("Proposed", specs, "proposed"), table("In progress", specs, "in-progress"),
        table("Approved", specs, "approved"), table("Planned", specs, "planned"), table("Delivered", specs, "delivered"), table("Archived", specs, "archived")],
    }, { aliasDuplicateObjects: false }),
    "views/Tickets.base": stringify({
      filters: { and: ['note.type == "ticket"', 'file.ext == "md"', 'file.folder == "work/plans/" + note.plan + "/tickets"', '!note.plan.toString().contains("/")', '/^[0-9]{2,3}-.+/.matches(file.name)'] },
      formulas: { Title: title },
      views: [table("All tickets", tickets), table("Pending", tickets, "pending"), table("In progress", tickets, "in-progress")],
    }, { aliasDuplicateObjects: false }),
  }
}
