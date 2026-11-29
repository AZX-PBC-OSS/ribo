/**
 * @file The inventory phase of the scoped-instance port — one house-wide roster
 * pass over the whole document, as a `Phase` the phased engine runs first.
 *
 * This is the first half of the `scopedInstanceExtractor` port (design
 * `phased-extraction-design.md` §4.7): the caller-supplied `inventory` function
 * runs once in `run`, and — because `plan` must stay pure — **every** piece of
 * roster interpretation happens in `merge`. That is not a style choice:
 * today's job-derivation loop wrote `statedEmptyGroups`, seeded empty collection
 * groups and enforced the instance cap while it built jobs, and all of that is
 * roster interpretation, so it moves here, to the only place that owns writes.
 *
 * - **`plan` returns exactly one item, whatever the draft holds.** The pass is
 *   house-wide; there is nothing to narrow.
 * - **`run` does not wrap the roster function or change its contract.** Whatever
 *   the caller's `inventory` costs internally reaches this extractor only
 *   through what the callback reports: a bare {@link Roster} reports
 *   `{ calls: 1 }` with no token totals — the same gap as before, since a
 *   caller-supplied function returning a Roster is not a completion — while a
 *   callback that returns an {@link InventoryCall} (as core's own
 *   `extractInventoryCall` and the schema-driven `schemaInventory` do) has its
 *   real token usage spread into the totals.
 * - **The phase is one-shot by default.** Today's inventory is called once, no retry, and
 *   its failure fails the run; `maxRetries: 0` pins that against the engine's
 *   default of 2. The option raises it for a caller whose roster pass is worth
 *   retrying (the per-group anchor sub-run, ADR 0052).
 * - **Only collection groups interpret the roster.** The singleton branch runs
 *   before any roster interpretation today, so a singleton's roster entry is
 *   ignored entirely. A merge that iterated roster keys without the
 *   `isCollection` guard would leak a singleton's stated-none into
 *   `statedEmptyGroups` — and pass every existing test.
 * - **The cap check lives here, not in the fill phase's `plan`** (deviating from
 *   design §4.7, which puts it there). Deliberate and behaviourally equivalent —
 *   both are pre-fill, both produce the same two events, and a throw discards
 *   partial state either way — but it belongs where the roster is interpreted,
 *   and a pure `plan` should not throw on a roster property.
 *
 * The roster crosses the phase boundary in `notes` under {@link rosterNoteKey},
 * which the fill phase's plan reads — and demands: its plan throws when no
 * earlier phase wrote the key (ADR 0008).
 *
 * `[inventory, gapfill]` is a legal list. The gap-fill pass plans from
 * `draft.fields`, and the `[]` entries this merge writes for stated-none and
 * zero-current collection groups are scaffolding rather than extracted data, so
 * the walk finds nothing to re-ask about and the phase no-ops. Ordering a
 * gap-fill after an inventory alone is a caller decision, not a wiring error.
 */

import { phaseBuilder } from "./phase.js";
import { noteKey } from "./phase-notes.js";
import type { DeepPartial } from "./phase-draft.js";
import type { Enveloped, NoProvenance } from "../provenance/enveloped.js";
import type { NoteKey } from "./phase-notes.js";
import type { Phase, PhaseDef } from "./phase.js";
import type { InventoryCall, Roster, RosterCandidate } from "../extraction/inventory-types.js";
import { isInventoryCall } from "../extraction/inventory-types.js";

import type { PreparedGroup } from "../extraction/scoped-instance/instance-fill.js";

/**
 * The note key the inventory phase stores its {@link Roster} under and the fill
 * phase requires — the roster crosses the phase boundary through the draft's
 * typed notes bag, not through any strategy-private state.
 * @category Extraction
 */
export const rosterNoteKey: NoteKey<Roster> = noteKey("scoped-instance-roster");

/**
 * Options for {@link inventoryPhase} — the scoped-instance port's first half.
 *
 * Deliberately NO `onItemFailure` option, unlike `fillPhase` and
 * `gapFillPhase`: on an error this merge returns the draft unchanged — there is
 * no roster to interpret and no abstained value to invent, since the roster is
 * control knowledge, not extracted fields. A skip here would not absorb the
 * failure, only defer it one phase: the fill phase's `plan` would throw
 * `demandNote`'s error about the missing roster note — naming the mis-wiring
 * instead of quietly extracting nothing. Refusing the option at the type level
 * keeps that consequence at the wiring, where it is diagnosable.
 * @category Extraction
 */
export interface InventoryPhaseOptions {
  /**
   * The house-wide inventory pass, called once with the transcript text. Must
   * return a {@link Roster} — optionally wrapped in an {@link InventoryCall}
   * that reports the call's real token usage; a bare Roster reports one call
   * and no tokens. Not wrapped — its failure fails the run unless retried
   * (see {@link maxRetries}).
   */
  readonly inventory: (transcript: string) => Promise<Roster | InventoryCall>;
  /** The prepared groups (from `splitExtractionSchema`), read for key and `isCollection`. */
  readonly prepared: readonly PreparedGroup[];
  /** Hard ceiling on `current` instances per group. Exceeding it throws. */
  readonly instanceCap: number;
  /**
   * Overrides the phase's id — `"inventory"` by default. See `PhaseMeta.id` in
   * `@azx/ribo-core` for what an id reaches and why a caller-chosen one is safe.
   */
  readonly id?: string;
  /**
   * Ids of the phases this phase must follow. The phase declares none of its
   * own — it runs first — so the list is exactly what you pass (ADR 0008).
   */
  readonly requires?: readonly string[];
  /**
   * Retries per inventory attempt when the reply is malformed or the call
   * fails transiently; the total attempts is this plus one. Defaults to 0 —
   * the one-shot behaviour {@link scopedInstanceExtractor}'s callers have
   * always had. The per-group anchor sub-run raises it so one malformed
   * roster reply does not fail the whole case (ADR 0052); the engine still
   * derives the per-phase budget as the ceiling.
   */
  readonly maxRetries?: number;
}

/**
 * The one work item the inventory pass runs. It carries the transcript text its
 * `run` hands the caller's inventory function — sourced from the phase context,
 * which owns the one canonical text.
 */
interface InventoryItem {
  readonly transcript: string;
}

/**
 * The inventory phase: run the caller-supplied roster pass once, then interpret
 * the whole roster in `merge` — record stated-empty spans, seed empty collection
 * groups, and enforce the instance cap. See the file header for why `merge`
 * owns all of it.
 *
 * Nothing here reads the target, so `V` and `P` appear only on the returned
 * phase — a host composing a phase list by hand passes them explicitly.
 * @category Extraction
 */
export function inventoryPhase<V extends Record<string, unknown>, P = NoProvenance>(
  options: InventoryPhaseOptions,
): Phase<V, P> {
  const def: PhaseDef<V, P, InventoryItem, Roster> = {
    id: options.id ?? "inventory",
    // The inventory is one-shot by default: called once, no retry, its failure
    // fails the run — the engine's default of 2 would re-issue whatever calls
    // the caller's inventory function makes. A caller that opts into retries
    // (the per-group anchor sub-run) raises it via the option.
    maxRetries: options.maxRetries ?? 0,
    // The caller's ids are the whole `requires` — the phase declares none of
    // its own (see the option); an absent option leaves the def's `requires`
    // unset.
    ...(options.requires === undefined ? {} : { requires: options.requires }),
    describeItem: () => ({ key: "" }),
    plan: (_draft, ctx) => [{ transcript: ctx.transcript.text }],
    run: async (item) => {
      const output = await options.inventory(item.transcript);
      // A bare Roster reports one call and no tokens, as always; a reported
      // usage wins member by member, so internally-retried calls count what
      // they actually spent.
      const call: InventoryCall = isInventoryCall(output)
        ? output
        : { roster: output, usage: { calls: 1 } };
      return { value: call.roster, usage: call.usage };
    },
    merge: (draft, outcomes) => {
      // The phase plans exactly one item and runs under the default abort
      // policy, so under the engine a failure rejects before merge and this is
      // always a single result outcome. An error outcome driven directly has no
      // roster to interpret; returning the draft unchanged lets the fill
      // phase's read of the missing roster note throw and name it, rather than
      // inventing a roster.
      const settled = outcomes.find((o) => o.outcome === "result");
      if (settled === undefined) return draft;
      const roster = settled.output.value;

      const statedEmptyGroups: Record<string, string> = { ...draft.statedEmptyGroups };
      // THE CAST, and why it is sound: the merge writes whole group entries by
      // dynamic key — `[]` seeds and filled arrays — which the deep partial's
      // mapped type cannot index by a runtime string. Every write is a value
      // the closing parse validates against the full extraction schema, so a
      // wrong shape cannot survive the run.
      const fields = { ...(draft.fields as Record<string, unknown>) };

      for (const group of options.prepared) {
        // Only collection groups interpret the roster — the singleton branch
        // runs before any roster interpretation today, so a singleton's roster
        // entry is ignored entirely.
        if (!group.isCollection || group.key === "") continue;

        // Today's `?? []`: a group missing from the roster entirely is an empty
        // candidate list, not an error and not a stated-none.
        const rosterGroup = roster[group.key] ?? [];

        if (!Array.isArray(rosterGroup)) {
          // A `stated: "none"` entry: record the span and seed the group empty.
          // The cast is today's — `Array.isArray` cannot narrow a `readonly T[]`
          // member out of the union, so the stated-none shape is claimed here.
          const statedNone = rosterGroup as { stated: "none"; span: string };
          statedEmptyGroups[group.key] = statedNone.span;
          fields[group.key] = [];
          continue;
        }

        // The cast is today's — `Array.isArray` cannot narrow a `readonly T[]`
        // member out of the union, so the array side is claimed here.
        const candidates = rosterGroup as readonly RosterCandidate[];
        const current = candidates.filter((c) => c.eligibility === "current");
        if (current.length === 0) {
          fields[group.key] = [];
          continue;
        }

        if (current.length > options.instanceCap) {
          throw new Error(
            `scopedInstanceExtractor: group "${group.key}" has ${current.length} current instances, exceeding the cap of ${options.instanceCap}`,
          );
        }
      }

      // The roster note is written unconditionally on this path: the fill
      // phase's plan reads it and demands it.
      return {
        ...draft,
        fields: fields as DeepPartial<Enveloped<V, P>>,
        statedEmptyGroups,
        notes: draft.notes.set(rosterNoteKey, roster),
      };
    },
  };
  return phaseBuilder<V, P>()(def);
}
