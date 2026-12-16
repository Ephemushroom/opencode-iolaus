import { calibratedIdentity, standalone } from "./standalone"

export const gemini = `Keep the current request distinct from earlier plans. A continuation carries forward unfinished work and its limits; it does not expand authority. In a handoff, connect the goal and inputs to scope, constraints and observable acceptance evidence. Revisit the plan when facts conflict, a consequential choice remains open or the user redirects the work.`

export const buildGeminiSisyphusPrompt = standalone(model => calibratedIdentity(model, gemini))
