// Centerline distance in the shared 24 × 24 worktree view box.
export function fileDiffDistance(x: number, y: number) {
  const fold = Math.max(0, Math.min(6, (x - 14 + y - 2) / 2))
  return Math.min(
    Math.hypot(Math.max(5 - x, 0, x - 14), y - 2),
    Math.hypot(x - 14 - fold, y - 2 - fold),
    Math.hypot(x - 20, Math.max(8 - y, 0, y - 20)),
    Math.hypot(Math.max(5 - x, 0, x - 18), y - 22),
    Math.hypot(x - 4, Math.max(3 - y, 0, y - 21)),
    x <= 5 && (y <= 3 || y >= 21) ? Math.abs(Math.hypot(x - 5, Math.abs(y - 12) - 9) - 1) : Infinity,
    x >= 18 && y >= 20 ? Math.abs(Math.hypot(x - 18, y - 20) - 2) : Infinity,
    Math.hypot(x - 14, Math.max(2 - y, 0, y - 8)),
    Math.hypot(Math.max(14 - x, 0, x - 20), y - 8),
    Math.hypot(Math.max(7.5 - x, 0, x - 13), y - 10),
    Math.hypot(x - 10.25, Math.max(7.25 - y, 0, y - 12.75)),
    Math.hypot(Math.max(8 - x, 0, x - 15), y - 17),
  )
}
