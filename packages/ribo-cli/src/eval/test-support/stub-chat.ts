/**
 * @file The test support the eval suite drives: a stub chat that answers
 * every request with a value conforming to the request's own schema.
 *
 * The stub is written over core's public seam (`scriptedChat`), so it records
 * every request it receives — including the failed ones — and no test needs a
 * model, a network or a credential. The reply is generated from the request's
 * JSON Schema, which is what makes one stub serve all three strategies: the
 * presence phase's boolean map, a group-shaped extraction and a whole-schema
 * extraction are all "a value conforming to this schema".
 */
import { scriptedChat } from "@azx/ribo-core";
import type { ChatRequest, ScriptedChatClient } from "@azx/ribo-core";

/**
 * How the stub answers.
 */
export interface StubChatOptions {
  /**
   * The leaf keys the presence phase reports as ABSENT. Every other leaf is
   * reported present — the all-present fixture the presence bound is measured
   * against.
   */
  readonly absentLeaves?: readonly string[];
  /**
   * A leaf's value, by dotted path (`"frame.material"`). A path the stub does
   * not know keeps its default value. An explicit `null` is an answer — the
   * leaf was answered with nothing — so the override is read by its own
   * property, never by its truthiness.
   */
  readonly values?: Readonly<Record<string, unknown>>;
  /** The source span every envelope carries. Defaults to `"sample"`. */
  readonly sourceSpan?: string;
}

/** A JSON Schema node, as the request carries it. */
type SchemaNode = Record<string, unknown>;

/** Is this a JSON object node? */
const isNode = (value: unknown): value is SchemaNode =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The properties of a node, when it has any. */
const propertiesOf = (node: SchemaNode): Record<string, SchemaNode> => {
  const properties = node["properties"];
  if (!isNode(properties)) return {};
  const out: Record<string, SchemaNode> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (isNode(value)) out[key] = value;
  }
  return out;
};

/** Is this node a leaf envelope — the wire schema's `{ value, confidence, sourceSpan }`? */
const isEnvelope = (node: SchemaNode): boolean => {
  const properties = propertiesOf(node);
  return "value" in properties && "confidence" in properties && "sourceSpan" in properties;
};

/**
 * A sample value for a leaf's schema: the first non-null branch of a union or
 * `type` list, or the schema's own type.
 */
const sampleValue = (node: SchemaNode): unknown => {
  const branches = node["anyOf"] ?? node["oneOf"];
  if (Array.isArray(branches)) {
    for (const branch of branches) {
      if (!isNode(branch)) continue;
      if (branch["type"] === "null") continue;
      return sampleValue(branch);
    }
    return null;
  }
  const type: unknown = Array.isArray(node["type"])
    ? node["type"].find((name) => name !== "null")
    : node["type"];
  switch (type) {
    case "string":
      return "sample";
    case "number":
      return 1;
    case "boolean":
      return true;
    case "null":
      return null;
    default:
      return null;
  }
};

/**
 * Does the stub hold an override for this path?
 *
 * The check is by own property, not by truthiness: an override of `null` is
 * an answer with no value in it — the leaf was answered with nothing — and
 * `??` would fall through to the sample value instead.
 * @param options - How the stub answers.
 * @param path - The dotted path to look up.
 * @returns Whether the stub holds an override for that path.
 */
const hasOverride = (options: StubChatOptions, path: string): boolean =>
  options.values !== undefined && Object.prototype.hasOwnProperty.call(options.values, path);

/**
 * Build a value conforming to a node, at a dotted path.
 *
 * The path is the one the overrides are keyed by: the request's own root, so
 * `"frame.material"` names the leaf under the `frame` group whichever group
 * the request asked about.
 */
const conform = (node: SchemaNode, path: string, options: StubChatOptions): unknown => {
  if (isEnvelope(node)) {
    const value = hasOverride(options, path)
      ? options.values?.[path]
      : sampleValue(propertiesOf(node)["value"] ?? {});
    return { value, confidence: 0.9, sourceSpan: options.sourceSpan ?? "sample" };
  }
  const properties = propertiesOf(node);
  if (Object.keys(properties).length > 0) {
    const out: Record<string, unknown> = {};
    for (const [key, property] of Object.entries(properties)) {
      out[key] = conform(property, path === "" ? key : `${path}.${key}`, options);
    }
    return out;
  }
  if (node["type"] === "array") {
    const items = node["items"];
    return isNode(items) ? [conform(items, path, options)] : [];
  }
  return sampleValue(node);
};

/**
 * The presence phase's reply: a boolean per leaf of the group it asked about.
 */
const presenceReply = (schema: SchemaNode, options: StubChatOptions): unknown => {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(propertiesOf(schema))) {
    out[key] = !(options.absentLeaves ?? []).includes(key);
  }
  return out;
};

/**
 * The inventory (roster) pass's reply: one current candidate per collection
 * group the roster schema names. The roster is keyed by exactly the
 * schema's collection groups, each a union of the candidate form and the
 * stated-empty form — the candidate branch is what a run can act on.
 */
const inventoryReply = (schema: SchemaNode): unknown => {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(propertiesOf(schema))) {
    out[key] = [
      {
        mentionSpan: `the ${key} row`,
        discriminator: `${key} row 1`,
        distinguishedBy: "",
        eligibility: "current",
        eligibilitySpan: null,
      },
    ];
  }
  return out;
};

/**
 * A batched fill's reply: one element per id the `instanceId` enum lists,
 * each carrying its id — the exactly-once set the batched fill's merge
 * checks after the parse.
 */
const batchedReply = (schema: SchemaNode): unknown => {
  const out: Record<string, unknown> = {};
  for (const [key, property] of Object.entries(propertiesOf(schema))) {
    if (!isNode(property) || property["type"] !== "array") continue;
    const items = property["items"];
    const itemNode = isNode(items) ? items : undefined;
    const ids = itemNode
      ? ((propertiesOf(itemNode)["instanceId"] as { enum?: string[] } | undefined)?.enum ?? [])
      : [];
    out[key] = ids.map((id) => {
      const element: Record<string, unknown> = {};
      for (const [name, leaf] of Object.entries(
        itemNode === undefined ? {} : propertiesOf(itemNode),
      )) {
        element[name] = name === "instanceId" ? id : conform(leaf, name, {});
      }
      return element;
    });
  }
  return out;
};

/**
 * Build the stub chat: every request answered with a value conforming to the
 * request's own schema.
 * @param options - How the stub answers.
 * @returns The stub client, recording every request it received.
 * @category Eval
 */
export function stubChat(options: StubChatOptions = {}): ScriptedChatClient {
  return scriptedChat((request: ChatRequest) => ({ content: replyFor(request, options) }));
}

/**
 * The answer to one request, as the JSON text a chat completion carries.
 *
 * Exported so a test that drives the real transport — the openai-compatible
 * backend, over a stubbed `fetch` — can answer the same way the stub chat
 * does: the wire body carries the schema and the name, and nothing else.
 * @param request - The request the model was asked.
 * @param options - How the answer is built.
 * @returns The answer, as JSON text.
 * @category Eval
 */
export function replyFor(request: ChatRequest, options: StubChatOptions = {}): string {
  return replyForSchema(
    request.responseFormat.json_schema.schema,
    request.responseFormat.json_schema.name,
    options,
  );
}

/**
 * The answer to one request, read off the request's own JSON Schema and wire
 * name.
 * @param schema - The request's JSON Schema.
 * @param name - The request's wire name.
 * @param options - How the answer is built.
 * @returns The answer, as JSON text.
 * @category Eval
 */
export function replyForSchema(
  schema: Record<string, unknown>,
  name: string,
  options: StubChatOptions = {},
): string {
  if (name.endsWith("-presence")) {
    return JSON.stringify(presenceReply(schema, options));
  }
  if (name.endsWith("-inventory")) return JSON.stringify(inventoryReply(schema));
  if (name.endsWith("-batched")) return JSON.stringify(batchedReply(schema));
  return JSON.stringify(conform(schema, "", options));
}
