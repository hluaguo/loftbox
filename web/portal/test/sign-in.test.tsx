import { render, screen } from "@solidjs/testing-library"
import { expect, test } from "vitest"
import { createPortalApi } from "../src/api.ts"
import { App } from "../src/app.tsx"

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

test("lists every configured provider with its preset", async () => {
  const api = createPortalApi(async () =>
    json([
      { name: "corp", preset: "generic" },
      { name: "google", preset: "google" },
    ]),
  )
  render(() => <App path="/" query="" api={api} />)
  const corp = await screen.findByRole("link", { name: /corp/i })
  expect(screen.getByRole("link", { name: /google/i })).toBeTruthy()
  expect(screen.getByText("Generic")).toBeTruthy()
  expect(screen.getByText("Google")).toBeTruthy()
  expect(corp.getAttribute("href")).toBe("/login?provider=corp")
})

test("a single provider omits the preset line", async () => {
  const api = createPortalApi(async () => json([{ name: "corp", preset: "generic" }]))
  render(() => <App path="/" query="" api={api} />)
  expect(await screen.findByText("corp")).toBeTruthy()
  expect(screen.queryByText("Generic")).toBeNull()
  expect(screen.getAllByRole("link")).toHaveLength(1)
})

test("a signed-out visit adds the one line above the rows", async () => {
  const api = createPortalApi(async () => json([{ name: "corp", preset: "generic" }]))
  render(() => <App path="/" query="?signedout=1" api={api} />)
  expect(await screen.findByText("You're signed out.")).toBeTruthy()
  expect(await screen.findByRole("link", { name: /corp/i })).toBeTruthy()
})

test.each([
  ["denied", "The identity provider refused the sign-in."],
  ["provider", "The sign-in provider didn't answer."],
  ["exchange", "Sign-in didn't finish at the identity provider."],
])("a %s failure names the reason and keeps the rows", async (code, sentence) => {
  const api = createPortalApi(async () => json([{ name: "corp", preset: "generic" }]))
  render(() => <App path="/" query={`?error=${code}`} api={api} />)
  expect(await screen.findByText(sentence)).toBeTruthy()
  expect(await screen.findByRole("link", { name: /corp/i })).toBeTruthy()
})
