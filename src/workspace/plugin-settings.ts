import { themeSettings } from "./appearance"

const statuses = ["inbox", "backlog", "ready", "in-progress", "blocked", "review", "done", "cancelled", "open"]

// TaskNotes 5.2.0: src/settings/defaults.ts and src/bootstrap/pluginBootstrap.ts.
// Keep data.json authoritative rather than importing another collection's mappings.
export const settings = {
  ...themeSettings,
  tasknotes: {
    tasksFolder: "work/tasks",
    excludedFolders: "templates",
    inlineTaskConvertFolder: "work/tasks",
    taskIdentificationMethod: "property",
    taskPropertyName: "type",
    taskPropertyValue: "task",
    storeTitleInFilename: false,
    autoCreateDefaultBasesFiles: false,
    enableMdbaseSpec: false,
    defaultTaskStatus: "inbox",
    defaultTaskPriority: "normal",
    taskCreationDefaults: { defaultScheduledDate: "none" },
    customStatuses: statuses.map((value, order) => ({
      id: value, value, order, label: value[0].toUpperCase() + value.slice(1).replace("-", " "),
      color: value === "done" ? "#00aa00" : value === "in-progress" ? "#0066cc" : "#808080",
      isCompleted: value === "done" || value === "cancelled",
      excludeFromCycle: value === "open" || value === "cancelled",
      autoArchive: false, autoArchiveDelay: 5,
    })),
  },
  homepage: {
    version: 5, separateMobile: false,
    homepages: { "Main Homepage": {
      value: "Home.md", kind: "File", openOnStartup: true, openMode: "Keep open notes",
      autoCreate: false, commands: [],
    } },
  },
  dataview: { enableDataviewJs: false, enableInlineDataviewJs: false },
}

export function matches(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(expected)) return Array.isArray(actual) && actual.length === expected.length &&
    expected.every((item, i) => matches(actual[i], item))
  if (!expected || typeof expected !== "object") return actual === expected
  return !!actual && typeof actual === "object" && !Array.isArray(actual) &&
    Object.entries(expected).every(([key, value]) => matches(Reflect.get(actual, key), value))
}
