import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

/**
 * @file The first-run questions the CLI docs must answer at the source: what
 * a subscription backend's spend estimate actually is, and what makes one
 * case. Pinned against `docs/cli/` — the shipped copies' byte-identity is
 * `shipped-docs.test.ts`'s subject, not repeated here.
 */

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const page = (name: string): string => readFileSync(`${REPO_ROOT}/docs/cli/${name}`, "utf8");

test("the spend docs explain that subscription backends report only list-rate upper bounds with no actual spend, and what --max-spend guards", () => {
  const spend = page("spend.md");
  // Subscription use is not metered: the estimate is a list-rate upper bound
  // and no actual-spend figure follows the run.
  expect(spend).toMatch(/subscriptions?[^\n]*not metered/iu);
  expect(spend).toMatch(/upper bound[^.\n]*list rate|list rate[^.\n]*upper bound/iu);
  expect(spend).toMatch(/no actual[ -]spend/iu);
  // The ceiling guards the estimate, not a metered bill.
  expect(spend).toMatch(/--max-spend[^\n.]*guard/iu);
});

test("the corpus docs explain that one case is one job's folder of documents, with corpus text to inspect the combined text", () => {
  const corpus = page("corpus.md");
  // One job, several documents, one case folder — with a concrete example.
  expect(corpus).toMatch(/one case is one job/iu);
  expect(corpus).toContain("floor plan");
  // `ribo corpus text` is how the combined text is inspected.
  expect(corpus).toMatch(/ribo corpus text[^\n.]*combined\s+text/iu);
});
