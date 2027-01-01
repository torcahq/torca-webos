/** The `?open=` value: `<kind>-<key>`. One parser for the panel and the tests. */
export type PeekKind = "ticket" | "run" | "host" | "bridge" | "group" | "release" | "queue" | "project";
export const peekValue = (kind: PeekKind, id: string | number) => `${kind}-${id}`;
export const parseOpen = (v: string | null): { kind: PeekKind; id: string } | null => {
  const m = /^(ticket|run|host|bridge|group|release|queue|project)-(.+)$/.exec(v ?? "");
  return m ? { kind: m[1] as PeekKind, id: m[2] } : null;
};
