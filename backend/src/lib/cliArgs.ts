/**
 * Reads an optional string CLI flag in either `--name=value` or `--name value` form.
 * Throws if the flag is present with a blank value so targets are never silently dropped.
 */
export function readCliFlagValue(argv: string[], flagName: string): string | undefined {
  const equalsPrefix = `${flagName}=`;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === flagName) {
      const next = argv[i + 1];
      if (!next || next.startsWith('--') || !next.trim()) {
        throw new Error(`${flagName} requires a non-empty value`);
      }
      return next.trim();
    }
    if (token.startsWith(equalsPrefix)) {
      const value = token.slice(equalsPrefix.length).trim();
      if (!value) {
        throw new Error(`${flagName} requires a non-empty value`);
      }
      return value;
    }
  }

  return undefined;
}
