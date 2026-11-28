const sentences: Readonly<Record<string, string>> = {
  denied: "The identity provider refused the sign-in.",
  provider: "The sign-in provider didn't answer.",
  exchange: "Sign-in didn't finish at the identity provider.",
  refused: "Your account isn't allowed to use this workspace.",
  suspended: "Your workspace is suspended.",
  busy: "Too many sign-ins are in progress; wait a minute.",
  setup: "Your workspace couldn't be set up.",
}

export function signInError(code: string | null): string | null {
  if (code === null) return null
  return sentences[code] ?? null
}
