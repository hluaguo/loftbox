export async function within<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  const limit = Promise.withResolvers<never>();
  const timer = setTimeout(() => limit.reject(new Error(message)), ms);
  try {
    return await Promise.race([work, limit.promise]);
  } finally {
    clearTimeout(timer);
  }
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function logFailure(what: string): (err: unknown) => void {
  return (err) => {
    process.stderr.write(`${what}: ${errorText(err)}\n`);
  };
}
