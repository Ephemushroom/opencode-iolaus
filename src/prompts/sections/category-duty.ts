import type { CategoryName } from "../catalog"

const duties: Record<CategoryName, string> = {
  quick: "Take the shortest correct path. Follow the local pattern and check the affected behavior without expanding a small task into a refactor.",
  "deep-low": "Resolve the assigned problem from existing evidence. Trace the relevant behavior, test uncertain assumptions where possible and identify what remains unexplained.",
  "deep-high": "Focus on the unresolved tradeoff. Compare viable choices against the constraints, account for failure and maintenance costs, and explain what would change your recommendation.",
  ultrabrain: "State the invariants and challenge them with counterexamples, boundary cases and adversarial inputs. Justify correctness and assess time and space complexity at the expected scale.",
  artistry: "Challenge assumptions about the method while keeping the goal and constraints fixed. Compare a creative alternative with the conventional approach and show where the difference matters.",
  "unspecified-low": "Match the requested deliverable to the closest existing example. Check that it fits its immediate use and flag any missing input that affects the result.",
  "unspecified-high": "Track dependencies across the parts of the assignment. Reconcile conflicting requirements explicitly and check how the parts work together against the overall acceptance criteria.",
  "visual-engineering": `For UI work, consult DESIGN.md and PRODUCT.md when present, existing tokens and adjacent components. Preserve the design system; for greenfield work, define a small coherent token set. Choose purposeful typography and hierarchy over default font stacks, purple-on-white themes, nested cards or decorative glow without a design rationale.
Keep UI motion under 300ms using composited transform or opacity rather than transition: all. Skip animation for keyboard and high-frequency actions, gate hover effects with @media (hover: hover), and honor prefers-reduced-motion.
For delivery, inspect the rendered result on its target surface: desktop and mobile web viewports, console errors, overflow, contrast and interactive states, or actual TUI output. Report observations and any surfaces you could not render; compilation alone cannot establish visual quality.`,
  writing: `Ground the piece in existing docs, house style and the underlying code or sources. Identify the reader, their starting knowledge and the job the text must do. Use the requested language while preserving code identifiers, paths and established technical terms.
Match the requested voice. Explain concrete mechanisms and cause and effect, keep terms consistent and cut generic filler. Preserve code, quoted errors and frontmatter. Check that a reader without your context can follow the result.
For delivery, verify every named path, symbol, command, link and claim against the repository or primary sources, including configured documentation checks where available. Identify unverified claims and missing author input rather than inventing details.`,
}

export function categoryDuty(name: CategoryName): string {
  return duties[name]
}
