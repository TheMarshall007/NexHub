export function applyDotenvValues(
  parsed: Record<string, string> | undefined,
  environment: NodeJS.ProcessEnv = process.env,
): void {
  if (!parsed) return;

  for (const [name, value] of Object.entries(parsed)) {
    const inherited = environment[name];
    if (inherited === undefined || inherited.trim() === "") {
      environment[name] = value;
    }
  }
}
