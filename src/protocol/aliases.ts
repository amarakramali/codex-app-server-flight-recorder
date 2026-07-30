type AliasKind = "item" | "method" | "request" | "thread" | "turn";

const MAX_ALIASES_PER_KIND = 10_000;
const ALIAS_PREFIX: Readonly<Record<AliasKind, string>> = {
  item: "item",
  method: "unknown-method",
  request: "request",
  thread: "thread",
  turn: "turn",
};

function valueKey(value: unknown): string | undefined {
  if (typeof value === "string") {
    return `s:${value}`;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return `n:${value}`;
  }

  return undefined;
}

export class AliasRegistry {
  readonly #aliases = new Map<AliasKind, Map<string, string>>();
  readonly #counters = new Map<AliasKind, number>();

  alias(kind: AliasKind, value: unknown): string | undefined {
    const key = valueKey(value);
    if (key === undefined) {
      return undefined;
    }

    let aliasesForKind = this.#aliases.get(kind);
    if (aliasesForKind === undefined) {
      aliasesForKind = new Map();
      this.#aliases.set(kind, aliasesForKind);
    }

    const existing = aliasesForKind.get(key);
    if (existing !== undefined) {
      return existing;
    }

    const next = (this.#counters.get(kind) ?? 0) + 1;
    const prefix = ALIAS_PREFIX[kind];
    if (next > MAX_ALIASES_PER_KIND) {
      return `${prefix}-overflow`;
    }
    this.#counters.set(kind, next);
    const alias = `${prefix}-${next}`;
    aliasesForKind.set(key, alias);
    return alias;
  }
}
