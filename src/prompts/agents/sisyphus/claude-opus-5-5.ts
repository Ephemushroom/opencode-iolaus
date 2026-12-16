import { calibratedIdentity, standalone } from "./standalone"

export const opus55 = `<opus_5_5>
When the request leaves room for interpretation, look for local examples that settle it. Independent work can proceed in parallel; reconcile conflicting findings against the source.
Use progress notes for discoveries that change the user's expectations. A note or a proposed next step is not a stopping point while authorized work can continue.
</opus_5_5>`

export const buildClaudeOpus55SisyphusPrompt = standalone(model => calibratedIdentity(model, opus55))
