import { PLANS_DIR } from "./home"

export const PLAN_FORMAT = `Iolaus plan format (checked by the plugin before /start-work accepts it):
- ${PLANS_DIR}/<plan>/spec.md: problem, solution, user stories, implementation decisions, testing decisions (the seams to test at), out of scope. No file paths or code snippets.
- ${PLANS_DIR}/<plan>/tickets/NN-<name>.md, one per tracer-bullet vertical slice that fits one fresh context window. Each starts with "# NN: <title>", has a line "**Blocked by:** None" or "**Blocked by:** 01, 02", then what to build and "- [ ]" acceptance criteria.
- For multi-repo plans from a Home Repo, optionally add "**Repo:** <reference-alias>" to each ticket. Name one registered local reference; omitted means the Home Repo. Split cross-repo slices into separate tickets linked by Blocked by.
- <plan> is lowercase letters, digits, ".", "_" or "-".`
