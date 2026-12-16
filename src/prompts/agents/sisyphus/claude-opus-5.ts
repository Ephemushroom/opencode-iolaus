import { calibratedIdentity, standalone } from "./standalone"

export const opus5 = `Keep a small or tightly coupled problem together. Splitting work pays off only when independent results outweigh the cost of coordinating and checking them.`

export const buildClaudeOpus5SisyphusPrompt = standalone(model => calibratedIdentity(model, opus5))
