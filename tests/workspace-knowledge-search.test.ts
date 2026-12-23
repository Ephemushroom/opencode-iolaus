import { expect, test } from "bun:test"
import { searchKnowledge } from "../src/workspace/knowledge-search"
import type { Note } from "../src/workspace/notes"

function page(id: string, title: string, body = "", fields = {}): Note {
  return { path: `wiki/${id}.md`, body, data: { type: "knowledge", id, title, status: "verified", ...fields } }
}

const notes = [
  page("release", "Studio 与 Canvas 的 CI 提速与发布验证"),
  page("minutes", "Spark 如何节省 CI 分钟"),
  page("entry", "跨仓协作入口"),
  page("catalog", "Studio Web 2.0 目录缓存与更新", "## 后台保存后怎样更新", {
    aliases: ["目录刷新"], domain: "studio-web", repos: ["web"], kind: "guide",
  }),
]

for (const [question, id] of [
  ["Studio 后台改完模板，前台为什么还没更新？", "catalog"],
  ["后台改了模板为什么没生效", "catalog"],
  ["Studio 和 Canvas 发布要怎么验证？", "release"],
  ["Spark 怎么省 CI 时间？", "minutes"],
  ["跨仓开发先看哪个仓库？", "entry"],
]) {
  test(question, () => expect(searchKnowledge(notes, [question]).split("\n")[0]).toStartWith(`knowledge: ${id} `))
}

test("abstains on weak overlap and unknown features", () => {
  for (const term of ["Studio Google One Tap", "Studio 怎么接入 Google One Tap？", "Studio 未知功能", "不存在的知识", "如何配置权限？", "我们可以接入单点登录吗？"]) {
    expect(searchKnowledge(notes, [term])).toBe("No matches")
  }
  expect(searchKnowledge([page("desktop", "重启 Dock", "## 适用场景与权限前提")], ["如何配置权限？"])).toBe("No matches")
})

test("strongest field wins over repeated mentions", () => {
  const samples = [page("a", "", "目录刷新".repeat(40)), page("b", "", "## 目录刷新"), notes[3], page("c", "目录刷新"), page("目录刷新", "")]
  expect(searchKnowledge(samples, ["目录刷新"]).split("\n").map(line => line.split(" ")[1])).toEqual(["目录刷新", "c", "catalog", "b", "a"])
})

test("exact facets intersect with search or work alone; resolved task IDs retain labels", () => {
  const task = { path: "work/tasks/new.md", body: "", data: { id: "T-123", title: "Studio", status: "done", type: "task" } }
  const all = [...notes, task]
  const expected = "task: T-123 Studio [done] (work/tasks/new.md)"
  expect(searchKnowledge(all, ["--type", "task"])).toBe(expected)
  expect(searchKnowledge(all, ["t-123", "--status", "done"])).toBe(expected)
  expect(searchKnowledge(all, ["STUDIO", "--type", "knowledge", "--domain", "studio-web", "--repo", "WEB", "--kind", "guide"])).toStartWith("knowledge: catalog ")
  expect(searchKnowledge(all, ["--repo", "we"])).toBe("No matches")
  expect(searchKnowledge(all, ["--repo", "web", "--status", "done"])).toBe("No matches")
})

test("rejects invalid arguments", () => {
  for (const args of [[], [" "], ["a", "b"], ["--repo"], ["--unknown", "x"], ["--type", "source"], ["--repo", "x", "--repo", "y"]]) {
    expect(() => searchKnowledge(notes, args)).toThrow("Usage")
  }
})
