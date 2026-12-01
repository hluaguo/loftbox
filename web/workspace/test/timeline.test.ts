import { describe, expect, test } from "vitest"
import { applyUpdate, changedInReply, contentOf, emptyView, type SessionView } from "../src/state/workspace.ts"
import { summarizeWork, type WorkItem, workSpan } from "../src/views/activity.tsx"
import { toBlocks, toSegments } from "../src/views/conversation.tsx"
import { parseTable, previewKind } from "../src/views/file-preview.tsx"
import { formatDuration } from "../src/views/format.ts"
import { skillIn, skillTitle } from "../src/views/tools-menu.tsx"

const fresh = (): SessionView => emptyView()

describe("applyUpdate", () => {
  test("joins consecutive chunks of the same kind into one item", () => {
    const view = fresh()
    applyUpdate(view, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hel" } })
    applyUpdate(view, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "lo" } })
    applyUpdate(view, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hmm" } })
    expect(view.items.map((i) => i.kind)).toEqual(["agent", "thought"])
    expect(view.items[0]).toMatchObject({ text: "Hello" })
  })

  test("merges tool call updates into the original call", () => {
    const view = fresh()
    applyUpdate(view, { sessionUpdate: "tool_call", toolCallId: "a", title: "Saving x.md", kind: "edit", status: "pending" })
    applyUpdate(view, { sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed", locations: [{ path: "x.md" }] })
    expect(view.items).toHaveLength(1)
    expect(view.items[0]).toMatchObject({ kind: "tool", call: { title: "Saving x.md", status: "completed", locations: [{ path: "x.md" }] } })
  })

  test("records usage, plan lifecycle, and config updates", () => {
    const view = fresh()
    applyUpdate(view, {
      sessionUpdate: "plan",
      entries: [{ content: "Read files", priority: "medium", status: "in_progress" }],
    })
    expect(view.plan).toEqual([{ content: "Read files", priority: "medium", status: "in_progress" }])
    applyUpdate(view, { sessionUpdate: "plan_removed", planId: "p1" })
    expect(view.plan).toBeNull()

    applyUpdate(view, {
      sessionUpdate: "config_option_update",
      configOptions: [
        {
          id: "mode",
          name: "Approval",
          category: "mode",
          type: "select",
          currentValue: "auto",
          options: [{ value: "auto", name: "Automatic" }],
        },
      ],
    })
    expect(view.config).toHaveLength(1)
    expect(view.config[0]).toMatchObject({ id: "mode", currentValue: "auto" })

    applyUpdate(view, {
      sessionUpdate: "usage_update",
      used: 18_400,
      size: 200_000,
      cost: { amount: 0.04, currency: "USD" },
    })
    expect(view.usage).toEqual({ used: 18_400, size: 200_000, cost: { amount: 0.04, currency: "USD" } })
  })
})

describe("toBlocks", () => {
  test("groups agent steps and lists saved files after the turn's reply", () => {
    const view = fresh()
    applyUpdate(view, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "write it" } })
    applyUpdate(view, { sessionUpdate: "tool_call", toolCallId: "r", title: "Reading", kind: "read", status: "completed" })
    applyUpdate(view, { sessionUpdate: "tool_call", toolCallId: "w", title: "Saving", kind: "edit", status: "completed", locations: [{ path: "out.md" }] })
    applyUpdate(view, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done" } })
    applyUpdate(view, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "thanks" } })
    const blocks = toBlocks(view.items)
    expect(blocks.map((b) => b.kind)).toEqual(["item", "work", "item", "files", "item"])
    expect(blocks[3]).toMatchObject({ paths: ["out.md"] })
  })

  test("leaves failed edits out of saved files", () => {
    const view = fresh()
    applyUpdate(view, { sessionUpdate: "tool_call", toolCallId: "w", title: "Saving", kind: "edit", status: "failed", locations: [{ path: "out.md" }] })
    expect(toBlocks(view.items).map((b) => b.kind)).toEqual(["work"])
  })

  test("identifies files from real ACP absolute locations without duplicating the workspace root", () => {
    const view = fresh()
    applyUpdate(view, { sessionUpdate: "tool_call", toolCallId: "w", title: "Saving", kind: "edit", status: "completed", locations: [{ path: "/var/lib/loft/workspace/reports/q3.md" }] })
    applyUpdate(view, { sessionUpdate: "tool_call", toolCallId: "e", title: "Editing", kind: "edit", status: "completed", locations: [{ path: "reports/q3.md" }, { path: "/tmp/other.md" }] })
    expect(changedInReply(view.items)).toEqual({ files: ["reports/q3.md"], partial: true })
    expect(toBlocks(view.items).find((b) => b.kind === "files")).toMatchObject({ paths: ["reports/q3.md"] })
  })

  test("encodes each attachment URI segment and restores the original filename", () => {
    const view = fresh()
    const attachment = "reports/100% #review?.md"
    const blocks = contentOf({ text: "Review this", attachments: [attachment] })
    expect(blocks[1]).toMatchObject({ uri: "file:///var/lib/loft/workspace/reports/100%25%20%23review%3F.md" })
    for (const content of blocks) applyUpdate(view, { sessionUpdate: "user_message_chunk", content })
    expect(view.items[0]).toMatchObject({ attachments: [attachment] })
  })
})

describe("toSegments", () => {
  test("puts each user message on its own and groups everything the agent did into one turn", () => {
    const view = fresh()
    applyUpdate(view, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "write it" } })
    applyUpdate(view, { sessionUpdate: "user_message_chunk", content: { type: "resource_link", name: "notes.txt", uri: "file:///var/lib/loft/workspace/notes.txt" } })
    applyUpdate(view, { sessionUpdate: "tool_call", toolCallId: "w", title: "Saving", kind: "edit", status: "completed", locations: [{ path: "out.md" }] })
    applyUpdate(view, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done" } })
    const segments = toSegments(toBlocks(view.items))
    expect(segments.map((s) => s.kind)).toEqual(["user", "turn"])
    expect(segments[0]).toMatchObject({ item: { text: "write it", attachments: ["notes.txt"] } })
    const turn = segments[1]
    expect(turn?.kind === "turn" && turn.blocks.map((b) => b.kind)).toEqual(["work", "item", "files"])
  })
})

const tool = (kind: "read" | "fetch" | "edit" | "other", at: number, doneAt: number | null): WorkItem => ({
  kind: "tool",
  key: `${kind}-${at}`,
  at,
  doneAt,
  call: { toolCallId: `${kind}-${at}`, title: kind, kind, status: "completed" },
})

describe("work summary", () => {
  test("counts steps in plain words", () => {
    expect(summarizeWork([tool("read", 0, 0), tool("fetch", 0, 0), tool("fetch", 0, 0), tool("other", 0, 0)])).toBe(
      "Read 1 file, visited 2 pages, 1 other step",
    )
    expect(summarizeWork([])).toBe("Thought it through")
  })

  test("measures from the start of the turn to the last finished step", () => {
    expect(workSpan([tool("read", 1_000, 2_000), tool("edit", 3_000, 9_500)], 500)).toBe(9_000)
    expect(formatDuration(9_000)).toBe("9s")
    expect(formatDuration(72_000)).toBe("1m 12s")
    expect(formatDuration(3_600_000)).toBe("1h")
  })
})

test("previews pick a viewer by file type and parse quoted CSV cells", () => {
  expect(previewKind("report.md")).toBe("markdown")
  expect(previewKind("sales.csv")).toBe("table")
  expect(previewKind("chart.html")).toBe("page")
  expect(previewKind("deck.pptx")).toBe("office")
  expect(previewKind("report.docx")).toBe("office")
  expect(previewKind("numbers.xlsx")).toBe("office")
  expect(previewKind("archive.zip")).toBe("none")
  expect(parseTable('name,note\nAcme,"big, ""key"" account"\n')).toEqual([
    ["name", "note"],
    ["Acme", 'big, "key" account'],
  ])
  expect(parseTable('name,note\r\nAcme,"first line\nsecond, ""quoted"" line"\r\nBeta,done\r\n')).toEqual([
    ["name", "note"],
    ["Acme", 'first line\nsecond, "quoted" line'],
    ["Beta", "done"],
  ])
  expect(skillIn("/meeting-notes tuesday", [{ name: "meeting-notes", description: "" }])?.name).toBe("meeting-notes")
  expect(skillIn("/unknown hi", [{ name: "meeting-notes", description: "" }])).toBeNull()
  expect(skillTitle("weekly-update")).toBe("Weekly update")
})
