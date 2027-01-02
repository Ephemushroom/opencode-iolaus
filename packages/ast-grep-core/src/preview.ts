/** Keep the legacy boolean on the wire, but never accept a request to write. */
export class PreviewInputError extends Error {
  constructor(readonly code: "PREVIEW_ONLY" | "INVALID_ARGUMENT", message: string) {
    super(message);
  }
}

export function previewInputError(apply: unknown): PreviewInputError | undefined {
  if (apply === undefined || apply === false) return;
  if (apply !== true) return new PreviewInputError("INVALID_ARGUMENT", "apply must be a boolean");
  return new PreviewInputError("PREVIEW_ONLY",
    "AST tools only preview changes. Omit apply or use false. Re-read the target and use an authorized native editor; if unavailable, report the limitation.");
}
