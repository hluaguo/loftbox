import type { WorkspaceStatus } from "@loftbox/shared/api"

export type AppCategory = "Connectors" | "Messages and meetings" | "Files and documents" | "Planning" | "Customers and payments" | "Design and development"

export type CatalogApp = {
  readonly id: string
  readonly name: string
  readonly connector?: NonNullable<WorkspaceStatus["connectors"]>[number]
  readonly site: string
  readonly category: AppCategory
  readonly summary: string
  readonly ideas: readonly string[]
}

export const APP_CATEGORIES: readonly AppCategory[] = [
  "Connectors",
  "Messages and meetings",
  "Files and documents",
  "Planning",
  "Customers and payments",
  "Design and development",
]

export const APPS: readonly CatalogApp[] = [
  { id: "gmail", name: "Gmail", site: "mail.google.com", category: "Messages and meetings", summary: "Find, sort and draft email", ideas: ["summarize the unread email from this week", "draft a reply to the latest message from a customer, without sending it"] },
  { id: "outlook", name: "Outlook", site: "outlook.office.com", category: "Messages and meetings", summary: "Work through your inbox and calendar", ideas: ["list the messages that still need an answer from me", "find a free hour with my team next week"] },
  { id: "slack", name: "Slack", site: "app.slack.com", category: "Messages and meetings", summary: "Catch up on channels and threads", ideas: ["summarize what I missed since yesterday", "find the decision we made about the launch date"] },
  { id: "zoom", name: "Zoom", site: "zoom.us", category: "Messages and meetings", summary: "Look up meetings and recordings", ideas: ["list my meetings for tomorrow", "write notes from the latest recording's transcript"] },
  { id: "google-drive", name: "Google Drive", site: "drive.google.com", category: "Files and documents", summary: "Find and organize shared files", ideas: ["find the latest signed contract with a customer", "list the files shared with me this week"] },
  { id: "google-docs", name: "Google Docs", site: "docs.google.com", category: "Files and documents", summary: "Read, write and edit documents", ideas: ["turn a file from my workspace into a document", "summarize the open comments on a document"] },
  { id: "google-sheets", name: "Google Sheets", site: "sheets.google.com", category: "Files and documents", summary: "Read and update spreadsheets", ideas: ["compare this month's numbers with last month's", "check a sheet for missing or duplicate rows"] },
  { id: "notion", name: "Notion", site: "notion.so", category: "Files and documents", summary: "Search and write team pages", ideas: ["find our onboarding checklist", "turn a file from my workspace into a page"] },
  { id: "dropbox", name: "Dropbox", site: "dropbox.com", category: "Files and documents", summary: "Find files and move them around", ideas: ["download the newest version of a file into my workspace", "list the folders I share outside the company"] },
  { id: "airtable", name: "Airtable", site: "airtable.com", category: "Files and documents", summary: "Look up and update records", ideas: ["list the records changed this week", "export a view into a spreadsheet in my workspace"] },
  { id: "google-calendar", name: "Google Calendar", site: "calendar.google.com", category: "Planning", summary: "Check your schedule and plan meetings", ideas: ["show what my week looks like", "find three times that work for a one-hour meeting"] },
  { id: "asana", name: "Asana", site: "app.asana.com", category: "Planning", summary: "Follow projects and due dates", ideas: ["list what is overdue and who owns it", "write a status update for a project"] },
  { id: "trello", name: "Trello", site: "trello.com", category: "Planning", summary: "Review boards and move cards", ideas: ["summarize what moved on a board this week", "list the cards assigned to me"] },
  { id: "linear", name: "Linear", site: "linear.app", category: "Planning", summary: "Track issues and cycles", ideas: ["summarize the current cycle", "group the open issues by customer"] },
  { id: "jira", name: "Jira", site: "atlassian.net", category: "Planning", summary: "Search and triage work items", ideas: ["list the work items blocked right now", "write release notes from the items finished this month"] },
  { id: "hubspot", name: "HubSpot", site: "app.hubspot.com", category: "Customers and payments", summary: "Look up contacts and deals", ideas: ["list the deals with no activity this month", "prepare me for a call with a customer"] },
  { id: "salesforce", name: "Salesforce", site: "login.salesforce.com", category: "Customers and payments", summary: "Review accounts and the pipeline", ideas: ["summarize my open opportunities", "list the accounts up for renewal this quarter"] },
  { id: "zendesk", name: "Zendesk", site: "zendesk.com", category: "Customers and payments", summary: "Review and answer support tickets", ideas: ["group this week's tickets by topic", "draft a reply to the oldest open ticket, without sending it"] },
  { id: "stripe", name: "Stripe", site: "dashboard.stripe.com", category: "Customers and payments", summary: "Check payments and invoices", ideas: ["list the invoices that are past due", "compare this month's revenue with last month's"] },
  { id: "github", name: "GitHub", site: "github.com", category: "Design and development", summary: "Read code, issues and reviews", ideas: ["list the reviews waiting for me", "summarize what was released this month"] },
  { id: "figma", name: "Figma", site: "figma.com", category: "Design and development", summary: "Look through designs and comments", ideas: ["summarize the open comments on a file", "list the screens in a design"] },
  { id: "miro", name: "Miro", site: "miro.com", category: "Design and development", summary: "Turn boards into notes", ideas: ["write up the notes from a board", "group the sticky notes on a board by theme"] },
]

export function marketplaceApps(connectors: WorkspaceStatus["connectors"]): readonly CatalogApp[] {
  if (!connectors?.length) return APPS
  const configured = new Map(connectors.map((connector) => [connector.name, connector]))
  const apps = APPS.map((app) => {
    const connector = configured.get(app.id)
    configured.delete(app.id)
    return connector ? { ...app, connector } : app
  })
  for (const connector of configured.values()) {
    apps.push({ id: connector.name, name: connector.name, site: "", category: "Connectors", summary: "Provided by your admin", ideas: [], connector })
  }
  return apps
}

const ADDED_KEY = "loftbox:apps:v1"

export function readAddedApps(): readonly string[] {
  if (typeof localStorage === "undefined") return []
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(ADDED_KEY) ?? "[]")
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []
  } catch (error) {
    void error
    return []
  }
}

export function writeAddedApps(ids: readonly string[]): void {
  if (typeof localStorage === "undefined") return
  try {
    localStorage.setItem(ADDED_KEY, JSON.stringify(ids))
  } catch (error) {
    void error
  }
}

export function appPrompt(app: CatalogApp, idea = ""): string {
  if (app.connector) return `Use the ${app.connector.name} connector to ${idea}`
  return `Use ${app.name} in the desktop browser to ${idea}`
}

export function withPrompt(text: string, prompt: string): string {
  const kept = text.trimEnd()
  return kept.length === 0 ? prompt : `${kept}\n\n${prompt}`
}
