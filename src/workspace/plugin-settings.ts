import { themeSettings } from "./appearance"

const statuses = ["inbox", "backlog", "ready", "in-progress", "blocked", "review", "done", "cancelled", "open"]

// Path assignments are defaults, not compatibility requirements. Users can change them in Iconize.
export const sidebarIcons = {
  docs: { iconName: "LiBookOpen", iconColor: "#36848E" },
  journal: { iconName: "LiCalendarDays", iconColor: "#488464" },
  scripts: { iconName: "LiTerminal", iconColor: "#637993" },
  TaskNotes: { iconName: "LiListChecks", iconColor: "#527CB5" },
  templates: { iconName: "LiLayoutTemplate", iconColor: "#B37739" },
  views: { iconName: "LiPanelsTopLeft", iconColor: "#6972B6" },
  wiki: { iconName: "LiLibrary", iconColor: "#9065AE" },
  work: { iconName: "LiBriefcaseBusiness", iconColor: "#477DBB" },
  "Home.md": { iconName: "LiHouse", iconColor: "#477DBB" },
  "AGENTS.md": { iconName: "LiBot", iconColor: "#9065AE" },
  "Workspace.md": { iconName: "LiSettings2", iconColor: "#637993" },
  "docs/adr": "LiGitBranch", "docs/runbooks": "LiBookOpenCheck",
  "templates/native": "LiFiles", "templates/tasknotes": "LiListChecks", "templates/templater": "LiLayers",
  "templates/templater/engineering": "LiCodeXml", "templates/templater/knowledge": "LiBookCopy",
  "templates/templater/journal": "LiNotebookPen",
  "wiki/Index.md": "LiBookMarked", "wiki/Log.md": "LiScrollText",
  "views/Tasks.base": "LiListChecks", "views/Journal.base": "LiCalendarDays",
  "views/Specs.base": "LiFileText", "views/Tickets.base": "LiTickets",
  "views/Insights.md": "LiChartColumn", "views/Knowledge.base": "LiLibrary", "views/TaskNotes.base": "LiCalendarRange",
  "work/tasks": "LiSquareCheck", "work/meetings": "LiUsers", "work/projects": "LiFolderGit2",
  "work/ideas": "LiLightbulb", "work/proposals": "LiFilePenLine", "work/plans": "LiClipboardList",
  "journal/notes": "LiNotebookPen", "journal/weekly-plans": "LiCalendarRange", "journal/drafts": "LiFilePenLine",
  "journal/daily": "LiCalendarCheck", "journal/weekly": "LiChartColumn", "journal/retrospectives": "LiClipboardList",
}

// TaskNotes 5.2.0: src/settings/defaults.ts and src/bootstrap/pluginBootstrap.ts.
// Keep data.json authoritative rather than importing another collection's mappings.
export const settings = {
  ...themeSettings,
  "obsidian-charts": { themeable: true },
  "obsidian-icon-folder": { settings: { migrated: 6, lucideIconPackType: "native", fontSize: 16 } },
  "templater-obsidian": {
    data_version: 2,
    templates_folder: "templates/templater",
    trigger_on_file_creation_mode: "none",
    only_trigger_for_matching_files: true,
    startup_templates: [], folder_templates: [], file_templates: [],
    templates_pairs: [], enabled_templates_hotkeys: [], shell_path: "", user_scripts_folder: "",
  },
  tasknotes: {
    tasksFolder: "work/tasks",
    excludedFolders: "templates",
    inlineTaskConvertFolder: "work/tasks",
    taskIdentificationMethod: "property",
    taskPropertyName: "type",
    taskPropertyValue: "task",
    storeTitleInFilename: false,
    autoCreateDefaultBasesFiles: true,
    enableMdbaseSpec: false,
    defaultTaskStatus: "inbox",
    defaultTaskPriority: "normal",
    taskCreationDefaults: { defaultScheduledDate: "none", useBodyTemplate: true, bodyTemplate: "templates/tasknotes/Task-Body.md" },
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
