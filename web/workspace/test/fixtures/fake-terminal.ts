import type { TerminalApi } from "@loftbox/shared/api"
import type { MemoryFs } from "./memory-fs.ts"

const PROMPT = "loft@workspace:~$ "

export function createFakeTerminal(fs: MemoryFs): TerminalApi {
  const run = (command: string): string => {
    const [name, ...args] = command.trim().split(/\s+/)
    switch (name) {
      case "":
        return ""
      case "pwd":
        return "/var/lib/loft/workspace\n"
      case "whoami":
        return "loft\n"
      case "ls":
        return `${fs.list().map((entry) => entry.path).join("\n")}\n`
      case "cat": {
        const file = args[0] ? fs.get(args[0]) : undefined
        return file ? file.content : `cat: ${args[0] ?? ""}: No such file\n`
      }
      case "echo":
        return `${args.join(" ")}\n`
      default:
        return `${name}: not available in the test terminal\n`
    }
  }
  return {
    open(onData) {
      let line = ""
      let open = true
      queueMicrotask(() => onData(`Workspace shell. Files you and your agents create live here.\n${PROMPT}`))
      return {
        ready: Promise.resolve(),
        resize() {
          return undefined
        },
        write(data) {
          if (!open) return false
          for (const char of data) {
            if (char === "\r") {
              onData(`\n${run(line)}${PROMPT}`)
              line = ""
            } else {
              line += char
              onData(char)
            }
          }
          return true
        },
        close() {
          open = false
        },
      }
    },
  }
}
