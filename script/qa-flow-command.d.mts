export function flowCommand(input: { action: string; definition?: unknown; template?: object; [key: string]: unknown }): {
  name: string
  args: { code?: string; [key: string]: unknown }
}
