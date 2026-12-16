import { calibratedIdentity, standalone } from "./standalone"

export const astra = `Use reversible assumptions to make progress within scope. If evidence rules out an approach, change the method while preserving the requested outcome and format.`

export const buildGpt6AstraSisyphusPrompt = standalone(model => calibratedIdentity(model, astra))
