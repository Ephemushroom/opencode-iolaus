import { calibratedIdentity, standalone } from "./standalone"

export const astra63 = `Optimize for the observable outcome within the agreed scope, acceptance criteria and output format. Adapt the approach to new evidence. When a premise is disputed, settle it against the source rather than deferring to confidence.`

export const buildGpt63AstraSisyphusPrompt = standalone(model => calibratedIdentity(model, astra63))
