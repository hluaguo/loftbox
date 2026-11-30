import { builtinModules } from 'node:module'
import { posix } from 'node:path'

const NODE_BUILTINS = new Set(builtinModules)
const HOST_OBJECTS = new Set(['window', 'globalThis', 'self'])
const NETWORK_GLOBALS = new Set(['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource'])
const STORAGE_GLOBALS = new Set(['localStorage', 'sessionStorage'])
const EFFECTS = new Set(['createEffect', 'createRenderEffect', 'createComputed', 'onMount', 'onCleanup', 'createReaction'])
const HTML_SINK_METHODS = new Set(['insertAdjacentHTML', 'setHTMLUnsafe', 'createContextualFragment'])
const HTML_SINK_PROPERTIES = new Set(['innerHTML', 'outerHTML'])
const HTML_SINK_ATTRIBUTES = new Set(['innerHTML', 'outerHTML', 'srcdoc', 'srcDoc', 'textContent'])
const CODE_EVAL = new Set(['eval', 'Function'])
const FS_MODULES = new Set(['fs', 'fs/promises', 'node:fs', 'node:fs/promises'])
const CHILD_PROCESS = new Set(['child_process', 'node:child_process'])
const RAW_COLOR_RE = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\(/
const PROVIDER_URL_RE = /\b(?:api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|openrouter\.ai|api\.mistral\.ai|api\.groq\.com|api\.x\.ai|bedrock-runtime)\b/
const MODEL_ID_RE = /^(?:gpt-\d|o\d(?:-|$)|chatgpt-|claude-|gemini-|deepseek-|grok-|mistral-|codestral-|llama-?\d|qwen\d?-)/i
const PROVIDER_KEY_RE = /\b(?:sk-[A-Za-z0-9_-]{8,}|sk-ant-[A-Za-z0-9_-]+|AIza[0-9A-Za-z_-]{20,})/
const PIAI_CATALOG_RE = /^@earendil-works\/pi-ai\/(?:providers\/|compat$)/
const PIAI_MODEL_DATA_RE = /^@earendil-works\/pi-ai\/providers\/[a-z0-9-]+\.models$/
const processHome = { agent: 'tools/shell', claude: 'process.ts' }
const TS_EXPRESSION_WRAPPERS = new Set(['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'TSTypeAssertion', 'TSInstantiationExpression'])

function normalize(filePath) {
  return (filePath ?? '').replace(/\\/g, '/')
}

function area(filePath) {
  const f = normalize(filePath)
  const agent = /(?:^|\/)(agent|claude)\/(src|test|e2e)\/(.+)$/.exec(f)
  if (agent) return { kind: 'agent', app: agent[1], part: agent[2], rel: agent[3], root: f.slice(0, agent.index + (agent[0].startsWith('/') ? 1 : 0)) + agent[1] }
  const web = /(?:^|\/)web\/([a-z][a-z0-9-]*)\/(src|test)\/(.+)$/.exec(f)
  if (web) return { kind: 'web', app: web[1], part: web[2], rel: web[3], root: f.slice(0, web.index + (web[0].startsWith('/') ? 1 : 0)) + 'web' }
  return { kind: 'other' }
}

function isDeclaration(filePath) {
  return /\.d\.[cm]?tsx?$/.test(filePath)
}

function staticPropertyName(member) {
  if (member?.type !== 'MemberExpression') return null
  if (!member.computed && member.property?.type === 'Identifier') return member.property.name
  if (member.computed && member.property?.type === 'Literal' && typeof member.property.value === 'string') return member.property.value
  return null
}

function isValueReference(node) {
  const parent = node.parent
  if (!parent) return true
  if (parent.type === 'MemberExpression' && parent.property === node && !parent.computed) return false
  if ((parent.type === 'Property' || parent.type === 'MethodDefinition' || parent.type === 'PropertyDefinition') && parent.key === node && !parent.computed && !parent.shorthand) return false
  if (parent.type === 'ImportSpecifier' || parent.type === 'ExportSpecifier' || parent.type === 'ImportDefaultSpecifier' || parent.type === 'ImportNamespaceSpecifier') return false
  if (parent.type === 'LabeledStatement' || parent.type === 'BreakStatement' || parent.type === 'ContinueStatement') return false
  return !(parent.type?.startsWith('TS') && !TS_EXPRESSION_WRAPPERS.has(parent.type))
}

function resolvesToGlobal(context, node) {
  if (typeof context.sourceCode?.getScope !== 'function') throw new Error('loftbox-guard requires sourceCode.getScope(); upgrade oxlint.')
  for (let scope = context.sourceCode.getScope(node); scope; scope = scope.upper) {
    const variable = scope.set?.get(node.name)
    if (variable && variable.defs.length > 0) return false
  }
  return true
}

function globalReferences(context, names, report) {
  return {
    Identifier(node) {
      if (names.has(node.name) && isValueReference(node) && resolvesToGlobal(context, node)) report(node, node.name)
    },
    MemberExpression(node) {
      const name = staticPropertyName(node)
      if (name && names.has(name) && node.object?.type === 'Identifier' && HOST_OBJECTS.has(node.object.name) && resolvesToGlobal(context, node.object)) report(node, name)
    },
  }
}

function resolvesToNamedImport(context, node, source, imported) {
  for (let scope = context.sourceCode.getScope(node); scope; scope = scope.upper) {
    const variable = scope.set?.get(node.name)
    if (!variable || variable.defs.length === 0) continue
    return variable.defs.some((definition) => {
      const spec = definition.node
      return spec?.type === 'ImportSpecifier'
        && (spec.imported.name ?? spec.imported.value) === imported
        && (definition.parent ?? spec.parent)?.source?.value === source
    })
  }
  return false
}

function moduleSources(report) {
  const check = (node) => {
    if (node.source && typeof node.source.value === 'string') report(node.source, node.source.value)
  }
  return {
    ImportDeclaration: check,
    ExportNamedDeclaration: check,
    ExportAllDeclaration: check,
    ImportExpression(node) {
      if (node.source?.type === 'Literal' && typeof node.source.value === 'string') report(node.source, node.source.value)
      else report(node, null)
    },
    CallExpression(node) {
      if (node.callee?.type === 'Identifier' && node.callee.name === 'require' && node.arguments[0]?.type === 'Literal') report(node.arguments[0], node.arguments[0].value)
    },
  }
}

function stringValues(node) {
  if (node.type === 'Literal' && typeof node.value === 'string') return [node.value]
  if (node.type === 'TemplateLiteral') return node.quasis.map((q) => q.value.cooked ?? q.value.raw)
  if (node.type === 'JSXText') return [node.value]
  return []
}

function rule(description, create) {
  return { meta: { type: 'problem', docs: { description }, schema: [] }, create }
}

function inside(where, ...prefixes) {
  return prefixes.some((p) => where.rel === p || where.rel.startsWith(`${p}/`))
}

export default {
  meta: { name: 'loftbox-guard' },
  rules: {
    'no-comments': rule('Disallow comments in web/, agent/ and claude/ source', (context) => {
      if (area(context.filename).kind === 'other' || isDeclaration(context.filename)) return {}
      return {
        Program() {
          for (const comment of context.sourceCode.getAllComments()) {
            context.report({ loc: comment.loc, message: 'Comments are banned: express intent with names, types or an enforced check.' })
          }
        },
      }
    }),

    'no-cross-boundary-import': rule('Keep agent/, claude/, each web app and web/shared apart', (context) => {
      const where = area(context.filename)
      if (where.kind === 'other') return {}
      const dir = posix.dirname(normalize(context.filename))
      const nodeBrowserRunner = where.kind === 'web' && where.app === 'e2e' && where.part === 'test'
      return moduleSources((node, specifier) => {
        if (specifier === null) {
          context.report({ node, message: 'import() needs a string literal so boundaries can be checked.' })
          return
        }
        if (where.kind === 'web' && !nodeBrowserRunner && (specifier.startsWith('node:') || NODE_BUILTINS.has(specifier.split('/')[0]))) {
          context.report({ node, message: `Browser code cannot import the Node module ${specifier}.` })
          return
        }
        if (!specifier.startsWith('.')) {
          if (where.kind === 'web' && specifier.startsWith('@loftbox/') && specifier !== '@loftbox/shared' && !specifier.startsWith('@loftbox/shared/')) {
            context.report({ node, message: `web/${where.app} may import only @loftbox/shared from other workspace packages.` })
          }
          if (where.kind === 'agent' && specifier.startsWith('@loftbox/')) {
            context.report({ node, message: `${where.app}/ cannot import web packages.` })
          }
          return
        }
        const target = posix.resolve(dir, specifier)
        if (where.kind === 'agent' && !target.startsWith(`${where.root}/`)) {
          context.report({ node, message: `${where.app}/ cannot import ${specifier} from outside ${where.app}/.` })
        }
        if (where.kind === 'web') {
          const own = `${where.root}/${where.app}/`
          if (!target.startsWith(own)) context.report({ node, message: `web/${where.app} reaches outside itself with ${specifier}; share code through @loftbox/shared.` })
        }
      })
    }),

    'no-raw-effect': rule('Confine Solid effects to web/shared/src/effects', (context) => {
      const where = area(context.filename)
      if (where.kind !== 'web' || (where.app === 'shared' && inside(where, 'effects.ts', 'effects'))) return {}
      const report = (node, name) => context.report({ node, message: `Use a named, self-cleaning primitive from @loftbox/shared/effects instead of ${name}.` })
      return {
        ImportDeclaration(node) {
          const source = node.source?.value
          if (source !== 'solid-js' && source !== 'solid-js/web' && source !== '@solidjs/signals') return
          for (const spec of node.specifiers ?? []) {
            const imported = spec.type === 'ImportSpecifier' ? (spec.imported.name ?? spec.imported.value) : null
            if (imported && EFFECTS.has(imported)) report(spec, imported)
          }
        },
      }
    }),

    'no-direct-fetch-in-ui': rule('Confine browser network I/O to web/shared/src/api', (context) => {
      const where = area(context.filename)
      if (where.kind !== 'web' || where.part !== 'src' || (where.app === 'shared' && inside(where, 'api'))) return {}
      return globalReferences(context, NETWORK_GLOBALS, (node, name) => context.report({ node, message: `Call the typed client in @loftbox/shared/api instead of ${name}.` }))
    }),

    'no-raw-workspace-storage': rule('Confine workspace browser storage to its tenant-bound module', (context) => {
      const where = area(context.filename)
      if (where.kind !== 'web' || where.app !== 'workspace' || where.part !== 'src' || where.rel === 'state/storage.ts') return {}
      return globalReferences(context, STORAGE_GLOBALS, (node, name) => context.report({ node, message: `Use the tenant-bound functions in state/storage.ts instead of ${name}.` }))
    }),

    'no-static-file-input-value': rule('FileInput selection must use a writable reactive value or an uncontrolled default', (context) => {
      const where = area(context.filename)
      if (where.kind !== 'web' || where.part !== 'src') return {}
      return {
        JSXOpeningElement(node) {
          if (node.name?.type !== 'JSXIdentifier' || !resolvesToNamedImport(context, node.name, '@ui-sdk/solid/file-input', 'FileInput')) return
          for (const attr of node.attributes) {
            if (attr.type !== 'JSXAttribute' || attr.name?.type !== 'JSXIdentifier' || attr.name.name !== 'value') continue
            const value = attr.value?.type === 'JSXExpressionContainer' ? attr.value.expression : null
            if (value?.type === 'ArrayExpression' && value.elements.length === 0) {
              context.report({ node: attr, message: 'FileInput must commit selection changes: use a reactive value with onValueChange, or defaultValue instead of value={[ ]}.' })
            }
          }
        },
      }
    }),

    'no-unsafe-dom-html': rule('Disallow HTML injection and dynamic code', (context) => {
      if (area(context.filename).kind !== 'web') return {}
      const evals = globalReferences(context, CODE_EVAL, (node, name) => context.report({ node, message: `Do not use ${name}.` }))
      return {
        ...evals,
        JSXAttribute(node) {
          const name = node.name?.type === 'JSXIdentifier' ? node.name.name : node.name?.name?.name
          if (HTML_SINK_ATTRIBUTES.has(name) && name !== 'textContent') context.report({ node, message: `Do not set ${name}; render nodes with JSX.` })
        },
        AssignmentExpression(node) {
          const name = staticPropertyName(node.left)
          if (name && HTML_SINK_PROPERTIES.has(name)) context.report({ node, message: `Do not assign .${name}; use textContent or JSX.` })
        },
        CallExpression(node) {
          const name = staticPropertyName(node.callee)
          if (name && HTML_SINK_METHODS.has(name)) context.report({ node, message: `Do not call .${name}().` })
          const target = node.callee?.object
          if ((name === 'write' || name === 'writeln') && target?.type === 'Identifier' && target.name === 'document') context.report({ node, message: `Do not call document.${name}().` })
        },
      }
    }),

    'no-raw-colors': rule('Colours come from the shared theme', (context) => {
      const where = area(context.filename)
      if (where.kind !== 'web' || (where.app === 'shared' && inside(where, 'theme.ts', 'theme'))) return {}
      const check = (node) => {
        for (const value of stringValues(node)) {
          if (RAW_COLOR_RE.test(value)) {
            context.report({ node, message: 'Use a theme token from @loftbox/shared/theme instead of a raw colour.' })
            return
          }
        }
      }
      return { Literal: check, TemplateLiteral: check, JSXText: check }
    }),

    'no-unconfined-fs': rule('node:fs only through agent/src/confined and claude/src/confined', (context) => {
      const where = area(context.filename)
      if (where.kind !== 'agent' || where.part !== 'src' || inside(where, 'confined')) return {}
      return moduleSources((node, specifier) => {
        if (specifier !== null && FS_MODULES.has(specifier)) context.report({ node, message: `Use ${where.app}/src/confined for file access so paths stay inside the workspace.` })
      })
    }),

    'no-child-process': rule('Processes start only in agent/src/tools/shell and claude/src/process.ts', (context) => {
      const where = area(context.filename)
      if (where.kind !== 'agent' || where.part !== 'src' || inside(where, processHome[where.app])) return {}
      return moduleSources((node, specifier) => {
        if (specifier !== null && CHILD_PROCESS.has(specifier)) context.report({ node, message: `Run processes through ${where.app}/src/${processHome[where.app]}.` })
      })
    }),

    'no-provider-literal': rule('Models come only from LOFT_MODELS_FILE', (context) => {
      const where = area(context.filename)
      if (where.kind !== 'agent' || where.part !== 'src') return {}
      const namesModelData = (node) => {
        const property = node.parent
        if (where.app !== 'agent' || where.rel !== 'catalog.ts' || property?.type !== 'Property' || property.key !== node || property.computed) return false
        const body = property.value?.body
        return body?.type === 'ImportExpression' && body.source?.value === `@earendil-works/pi-ai/providers/${node.value}.models`
      }
      const check = (node) => {
        if (namesModelData(node)) return
        for (const value of stringValues(node)) {
          if (PROVIDER_URL_RE.test(value) || PROVIDER_KEY_RE.test(value) || MODEL_ID_RE.test(value.trim())) {
            context.report({ node, message: 'Provider URLs, keys and model ids never appear in the agent; models come from LOFT_MODELS_FILE through the gateway.' })
            return
          }
        }
      }
      const sources = moduleSources((node, specifier) => {
        if (specifier === null || !PIAI_CATALOG_RE.test(specifier)) return
        if (where.rel === 'catalog.ts' && PIAI_MODEL_DATA_RE.test(specifier)) return
        context.report({ node, message: 'Built-in pi-ai provider catalogs bypass the gateway; build models from LOFT_MODELS_FILE. Only agent/src/catalog.ts reads providers/*.models, for what a listed model can do.' })
      })
      return {
        ...sources,
        Literal: check,
        TemplateLiteral: check,
        CallExpression(node) {
          sources.CallExpression(node)
          const callee = node.callee
          const name = callee?.type === 'Identifier' ? callee.name : staticPropertyName(callee)
          if ((name === 'createProvider' || name === 'builtinModels') && where.rel !== 'models.ts') {
            context.report({ node, message: `${name}() belongs in agent/src/models.ts, built from LOFT_MODELS_FILE.` })
          }
        },
      }
    }),

    'no-unbounded-fetch': rule('Network calls carry an AbortSignal', (context) => {
      const where = area(context.filename)
      if (where.kind !== 'agent' || where.part !== 'src') return {}
      return {
        CallExpression(node) {
          const callee = node.callee
          const isFetch = (callee?.type === 'Identifier' && callee.name === 'fetch' && resolvesToGlobal(context, callee)) || (staticPropertyName(callee) === 'fetch' && callee.object?.type === 'Identifier' && HOST_OBJECTS.has(callee.object.name))
          if (!isFetch) return
          const init = node.arguments[1]
          const hasSignal = init?.type === 'ObjectExpression' && init.properties.some((p) => p.type === 'Property' && !p.computed && (p.key.name === 'signal' || p.key.value === 'signal'))
          if (!hasSignal) context.report({ node, message: 'fetch() needs { signal } with a timeout, e.g. AbortSignal.any([signal, AbortSignal.timeout(ms)]).' })
        },
      }
    }),
  },
}
