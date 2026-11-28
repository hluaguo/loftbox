import { For } from "solid-js"
import { cls } from "./cls.tsx"

const paths = {
  plus: ["M12 5v14", "M5 12h14"],
  send: ["M12 19V5", "m5 12 7-7 7 7"],
  stop: ["M7 7h10v10H7z"],
  check: ["m5 12.5 4.5 4.5L19 7"],
  close: ["M6 6l12 12", "M18 6 6 18"],
  chevronDown: ["m6 9 6 6 6-6"],
  chevronRight: ["m9 6 6 6-6 6"],
  monitor: ["M3 5h18v12H3z", "M8 21h8", "M12 17v4"],
  folder: ["M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v9.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"],
  file: ["M6 3h8l5 5v13H6z", "M14 3v5h5"],
  terminal: ["m5 8 4 4-4 4", "M12 17h7"],
  download: ["M12 4v11", "m7 10 5 5 5-5", "M5 20h14"],
  upload: ["M12 16V5", "m7 10 5-5 5 5", "M5 20h14"],
  spark: ["M12 3v4", "M12 17v4", "M3 12h4", "M17 12h4", "m6 6 2.5 2.5", "m15.5 15.5 2.5 2.5", "m18 6-2.5 2.5", "m8.5 15.5-2.5 2.5"],
  hand: ["M8 13V5.5a1.5 1.5 0 0 1 3 0V11", "M11 10.5V4.5a1.5 1.5 0 0 1 3 0v6", "M14 10.5V6a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-7 7h-.5a6 6 0 0 1-4.6-2.2L3.4 16a1.5 1.5 0 0 1 2.3-1.9L8 16.5"],
  alert: ["M12 4 2.5 20h19z", "M12 10v4", "M12 17.5v.01"],
  globe: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M3 12h18", "M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9z"],
  pencil: ["M4 20h4L19 9l-4-4L4 16z", "m13.5 6.5 4 4"],
  search: ["M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13z", "m20 20-4.8-4.8"],
  eye: ["M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7z", "M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z"],
  panelRight: ["M3 5h18v14H3z", "M15 5v14"],
  chat: ["M4 5h16v11H9l-5 4z"],
  circle: ["M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z"],
  more: ["M5 12h.01", "M12 12h.01", "M19 12h.01"],
  arrowDown: ["M12 5v14", "m5 12 7 7 7-7"],
  layers: ["m12 3 9 5-9 5-9-5z", "m3 13 9 5 9-5"],
  copy: ["M9 9h11v11H9z", "M5 15H4V4h11v1"],
  refresh: ["M20 11a8 8 0 0 0-14.5-4.5L4 8", "M4 4v4h4", "M4 13a8 8 0 0 0 14.5 4.5L20 16", "M20 20v-4h-4"],
  shuffle: ["M16 4h4v4", "M4 20 20 4", "M20 16v4h-4", "m15 15 5 5", "M4 4l5 5"],
  listChecks: ["m4 6 1.5 1.5L8 5", "m4 12 1.5 1.5L8 11", "m4 18 1.5 1.5L8 17", "M12 6h8", "M12 12h8", "M12 18h8"],
  table: ["M4 5h16v14H4z", "M4 10h16", "M4 15h16", "M10 5v14"],
  mail: ["M3 6h18v12H3z", "m3 7 9 6 9-6"],
  clipboard: ["M9 4h6v3H9z", "M9 5H6v15h12V5h-3", "M9 12h6", "M9 16h4"],
  paperclip: ["m20 11.5-8.3 8.3a5 5 0 0 1-7-7l8.3-8.3a3.3 3.3 0 0 1 4.7 4.7l-8.3 8.3a1.7 1.7 0 0 1-2.4-2.4l7.6-7.6"],
  plug: ["M9 3v4", "M15 3v4", "M6 7h12v4a6 6 0 0 1-12 0z", "M12 17v4"],
  book: ["M5 5.5A2.5 2.5 0 0 1 7.5 3H19v15H7.5A2.5 2.5 0 0 0 5 20.5z", "M5 20.5A2.5 2.5 0 0 1 7.5 18H19v3H7.5"],
  lock: ["M6 11h12v9H6z", "M8.5 11V8a3.5 3.5 0 0 1 7 0v3"],
  external: ["M14 4h6v6", "m20 4-9 9", "M18 14v6H4V6h6"],
  menu: ["M4 7h16", "M4 12h16", "M4 17h16"],
  quote: ["M10 7 6 12h4v5H5v-5l3-5z", "M20 7l-4 5h4v5h-5v-5l3-5z"],
  shield: ["M12 3 5 6v6c0 4 3 7 7 9 4-2 7-5 7-9V6z"],
  expand: ["M4 9V4h5", "M20 9V4h-5", "M4 15v5h5", "M20 15v5h-5"],
  compress: ["M9 4v5H4", "M15 4v5h5", "M9 20v-5H4", "M15 20v-5h5"],
  code: ["m8 8-4 4 4 4", "m16 8 4 4-4 4"],
  trash: ["M4 7h16", "M9 7V5h6v2", "M6 7l1 13h10l1-13", "M10.5 11v5", "M13.5 11v5"],
  info: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M12 11v5", "M12 8v.01"],
  settings: [
    "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z",
    "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  ],
} as const

export type IconName = keyof typeof paths

function hasExplicitSize(className?: string): boolean {
  return Boolean(className && /\b(?:size|w|h)-/.test(className))
}

export function Icon(props: { name: IconName; class?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class={cls(!hasExplicitSize(props.class) && "size-4", "shrink-0", props.class)}
    >
      <For each={paths[props.name]}>{(d) => <path d={d} />}</For>
    </svg>
  )
}

export function Spinner(props: { class?: string; label?: string }) {
  return (
    <span
      role={props.label ? "img" : undefined}
      aria-label={props.label}
      aria-hidden={props.label ? undefined : "true"}
      class={cls(
        !hasExplicitSize(props.class) && "size-4",
        "inline-flex shrink-0 items-center justify-center animate-spin motion-reduce:animate-none",
        props.class,
      )}
    >
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" class="size-full">
        <circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-opacity="0.25" stroke-width="2.5" />
        <path d="M20.5 12A8.5 8.5 0 0 0 12 3.5" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" />
      </svg>
    </span>
  )
}
