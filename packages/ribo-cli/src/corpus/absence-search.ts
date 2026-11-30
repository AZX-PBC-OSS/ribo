/**
 * @file The fixed, mechanical search that stands in for the evidence a
 * proposed absence cannot show (ADR 0056).
 *
 * A claim of silence has no quote to re-verify, so `--confirm`'s whole-case
 * pass needs another check before it may agree with the model: does the
 * case's own text mention the leaf at all? The search is a fixed rule, never
 * a model call — the leaf's path segments plus the distinctive words of its
 * schema description, matched whole-word and case-insensitive against each
 * line of the case's inputs. The rule errs toward suspicion: any matching
 * line keeps the absence pending, because the one false absence the trial
 * caught (`ahri_number`, present in the text) is exactly what a no-match
 * rule confirms and a mention rule does not.
 *
 * What it cannot catch is written in the ADR: a synonym, a misspelling, or a
 * value written without its field's name finds no line, and a wrong "absent"
 * sails through. The reviewer's listed lines are the correction, not the
 * rule.
 */
import type { CaseInputText } from "../eval/case-text.js";

/** How many best-matching lines a left-pending entry's evidence carries. */
export const MAX_EVIDENCE_LINES = 3;

/** Words too common to be distinctive in a schema description. */
const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "this",
  "that",
  "its",
  "was",
  "were",
  "are",
  "whether",
  "not",
  "any",
  "all",
  "about",
  "how",
  "what",
  "when",
  "which",
]);

/** One matching line, as the reviewer reads it: the text, its capture, its page. */
export interface LeafEvidenceLine {
  /** The input file the line came from — the capture the marker names. */
  readonly input: string;
  /** The 1-based page, when the input is a transcribed document with page markers. */
  readonly page?: number;
  /** The line itself, verbatim. */
  readonly text: string;
  /** The leaf's search terms the line matched. */
  readonly matchedTerms: readonly string[];
}

/** Lowercase alphanumeric words of a text. */
const words = (text: string): readonly string[] =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((word) => word.length > 0);

/**
 * The leaf's search terms: its path segments plus the distinctive words of
 * its schema description — lowercase, case folded for the match.
 * @param leafPath - The leaf's dotted path.
 * @param description - The leaf's schema description, when it declares one.
 * @returns The terms, first occurrence order.
 */
export function leafSearchTerms(leafPath: string, description?: string): readonly string[] {
  const terms = new Set(words(leafPath));
  for (const word of words(description ?? "")) {
    if (word.length >= 3 && !STOPWORDS.has(word)) terms.add(word);
  }
  return [...terms];
}

/** A whole-word matcher for one term: bounded by non-alphanumerics or string edges. */
const termMatcher = (term: string): RegExp => new RegExp(`(?<![a-z0-9])${term}(?![a-z0-9])`, "iu");

/** The page-marker line a transcribed document carries: `===== PAGE n =====`. */
const pageMarker = /^(?:===== PAGE (\d+) =====)$/u;

/**
 * Search the case's inputs for lines mentioning the leaf — the fixed rule an
 * absence confirmation and a left-pending entry's evidence both read.
 * @param leafPath - The leaf's dotted path.
 * @param description - The leaf's schema description, when it declares one.
 * @param inputs - The case's per-input texts, documents transcribed.
 * @returns The best-matching lines first — more distinct terms before
 *   fewer, ties in text order — at most {@link MAX_EVIDENCE_LINES} of them.
 */
export function searchLeafInInputs(
  leafPath: string,
  description: string | undefined,
  inputs: readonly CaseInputText[],
): readonly LeafEvidenceLine[] {
  const terms = leafSearchTerms(leafPath, description);
  if (terms.length === 0) return [];
  const matchers = terms.map((term) => ({ term, re: termMatcher(term) }));
  const matches: (LeafEvidenceLine & { readonly score: number })[] = [];
  for (const input of inputs) {
    let page: number | undefined;
    for (const raw of input.text.split(/\r?\n/u)) {
      const marker = pageMarker.exec(raw.trim());
      if (marker !== null) {
        page = Number(marker[1]);
        continue;
      }
      const matched = matchers.filter((matcher) => matcher.re.test(raw));
      if (matched.length === 0) continue;
      matches.push({
        input: input.file,
        ...(page === undefined ? {} : { page }),
        text: raw,
        matchedTerms: matched.map((matcher) => matcher.term),
        score: matched.length,
      });
    }
  }
  return matches
    .sort((left, right) => right.score - left.score)
    .slice(0, MAX_EVIDENCE_LINES)
    .map(({ score: _score, ...line }) => line);
}
