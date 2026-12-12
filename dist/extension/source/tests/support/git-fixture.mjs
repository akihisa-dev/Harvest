// Git hooks export repository-specific paths even when the child changes cwd.
export function fixtureEnvironment(parent = process.env) {
  return Object.fromEntries(Object.entries(parent).filter(([key]) => !/^GIT_/i.test(key)));
}
