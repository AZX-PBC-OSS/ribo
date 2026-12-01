/**
 * @file Test-only: flatten a nested declaration fixture into the flat wire
 * format, so older fixtures stay readable while the wire format stays flat
 * (ADR 0060). The conversion follows the documented rules: groups in preorder,
 * fields in declaration order, a collection group's description is the row
 * rule — its items description. The new flat-format tests write their replies
 * by hand; this helper is for the older suites whose subject is validation,
 * rendering and scaffolding, not the wire format.
 */

/** The declaration-tree fixtures are written against, deliberately loose about member kinds. */
interface FixtureNode {
  readonly kind: string;
  readonly description?: unknown;
  /** Loosely typed: the fixtures build these with helpers, not the declaration types. */
  readonly properties?: unknown;
  readonly items?: FixtureNode;
  readonly [member: string]: unknown;
}

const join = (parent: string, name: string, collection: boolean): string => {
  const segment = collection ? `${name}[]` : name;
  return parent === "" ? segment : `${parent}.${segment}`;
};

/** The flat wire object for a nested fixture's proposal. */
export function toSchemaInitFlatObject(root: { readonly root: FixtureNode }): {
  readonly groups: readonly { readonly path: string; readonly description: string }[];
  readonly fields: readonly Record<string, unknown>[];
} {
  const groups: { path: string; description: string }[] = [];
  const fields: Record<string, unknown>[] = [];
  const propertiesOf = (node: FixtureNode): readonly { name: string; node: FixtureNode }[] =>
    (node.properties as { name: string; node: FixtureNode }[] | undefined) ?? [];
  const walk = (node: FixtureNode, parent: string, name: string): void => {
    const path = name === "" ? "" : join(parent, name, node.kind === "collection");
    if (node.kind === "object") {
      groups.push({ path, description: node.description as string });
      for (const property of propertiesOf(node)) walk(property.node, path, property.name);
      return;
    }
    if (node.kind === "collection") {
      groups.push({ path, description: node.items!.description as string });
      for (const property of propertiesOf(node.items!)) walk(property.node, path, property.name);
      return;
    }
    const { kind: _kind, description, ...members } = node;
    fields.push({ path, kind: _kind, description, ...members });
  };
  walk(root.root, "", "");
  return { groups, fields };
}

/** The flat wire reply text for a nested fixture's proposal. */
export function toSchemaInitFlatReply(root: { readonly root: FixtureNode }): string {
  return JSON.stringify(toSchemaInitFlatObject(root));
}
