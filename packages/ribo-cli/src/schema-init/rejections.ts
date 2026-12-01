/**
 * @file Verbatim rejection diagnostics for one schema-init run. Replies are
 * held in memory while the run proceeds and written only when the run fails —
 * a successful draft writes nothing. The location is beside the schema
 * destination when there is one, so the operator finds the diagnostics where
 * they were looking for the schema; a fresh temp directory otherwise, since
 * stdout leaves nothing to sit beside.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

export class RejectedReplyLog {
  private readonly replies: string[] = [];

  /** Keep one rejected reply, byte for byte. */
  record(reply: string): void {
    this.replies.push(reply);
  }

  /** How many replies are held. */
  get count(): number {
    return this.replies.length;
  }

  /**
   * Write one file per recorded reply and return the directory the failure
   * message names — empty when nothing was recorded, so a failure with no
   * reply at all (a transport that never answered) names no location.
   */
  flush(outPath: string | undefined): string {
    if (this.replies.length === 0) return "";
    const directory =
      outPath === undefined
        ? mkdtempSync(join(tmpdir(), "ribo-schema-init-rejected-"))
        : mkdtempSync(join(dirname(outPath), `${basename(outPath)}.rejected-`));
    for (const [index, reply] of this.replies.entries()) {
      // "wx" so a diagnostic can never overwrite anything that was already there.
      writeFileSync(join(directory, `rejected-${index + 1}.txt`), reply, { flag: "wx" });
    }
    return directory;
  }
}
