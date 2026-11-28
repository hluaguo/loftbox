import { isStubbed, stubRegistry, stubsOf } from "@loftbox/shared/stub"
import { expect, test } from "vitest"
import { createTestLoftd } from "./fixtures/test-loftd.ts"

test("every stubbed loftd seam is registered, so the prototype notice lists it", () => {
  const loftd = createTestLoftd()
  const stubbedMembers = Object.entries(loftd)
    .filter(([, member]) => isStubbed(member))
    .map(([name]) => `loftd.${name}`)
  expect(stubbedMembers.toSorted()).toEqual(["loftd.connectors", "loftd.desktop", "loftd.files", "loftd.sessions", "loftd.signIn", "loftd.status", "loftd.terminal"])
  expect(stubRegistry().map((s) => s.id).toSorted()).toEqual(stubbedMembers.toSorted())
  expect(stubsOf(loftd).map((s) => s.id).toSorted()).toEqual(stubbedMembers.toSorted())
  expect(stubsOf({ plain: {} })).toEqual([])
})
