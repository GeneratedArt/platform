/**
 * The connect stage statement (REL-202). It lives once in _data/ga_copy.yml and reaches the
 * page as its data-copy-connect attribute; client code never repeats it.
 */
export function connectStatement(doc: Pick<ParentNode, "querySelector"> | null, override?: string): string {
  if (override) return override;
  const host = doc?.querySelector<HTMLElement>("[data-copy-connect]");
  return host?.dataset.copyConnect ?? "";
}
