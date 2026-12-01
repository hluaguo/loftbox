import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const oxlint = join(here, 'node_modules', 'oxlint', 'bin', 'oxlint')
const configPath = join(here, 'oxlintrc.json')
const prefix = 'oxlint:'
const exemptionsPath = 'lint/exemptions.json'

function targets(root) {
  const out = ['agent/src', 'agent/test', 'agent/e2e', 'claude/src', 'claude/test', 'codex/src', 'codex/test'].filter((d) => existsSync(join(root, d)))
  const web = join(root, 'web')
  if (existsSync(web)) {
    for (const app of readdirSync(web).toSorted()) {
      for (const part of ['src', 'test']) {
        const dir = join('web', app, part)
        if (existsSync(join(root, dir)) && statSync(join(root, dir)).isDirectory()) out.push(dir)
      }
    }
  }
  return out
}

function ruleName(code) {
  const match = /^([\w@/.-]+)\(([\w-]+)\)$/.exec(code ?? '')
  if (!match) throw new Error(`oxlint emitted an unrecognised rule code ${JSON.stringify(code)}`)
  return `${prefix}${match[1]}/${match[2]}`
}

function runOxlint(root, dirs) {
  try {
    return execFileSync(process.execPath, [oxlint, '-c', configPath, '-f', 'json', '--deny-warnings', ...dirs], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 })
  } catch (err) {
    if (err.status === 1 && err.stdout) return err.stdout
    throw new Error(`oxlint failed: ${err.stderr || err.message}`)
  }
}

let rules

function knownRules() {
  rules ??= loadRules()
  return rules
}

function loadRules() {
  const known = new Set()
  const listing = JSON.parse(execFileSync(process.execPath, [oxlint, '--rules', '-f', 'json'], { encoding: 'utf8', maxBuffer: 64 << 20 }))
  for (const r of listing) known.add(`${prefix}${r.scope}/${r.value}`)
  const config = JSON.parse(readFileSync(configPath, 'utf8'))
  const jsPlugins = new Set((config.jsPlugins ?? []).map((p) => p.name))
  for (const block of [config, ...(config.overrides ?? [])]) {
    for (const name of Object.keys(block.rules ?? {})) {
      const [plugin] = name.split('/')
      if (jsPlugins.has(plugin)) known.add(`${prefix}${name}`)
    }
  }
  return known
}

function loadExemptions(root) {
  const file = join(root, exemptionsPath)
  if (!existsSync(file)) throw new Error(`${exemptionsPath} is missing`)
  const parsed = JSON.parse(readFileSync(file, 'utf8'))
  return (parsed.exemptions ?? []).filter((e) => e.rule.startsWith(prefix))
}

export function lint(root) {
  const absRoot = resolve(root)
  const dirs = targets(absRoot)
  if (dirs.length === 0) throw new Error(`no agent/, claude/, codex/ or web/ sources under ${absRoot}`)
  const report = JSON.parse(runOxlint(absRoot, dirs))
  const exemptions = loadExemptions(absRoot)
  const known = knownRules()
  const used = new Set()
  const findings = []
  for (const d of report.diagnostics ?? []) {
    const rule = ruleName(d.code)
    const path = relative(absRoot, resolve(absRoot, d.filename)).replaceAll('\\', '/')
    const span = d.labels?.[0]?.span
    const index = exemptions.findIndex((e) => e.rule === rule && e.path === path)
    if (index >= 0) {
      used.add(index)
      continue
    }
    findings.push({ path, line: span?.line ?? 0, col: span?.column ?? 0, rule, message: d.message })
  }
  exemptions.forEach((e, i) => {
    if (!known.has(e.rule)) findings.push({ path: exemptionsPath, line: 0, col: 0, rule: 'exemptions', message: `unknown rule ${JSON.stringify(e.rule)}` })
    else if (!used.has(i)) findings.push({ path: exemptionsPath, line: 0, col: 0, rule: 'exemptions', message: `stale exemption ${e.rule} ${e.path}: delete it and lower the budget` })
  })
  return findings.toSorted((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.col - b.col || a.rule.localeCompare(b.rule))
}

export function format(f) {
  return f.line === 0 ? `${f.path}: ${f.rule}: ${f.message}` : `${f.path}:${f.line}:${f.col}: ${f.rule}: ${f.message}`
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ?? process.cwd()
  try {
    const findings = lint(root)
    for (const f of findings) process.stdout.write(`${format(f)}\n`)
    if (findings.length > 0) {
      process.stderr.write(`loft-oxlint: ${findings.length} finding(s)\n`)
      process.exitCode = 1
    }
  } catch (err) {
    process.stderr.write(`loft-oxlint: ${err.message}\n`)
    process.exitCode = 2
  }
}
