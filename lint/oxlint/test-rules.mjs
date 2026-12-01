import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { lint } from './run.mjs'

const g = (rule) => `oxlint:loftbox-guard/${rule}`

function counts(files, exemptions = []) {
  const root = mkdtempSync(join(tmpdir(), 'loft-oxlint-'))
  try {
    mkdirSync(join(root, 'lint'))
    writeFileSync(join(root, 'lint', 'exemptions.json'), JSON.stringify({ budget: exemptions.length, exemptions }))
    for (const [rel, code] of Object.entries(files)) {
      mkdirSync(dirname(join(root, rel)), { recursive: true })
      writeFileSync(join(root, rel), code)
    }
    const out = {}
    for (const f of lint(root)) out[f.rule] = (out[f.rule] ?? 0) + 1
    return out
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const cases = [
  ['no-comments rejects line and block comments in agent', { 'agent/src/a.ts': '// why\nexport const a = 1 /* no */\n' }, { [g('no-comments')]: 2 }],
  ['no-comments rejects comments in web', { 'web/portal/src/a.ts': '/** doc */\nexport const a = 1\n' }, { [g('no-comments')]: 1 }],
  ['no-comments allows declaration files', { 'agent/src/env.d.ts': '/// <reference types="node" />\nexport type A = string\n' }, {}],
  ['no-cross-boundary-import rejects agent reaching outside agent/', { 'agent/src/a.ts': "import { x } from '../../web/shared/src/x.ts'\nexport const a = x\n" }, { [g('no-cross-boundary-import')]: 1 }],
  ['no-cross-boundary-import rejects one web app importing another', { 'web/portal/src/a.ts': "import { x } from '../../admin/src/x.ts'\nexport const a = x\n" }, { [g('no-cross-boundary-import')]: 1 }],
  ['Playwright runner can use Node builtins, but browser app code cannot', { 'web/e2e/test/fixture.ts': "import { mkdtemp } from 'node:fs/promises'\nexport const a = mkdtemp\n", 'web/workspace/test/a.ts': "import { mkdtemp } from 'node:fs/promises'\nexport const a = mkdtemp\n", 'web/e2e/src/a.ts': "import { mkdtemp } from 'node:fs/promises'\nexport const a = mkdtemp\n" }, { [g('no-cross-boundary-import')]: 2 }],
  ['Playwright runner remains independent of app internals', { 'web/e2e/test/a.ts': "import { x } from '../../workspace/src/x.ts'\nexport const a = x\n" }, { [g('no-cross-boundary-import')]: 1 }],
  ['no-cross-boundary-import rejects node builtins in browser code', { 'web/portal/src/a.ts': "import { readFile } from 'node:fs/promises'\nimport path from 'path/posix'\nexport const a = [readFile, path]\n" }, { [g('no-cross-boundary-import')]: 2 }],
  ['no-cross-boundary-import rejects web packages other than shared', { 'web/portal/src/a.ts': "import { x } from '@loftbox/admin'\nexport const a = x\n" }, { [g('no-cross-boundary-import')]: 1 }],
  ['no-cross-boundary-import rejects dynamic import with a computed path', { 'agent/src/a.ts': 'export const load = (p: string) => import(p)\n' }, { [g('no-cross-boundary-import')]: 1 }],
  ['no-cross-boundary-import allows shared and siblings', { 'web/portal/src/views/a.ts': "import { api } from '@loftbox/shared/api'\nimport { b } from '../b.ts'\nexport const a = [api, b]\n" }, {}],
  ['no-raw-effect rejects createEffect in an app', { 'web/portal/src/a.ts': "import { createEffect } from 'solid-js'\nexport const a = createEffect\n" }, { [g('no-raw-effect')]: 1 }],
  ['no-raw-effect allows the shared effects module', { 'web/shared/src/effects.ts': "import { createEffect } from 'solid-js'\nexport const a = createEffect\n" }, {}],
  ['no-direct-fetch-in-ui rejects fetch, window.fetch and WebSocket', { 'web/portal/src/a.ts': "export const a = () => [fetch('/x'), window.fetch('/y'), new WebSocket('ws://z')]\n" }, { [g('no-direct-fetch-in-ui')]: 3 }],
  ['no-direct-fetch-in-ui allows shared api and shadowed names', { 'web/shared/src/api/client.ts': "export const a = () => fetch('/x')\n", 'web/portal/src/b.ts': 'export function b(fetch: () => number) {\n  return fetch()\n}\n' }, {}],
  ['no-raw-workspace-storage rejects direct storage globals outside the tenant-bound module', { 'web/workspace/src/a.ts': "export const a = () => [localStorage.getItem('a'), sessionStorage.getItem('b'), window.localStorage, globalThis['sessionStorage'], self.localStorage]\n" }, { [g('no-raw-workspace-storage')]: 5 }],
  ['no-raw-workspace-storage allows the storage module, other apps, tests and shadowed names', { 'web/workspace/src/state/storage.ts': "export const a = () => [localStorage, sessionStorage]\n", 'web/workspace/src/b.ts': "export const b = (localStorage: number, sessionStorage: number, window: { localStorage: number }) => [localStorage, sessionStorage, window.localStorage]\n", 'web/workspace/test/b.test.ts': "export const a = () => localStorage.getItem('test')\n", 'web/portal/src/a.ts': "export const a = () => sessionStorage.getItem('portal')\n" }, {}],
  ['no-static-file-input-value rejects empty controlled values on the named FileInput and an alias', { 'web/workspace/src/A.tsx': "import { FileInput } from '@ui-sdk/solid/file-input'\nexport const A = () => <FileInput multiple value={[]} />\n", 'web/portal/src/B.tsx': "import { FileInput as Picker } from '@ui-sdk/solid/file-input'\nexport const B = () => <Picker value={[]} />\n" }, { [g('no-static-file-input-value')]: 2 }],
  ['no-static-file-input-value allows defaults, reactive values, nonempty arrays, unrelated components and tests', { 'web/workspace/src/A.tsx': "import { FileInput as Picker, FileInputTrigger as Trigger } from '@ui-sdk/solid/file-input'\nimport { createSignal } from 'solid-js'\nexport function A() {\n  const [files, setFiles] = createSignal<File[]>([])\n  return <><Picker defaultValue={[]} /><Picker value={files()} onValueChange={setFiles} /><Picker value={[new File([], 'a.txt')]} /><Trigger value={[]} /></>\n}\n", 'web/workspace/src/B.tsx': "import { FileInput } from './other.tsx'\nexport const B = () => <FileInput value={[]} />\n", 'web/workspace/test/C.test.tsx': "import { FileInput } from '@ui-sdk/solid/file-input'\nexport const C = () => <FileInput value={[]} />\n" }, {}],
  ['no-static-file-input-value ignores a shadowed FileInput import', { 'web/workspace/src/A.tsx': "import { FileInput as Picker } from '@ui-sdk/solid/file-input'\nexport const A = () => <Picker defaultValue={[]} />\nexport const B = (Picker: (props: { value: File[] }) => unknown) => <Picker value={[]} />\n" }, { 'oxlint:eslint/no-shadow': 1 }],
  ['no-unsafe-dom-html rejects innerHTML, insertAdjacentHTML, document.write and eval', { 'web/portal/src/a.ts': "export function a(el: HTMLElement, s: string) {\n  el.innerHTML = s\n  el.insertAdjacentHTML('beforeend', s)\n  document.write(s)\n  return eval(s)\n}\n" }, { [g('no-unsafe-dom-html')]: 4, 'oxlint:eslint/no-eval': 1 }],
  ['no-raw-colors rejects hex and rgb outside the theme', { 'web/portal/src/a.ts': "export const a = { color: '#fff', bg: `rgb(${1}, 2, 3)` }\n" }, { [g('no-raw-colors')]: 2 }],
  ['no-raw-colors allows the theme module', { 'web/shared/src/theme.ts': "export const ink = '#101820'\n" }, {}],
  ['no-cross-boundary-import keeps agent and claude apart', { 'agent/src/a.ts': 'export const a = 1\n', 'claude/src/a.ts': "import { a } from '../../agent/src/a.ts'\nexport const b = a\n" }, { [g('no-cross-boundary-import')]: 1 }],
  ['no-unconfined-fs rejects node:fs outside confined', { 'agent/src/a.ts': "import { readFile } from 'node:fs/promises'\nexport const a = readFile\n" }, { [g('no-unconfined-fs')]: 1 }],
  ['no-unconfined-fs allows confined and tests', { 'agent/src/confined/index.ts': "import { readFile } from 'node:fs/promises'\nexport const a = readFile\n", 'agent/test/a.test.ts': "import { readFile } from 'node:fs/promises'\nexport const a = readFile\n" }, {}],
  ['no-child-process rejects child_process outside tools/shell', { 'agent/src/a.ts': "import { spawn } from 'node:child_process'\nexport const a = spawn\n" }, { [g('no-child-process')]: 1 }],
  ['no-child-process allows tools/shell', { 'agent/src/tools/shell/index.ts': "import { spawn } from 'node:child_process'\nexport const a = spawn\n" }, {}],
  ['claude starts processes only in process.ts and reads files only in confined', { 'claude/src/process.ts': "import { spawn } from 'node:child_process'\nexport const a = spawn\n", 'claude/src/confined/index.ts': "import { readFile } from 'node:fs/promises'\nexport const a = readFile\n", 'claude/src/tools/shell/index.ts': "import { spawn } from 'node:child_process'\nexport const a = spawn\n", 'claude/src/a.ts': "import { readFile } from 'node:fs/promises'\nexport const a = readFile\n" }, { [g('no-child-process')]: 1, [g('no-unconfined-fs')]: 1 }],
  ['codex follows the agent process and import boundaries', { 'codex/src/process.ts': "import { spawn } from 'node:child_process'\nexport const s = spawn\n", 'codex/src/confined/index.ts': "import { readFile } from 'node:fs/promises'\nexport const f = readFile\n", 'codex/src/a.ts': "import { spawn } from 'node:child_process'\nimport { readFile } from 'node:fs/promises'\nimport { a } from '../../agent/src/a.ts'\nexport const b = [spawn, readFile, a]\n", 'agent/src/a.ts': 'export const a = 1\n' }, { [g('no-child-process')]: 1, [g('no-unconfined-fs')]: 1, [g('no-cross-boundary-import')]: 1 }],
  ['claude follows the agent rules on comments, model ids and fetch', { 'claude/src/a.ts': "// why\nexport const a = ['claude-sonnet-5-5', fetch('http://x')]\n" }, { [g('no-comments')]: 1, [g('no-provider-literal')]: 1, [g('no-unbounded-fetch')]: 1 }],
  ['no-provider-literal rejects provider URLs, keys and built-in catalogs', { 'agent/src/a.ts': "import { x } from '@earendil-works/pi-ai/providers/openai'\nexport const a = ['https://api.openai.com/v1', 'sk-abcdefghijkl', x]\n" }, { [g('no-provider-literal')]: 3 }],
  ['no-provider-literal lets only catalog.ts read model data, never providers', { 'agent/src/catalog.ts': "export const a = () => import('@earendil-works/pi-ai/providers/openai.models')\nexport const b = () => import('@earendil-works/pi-ai/providers/openai')\nexport { builtinModels } from '@earendil-works/pi-ai/providers/all'\n", 'agent/src/a.ts': "export const a = () => import('@earendil-works/pi-ai/providers/openai.models')\nexport { getModel } from '@earendil-works/pi-ai/compat'\n" }, { [g('no-provider-literal')]: 4 }],
  ['no-provider-literal accepts a provider name only as the key of its own model data', { 'agent/src/catalog.ts': "export const a = { 'qwen-token-plan': () => import('@earendil-works/pi-ai/providers/qwen-token-plan.models') }\nexport const b = { 'qwen-token-plan': () => import('@earendil-works/pi-ai/providers/openai.models') }\nexport const c = { 'qwen-token-plan': 1 }\nexport const d = 'qwen-token-plan'\n", 'agent/src/a.ts': "export const a = { 'qwen-token-plan': 1 }\n" }, { [g('no-provider-literal')]: 4 }],
  ['no-provider-literal rejects hardcoded model ids in agent/src only', { 'agent/src/a.ts': "export const a = ['gpt-5.1', 'claude-sonnet-5-5', 'gemini-3-pro', 'o4-mini', 'gpt']\n", 'agent/test/a.test.ts': "export const m = 'claude-x'\n" }, { [g('no-provider-literal')]: 4 }],
  ['no-provider-literal confines createProvider to models.ts', { 'agent/src/a.ts': "import { createProvider } from '@earendil-works/pi-ai'\nexport const a = createProvider\nexport const b = () => createProvider()\n", 'agent/src/models.ts': "import { createProvider } from '@earendil-works/pi-ai'\nexport const b = () => createProvider()\n" }, { [g('no-provider-literal')]: 1 }],
  ['no-unbounded-fetch requires a signal in agent', { 'agent/src/a.ts': "export const a = (signal: AbortSignal) => [fetch('http://x'), fetch('http://y', { signal })]\n" }, { [g('no-unbounded-fetch')]: 1 }],
  ['solid rules apply to web components', { 'web/portal/src/A.tsx': "export function A({ name }: { name: string }) {\n  return <div>{name}</div>\n}\nexport function B(props: { name: string }) {\n  const name = props.name\n  return <div>{name}</div>\n}\n" }, { 'oxlint:solid/no-destructure': 1, 'oxlint:solid/reactivity': 1 }],
  ['solid rules stay out of agent', { 'agent/src/a.ts': 'export function a({ name }: { name: string }) {\n  return name\n}\n' }, {}],
  ['landmines catches discarded silent promise catches', { 'agent/src/a.ts': 'export function a(p: Promise<void>) {\n  p.catch(() => undefined)\n}\n' }, { 'oxlint:landmines/no-silent-catch': 1 }],
  ['empty catch blocks are banned', { 'agent/src/a.ts': 'export function a(f: () => void) {\n  try {\n    f()\n  } catch {}\n}\n' }, { 'oxlint:eslint/no-empty': 1 }],
  ['exemptions suppress a named finding', { 'agent/src/a.ts': '// kept\nexport const a = 1\n' }, {}, [{ rule: g('no-comments'), path: 'agent/src/a.ts', reason: 'fixture' }]],
  ['stale exemptions are findings', { 'agent/src/a.ts': 'export const a = 1\n' }, { exemptions: 1 }, [{ rule: g('no-comments'), path: 'agent/src/a.ts', reason: 'fixture' }]],
  ['unknown exemption rules are findings', { 'agent/src/a.ts': 'export const a = 1\n' }, { exemptions: 1 }, [{ rule: g('no-such-rule'), path: 'agent/src/a.ts', reason: 'fixture' }]],
]

for (const [name, files, expected, exemptions] of cases) {
  test(name, () => {
    assert.deepEqual(counts(files, exemptions), expected)
  })
}
