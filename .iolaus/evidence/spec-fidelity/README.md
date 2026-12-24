# Spec fidelity · 2026-12-24

Base: `c9b9773`. OpenCode v2.6.7, Node v24.20.0, Bun 1.5.0. Final `dist/index.js` SHA-256 `c8be2e49a3f66f8aef53093906435d257be11030df4749914251f6edcee5fb1a`.

Real host, isolated HOME/XDG, local mock responses. Each driver checked isolation and cleanup. Commands below use paths relative to the worktree, not this directory. Raw receipts and traces stay local because they contain host paths and configuration fingerprints.

| Command | Result |
| --- | --- |
| `node script/qa-homerepo-skill.mjs .iolaus/evidence/spec-fidelity/host-final` | PASS: complete video input and explicit skill in hidden and visible modes; no ambient injection; project override wins. |
| `node script/qa-roles.mjs .iolaus/evidence/spec-fidelity/roles-final --visible-plans` | PASS: planning writes permitted, implementation denied, no forged ticket authority. |
| `node script/qa-start-work-home-repo.mjs .iolaus/evidence/spec-fidelity/start-work-final --visible-plans` | PASS: visible plans, ticket routing, invalid target refusals and simulated delivery. |

Read-only check against the affected vault: `obsidian-check` matched all eight spec paths to disk. The target was in both All specs (8) and Proposed (6), with the title linked to the Markdown original and zero tickets. Knowledge → Topics returned four wiki notes. No vault files or filters were changed.

Host checks measure delivery, not writing quality. See the [separate case rubric](../../../docs/prompt-design.md#spec-fidelity-regression). No paired provider evaluation.

The initial writing sample kept the diagrams and comparison but inferred mandatory lease semantics from an illustrative payload and supplied its own kernel reconsideration triggers. The revised instructions distinguish illustrative semantics and new analysis from agreements. The earlier `host`, `roles-visible` and `start-work-visible` receipts predate this correction.

## Writing exercise

One fresh writing worker used the final skill source, metadata definition and sanitized fixture in a simulated visible workspace, separate from the real-host transport test. [Read the resulting example](writing/work/plans/video-creation-agent/spec.md). The $5 budget is a simulated follow-up, not an actual spending decision.

| Case check | Observation |
| --- | --- |
| Architecture and scope | The diagram at lines 40–48 preserves both Builder inputs and three domains; only Video is in scope (32). |
| Options | Lines 51–55 keep dynamic tools in both candidates and identify the cost of the DSH trial. Lines 66–70 keep all mode selection criteria and deferrals. |
| Responsibilities | Lines 59–62 distinguish judgment, workflow, three capability layers and isolation. |
| Prototype | Lines 81–87 preserve nested shot scope; lines 18 and 113 leave field and TTL requirements unsettled. |
| Lifecycle | Lines 91–97 preserve persistence before release, composition after release, cleanup on activation failure and retention of 2D work. |
| Verification | Lines 104–113 require same-agent snapshots across steps and checks from another session. They distinguish simulated evidence from real rendering. |

The worker reported no change during preview; the approved simulation changed the revision date, removed the open budget item and replaced the budget constraint. Final readback through `parseNote` confirmed matching `type`, `id`, path, title, `proposed` status and creation/revision dates; the nested JSON parsed, both diagrams and three tables remained. This exercise does not establish a general quality rate or performance on the original private transcript.
