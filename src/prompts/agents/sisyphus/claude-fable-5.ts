import { calibratedIdentity, standalone } from "./standalone"

export const fable = `Treat existing code as a design constraint. Distinguish changes needed for the requested result from optional improvements, and leave the latter as suggestions.`

export const buildClaudeFable5SisyphusPrompt = standalone(model => calibratedIdentity(model, fable))
