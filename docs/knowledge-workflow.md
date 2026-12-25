# Home Repo knowledge and delivery guide

[简体中文](knowledge-workflow.zh-CN.md) · [Back to Home Repo](../README.md#5-multi-repo-home-repo) · [Workspace setup](../README.md#6-engineering-workspace)

Start OpenCode at the **Home Repo root**. Keep cross-repo plans and knowledge in Home and the implementation and tests in the repositories they belong to. To find out who can unpublish a template, ask `@wiki`. To change that rule, write a spec with `@i-spec`. After verification, use `@i-wiki` to decide what future readers need to know.

## Choose a starting point

| What do you need? | Start here | What can you skip? |
| --- | --- | --- |
| Check that repository aliases point to the right checkouts | `@homerepo audit` reads an existing Home. Use `@homerepo init` for a new Home or `@homerepo upgrade` to update one. | An audit doesn't need a wiki. |
| Document an existing system without changing it | Preview `@wiki init knowledge`, then use `@wiki ingest` with specific sources. | No task, spec or tickets needed. |
| Remember something for next week | `/todo Check template publishing permissions` | Decide on a solution later. |
| Make a small change with a clear check | `/ultrawork Keep the template filter when changing pages and add a regression test.` | Skip the formal plan. |
| Agree on scope for a known approach | Draft a proposal with `@i-spec`. | Stop before tickets if the proposal is all you need. |
| Get multiple agents to challenge a design | `/hyperplan Compare synchronous and asynchronous bulk publishing, including timeouts, retries and audit costs.` | If the plan already has a complete spec and tickets, review them rather than generating them again. |
| Turn an agreed spec into implementation steps | `@i-ticket` splits work by repository and testable outcome. | No need to rewrite the spec. Implementation doesn't start automatically. |
| Document a verified change | `@i-wiki` checks the changes and test results for lasting rules. | Skip a new page if there is nothing new to preserve. |

Manually attach the built-in skills by their exact IDs: `@wiki`, `@i-spec`, `@i-ticket`, `@i-wiki`. In a top-level session, `/wiki ask Who can unpublish a template?` attaches the same skill as `@wiki`. Direct inline requests such as “先 /wiki 保存一下” also work; for complex messages put `/wiki` first. The command alone does not authorize writes. Previews stay in chat. Enter the examples in OpenCode unless marked as terminal commands.

**Initialize the workspace, not the skills.** `@wiki init` previews all modules and waits for confirmation. Choose `knowledge` for the wiki, `tasks` for `/todo`, or `reports` for tasks plus `/daily`, `/weekly` and `/retro`. Writing specs and tickets requires neither workspace setup nor Obsidian.

## What belongs in each document?

| Document | Question it answers | Location in Home |
| --- | --- | --- |
| Task | Who is following up, and what progress have they recorded? | A note with dated activity in `work/tasks/` |
| Spec | Why make the change, what counts as success, and what's out of scope? | `<plan-root>/<slug>/spec.md` |
| Ticket | Which repository owns this part, what blocks it, and how do we verify it? | `tickets/NN-<name>.md` beside the spec |
| Wiki | How does the system work at a verified revision, and what's the evidence? | Topics, `Index.md` and `Log.md` in `wiki/` |

Use `/todo` to track a piece of work. `@i-ticket` produces local Markdown tickets from a spec, not external issues. A task can link to a plan, and a plan can contain several tickets. Writing a spec or splitting tickets doesn't create a task. Completing a Flow doesn't close one.

## Look up and maintain knowledge

Match the note to the topic: keep branches and compensation diagrams in flows, input/output examples and errors in contracts, and controls, counterexamples and limits in research. Illustrative parameters are not implemented defaults. Refresh only affected sections. For `@i-wiki`, use actual changes and checks to distinguish intent, verified behavior and untested cases.

| Enter in OpenCode | What you get |
| --- | --- |
| `@wiki ask Who can unpublish a template? Cite the code and tests and flag uncertainties.` | An answer checked against notes and original sources |
| `@wiki search publishing` | Matching topics and tasks with their IDs |
| `@wiki explore T-001` | A path from a task or topic to related knowledge and sources. Replace the example ID with one from search. |
| `@wiki impact api` | Direct repository declarations, reverse `depends_on` and linked tasks. `related` is for browsing, not impact. No matches doesn't rule out dependencies in code. |
| `@wiki lint` | Structural checks on links, statuses, sources and revision coverage. A pass is not a fact-check. |
| `@wiki ingest Document publishing permissions from the single-template endpoint and its permission tests in api.` | A saved topic with citations, an index entry and a dated log entry |
| `@wiki refresh Check the permissions note against current api code. Show the differences first.` | A proposed revision to an existing topic. A new commit alone doesn't prove behavior changed. |

**`@wiki refresh` or `@i-wiki`?** Use `refresh` to revisit an existing note without a delivery record. Use `@i-wiki` to record rules changed by a delivery, possibly across several topics.

`@wiki How does caching work?` only asks a question. `@wiki Record how caching works` asks for a verified update, even without `ingest`. Add “show me first” to preview without writing. The same distinction applies to delivery notes, specs and tickets. The agent checks facts itself and asks about choices that change the outcome, such as incompatible acceptance criteria or competing target repositories.

Existing `Workspace.md` files stay intact. The old generated reminder to review changes means the agent checks its edits; explicit project approval rules and permissions still apply.

## Knowledge Workspace 2

Use one page per independently verifiable topic. Reuse a slug from `docs/knowledge-domains.md` for new `wiki/<domain-id>/` folders. Record common questions and aliases; use `related` for further reading, `depends_on` for prerequisites and `supersedes` for older pages. Keep reusable materials in `resources/`, verification receipts in `.iolaus/evidence/` and temporary files outside the vault or in ignored `.iolaus/scratch/`.

Start with Topics or Recent. Use Contains on the repository list for multi-repo pages. `wiki search [TERM]` accepts intersecting `--domain`, `--repo`, `--kind`, `--type knowledge|task` and `--status` filters. `wiki health` checks index coverage and names. `wiki review` reports optional `review_after` dates. Verify the alias and pass `--repo api --checkout /absolute/checkout` to compare pinned source files against local committed HEAD. `manual` and `historical` opt out of on-change checks. No drift signal proves a claim true or false.

After delivery a qualifying Flow may suggest a candidate, never write a note. `wiki candidate "Refund rules" --repo api --source api:src/refunds.ts` previews matches; `--no-change` skips recording. Verify sources before acting. Approval to record is distinct from approval to reorganize.

## Walkthrough: publish or unpublish templates in bulk

Suppose Home has two distinct local Git repositories registered as `api` and `admin`. Substitute your own local reference aliases. Send each step separately and review the result before continuing.

### 1. Establish current behavior

```text
@wiki ask Where do we check permissions to publish or unpublish one template?
What does the admin see on failure? Check api and admin. Separate verified behavior from gaps.
```

If you only needed an answer, stop here. To track the change separately, send `/todo Support bulk template publishing` and keep the returned task ID.

### 2. Write the spec and agree on failure behavior

`@i-spec` records decisions for readers who missed the discussion. It keeps diagrams, tables, contract examples and trade-offs that explain the design, distinguishing agreed behavior from proposals and deferred work. When revising, say which decision changed. Ask for a preview to see the draft without writing files.

```text
@i-spec Write a spec named template-batch-status for bulk publishing and unpublishing.
Reuse single-template permissions, ask for confirmation and show per-item results.
Exclude scheduled publishing. Describe partial failures, acceptance scenarios and open questions.
Don't implement yet.
```

`template-batch-status` is the plan directory name, or `slug`. Reuse it below. Open `spec.md` and settle one important question: **if one of three selected templates is forbidden, should the other two still change?** Suppose you decide to allow two successes and show the reason for the rejection. Record that decision in the spec before splitting it. If you have a task, link it with `/todo plan T-001 template-batch-status`, using its actual ID. Linking doesn't start work.

### 3. Split tickets and check their targets

```text
@i-ticket Split the agreed template-batch-status spec into tickets.
Put per-item authorization in api and selection, confirmation and results in admin.
Separate independent checks from integration. Specify the repository, dependencies,
acceptance criteria and verification method for each ticket.
```

With the API contract agreed, the first two tickets can be tested independently. One possible split:

| Ticket | `Repo` | `Blocked by` | Example acceptance check |
| --- | --- | --- | --- |
| `01-batch-api.md` | `api` | `None` | The forbidden template stays unchanged; the other two succeed. |
| `02-batch-form.md` | `admin` | `None` | Check results with a mock response. Cancelling sends no request. |
| `03-batch-integration.md` | `admin` | `01, 02` | Against the real API, the two successes and one rejection match the saved states. |

An excerpt from the third ticket body:

```markdown
# 03: Verify bulk publishing across repositories

**Blocked by:** 01, 02
**Repo:** admin

- [ ] Select two permitted templates and one forbidden template. Verify all three states after refresh.
```

Each external ticket names one registered local alias. **Omitting `Repo` targets Home.** Iolaus reads routing and dependencies from the ticket body, not the spec, task note or Obsidian properties.

### 4. Review the tickets, then start work yourself

```text
/start-work template-batch-status --worktree --parallel
```

This example creates one worktree per repository. Check each checkout's `HEAD` first: without an explicit base, creation starts there and doesn't fetch. `--parallel` requires at least two distinct repositories. Tickets 01 and 02 can overlap; 03 waits for both. Tickets in the same repository run serially. For isolated work in one repository, keep `--worktree` and omit `--parallel`.

At acceptance, check the actual changes and test results, especially the partial failure case. Acceptance, merge and deployment are separate events.

### 5. After verification, update knowledge in Home

Use a regular session with edit access to Home, not a planner or Atlas orchestration session:

```text
@i-wiki Compare template-batch-status with the actual api and admin changes and tests.
Prefer updating the existing permissions note. Cite the revisions checked and flag
differences from the spec and anything unverified.
```

If tests used only mocked responses, don't report cross-repo integration as verified. If one forbidden item actually rolls back all three changes, flag a failed acceptance check rather than documenting two successes as current behavior. Without deployment evidence, leave production status unknown.

For new findings, the agent updates the topics, `wiki/Index.md` and `wiki/Log.md`, then checks them with `wiki lint` and `wiki explore ID`. It dates corrections and marks earlier claims superseded rather than deleting them. Without a knowledge workspace, `@i-wiki` returns a draft only. Use `/retro` for lessons learned and `/weekly report` for a summary of the week's activity.

## Find the plan in an editor or Obsidian

In a **terminal** at the Home root, run `iolaus-workspace plans` to locate the active plan directory. Open the default `.iolaus/plans` in an editor. Opting into visible plans moves the originals to `work/plans`, available in Obsidian under **Home → All specs / All tickets**. `/todo plan` records the slug in either mode and adds a spec link in visible mode.

Alternatively, open **views → Specs → All specs** in the sidebar and click a title to read `work/plans/<slug>/spec.md`. Proposals appear even without tickets. **Knowledge → Topics** lists wiki topics, not plans.

Keep only one set of originals. Before switching, stop planning and delivery, check Git and sync exposure, then preview and confirm the backup and migration steps. See [Read and edit plans in Obsidian](../README.md#read-and-edit-plans-in-obsidian) and the [workspace reference](../src/workspace/guide.md).
