import { describe, it, expect } from "vitest";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { TransactionLimits } from "../src/limits.js";
import {
  JournalLockedError,
  JournalPermissionError,
  JournalUnreadableError,
  JournalWriteError,
  SettlementJournal,
} from "../src/journal.js";
import { CreateNoteSchema, fingerprintTerms, termsFrom } from "../src/settlement.js";
import { ACCOUNT, openBoundJournal, tempJournalPath, settlementParams } from "./settlement-fixtures.js";

const terms = termsFrom(CreateNoteSchema.parse(settlementParams()));
const fingerprint = fingerprintTerms(terms);
const randomness = (n: number) => "0x" + (n + 0xabc).toString(16).padStart(64, "0");
const tx = (n: number) => ({
  txHash: "0x" + n.toString(16).padStart(64, "0"),
  txBytes: Buffer.from(`tx-${n}`),
  expirationTimestamp: 1_900_000_000n,
  partialNoteRandomness: randomness(n),
});

/** Claims, prepares and marks one operation. */
function marked(journal: SettlementJournal, operationId = "op-1"): void {
  journal.claim(operationId, fingerprint, terms);
  const attempt = journal.recordPrepared(operationId, tx(1));
  journal.markMayBroadcast(operationId, attempt, terms.amount);
}

describe("SettlementJournal", () => {
  it("keeps every write across a close and reopen", () => {
    const path = tempJournalPath();
    const journal = openBoundJournal(path);
    marked(journal);
    journal.close();

    const reopened = SettlementJournal.open(path);
    reopened.bindAccount(ACCOUNT, true);
    expect(reopened.health()).toEqual({ writable: true });
    expect(reopened.get("op-1")).toMatchObject({ state: "may_broadcast", fingerprint, terms });
    expect(reopened.attemptBytes("op-1", 1)).toEqual(Buffer.from("tx-1"));
    expect(reopened.unresolved()).toEqual(["op-1"]);
  });

  it("refuses a second writer while the first holds the lock", () => {
    const path = tempJournalPath();
    const first = SettlementJournal.open(path);
    expect(() => SettlementJournal.open(path)).toThrow(JournalLockedError);
    first.close();
    expect(() => SettlementJournal.open(path).close()).not.toThrow();
  });

  it("reports a conflict for the same id with different terms and writes nothing", () => {
    const journal = openBoundJournal();
    journal.claim("op-1", fingerprint, terms);
    const before = journal.meta().generation;
    const res = journal.claim("op-1", "0x" + "f".repeat(64), terms);
    expect(res.kind).toBe("conflict");
    expect(journal.meta().generation).toBe(before);
  });

  it("never marks twice and never re-prepares a marked operation", () => {
    const journal = openBoundJournal();
    marked(journal);
    expect(() => journal.markMayBroadcast("op-1", 1, terms.amount)).toThrow(JournalWriteError);
    expect(() => journal.recordPrepared("op-1", tx(2))).toThrow(JournalWriteError);
    expect(() => journal.recordNotSubmitted("op-1", "x", true)).toThrow(JournalWriteError);
    // A precondition failure is a caller bug, not a durability fault.
    expect(journal.health()).toEqual({ writable: true });
  });

  it("records the spend in the same transaction as the mark, apart from tombstones", () => {
    const journal = openBoundJournal();
    marked(journal);
    expect(journal.spendsSince(0)).toEqual([{ amount: 1000n, timestamp: expect.any(Number) }]);
    expect(journal.spendsSince(Date.now() + 1)).toEqual([]);
    // Outside the spend window the operation and its bytes are still there.
    expect(journal.get("op-1")?.state).toBe("may_broadcast");
  });

  it("disables writes but keeps reads after a rollback to an older copy", () => {
    const path = tempJournalPath();
    const journal = openBoundJournal(path);
    journal.claim("op-1", fingerprint, terms);
    journal.close();
    copyFileSync(path, `${path}.backup`);

    const again = SettlementJournal.open(path);
    again.bindAccount(ACCOUNT, true);
    marked(again, "op-2");
    again.close();
    copyFileSync(`${path}.backup`, path);

    const restored = SettlementJournal.open(path);
    expect(restored.health()).toMatchObject({ writable: false, reason: "rollback_detected" });
    expect(restored.get("op-1")?.state).toBe("claimed");
    expect(() => restored.claim("op-3", fingerprint, terms)).toThrow(JournalWriteError);
  });

  it("treats a missing high-water mark beside a used journal as a rollback", () => {
    const path = tempJournalPath();
    const journal = openBoundJournal(path);
    marked(journal);
    journal.close();
    rmSync(`${path}.hwm`);
    const reopened = SettlementJournal.open(path);
    expect(reopened.health()).toMatchObject({ writable: false, reason: "rollback_detected" });
    expect(reopened.get("op-1")?.state).toBe("may_broadcast");
  });

  it.each([
    ["null", (_journalId: string, _generation: number) => null],
    ["an array", (journalId: string, generation: number) => [journalId, generation]],
    ["a missing journal id", (_journalId: string, generation: number) => ({ generation })],
    ["a missing generation", (journalId: string, _generation: number) => ({ journalId })],
    ["an extra property", (journalId: string, generation: number) => ({ journalId, generation, extra: true })],
    ["a non-string journal id", (_journalId: string, generation: number) => ({ journalId: 7, generation })],
    ["a non-number generation", (journalId: string, _generation: number) => ({ journalId, generation: "1" })],
    ["a fractional generation", (journalId: string, generation: number) => ({ journalId, generation: generation + 0.5 })],
    ["a negative generation", (journalId: string, _generation: number) => ({ journalId, generation: -1 })],
    ["an unsafe generation", (journalId: string, _generation: number) => ({
      journalId,
      generation: Number.MAX_SAFE_INTEGER + 1,
    })],
  ] satisfies ReadonlyArray<readonly [string, (journalId: string, generation: number) => unknown]>)(
    "halts writes but keeps reads when the high-water mark is %s",
    (_name, malformed) => {
      const path = tempJournalPath();
      const journal = openBoundJournal(path);
      journal.claim("op-1", fingerprint, terms);
      const { journalId, generation } = journal.meta();
      journal.close();
      writeFileSync(`${path}.hwm`, JSON.stringify(malformed(journalId, generation)));

      const reopened = SettlementJournal.open(path);
      expect(reopened.health()).toMatchObject({ writable: false, reason: "rollback_detected" });
      expect(reopened.get("op-1")).toMatchObject({ fingerprint, terms, state: "claimed" });
      expect(() => reopened.claim("op-2", fingerprint, terms)).toThrow(JournalWriteError);
    },
  );

  it("preserves journal-id mismatch rollback detection for a valid high-water shape", () => {
    const path = tempJournalPath();
    const journal = openBoundJournal(path);
    const generation = journal.meta().generation;
    journal.close();
    writeFileSync(`${path}.hwm`, JSON.stringify({ journalId: "another-journal", generation }));

    expect(SettlementJournal.open(path).health()).toMatchObject({
      writable: false,
      reason: "rollback_detected",
      detail: expect.stringContaining("is not the high-water mark's another-journal"),
    });
  });

  it("halts writes visibly on a corrupt file, and says it cannot read", () => {
    const path = tempJournalPath();
    writeFileSync(path, Buffer.alloc(4096, 0x5a));
    const journal = SettlementJournal.open(path);
    expect(journal.health()).toMatchObject({ writable: false, reason: "corrupt" });
    expect(() => journal.get("op-1")).toThrow(JournalUnreadableError);
    expect(() => journal.claim("op-1", fingerprint, terms)).toThrow(JournalWriteError);
  });

  it("refuses to adopt an account that existed before the journal", () => {
    const journal = SettlementJournal.open(tempJournalPath());
    journal.bindAccount(ACCOUNT, true);
    expect(journal.health()).toMatchObject({
      writable: false,
      reason: "empty_journal_for_existing_account",
    });
  });

  it("adopts an existing account only with an acknowledgement naming THIS journal", () => {
    const journal = SettlementJournal.open(tempJournalPath());
    const ack = `${ACCOUNT.toUpperCase().replace("0X", "0x")}@${journal.meta().journalId}`;
    journal.bindAccount(ACCOUNT, true, { acknowledgement: ack });
    expect(journal.health()).toEqual({ writable: true });
  });

  it("refuses the pre-D-B bare-address acknowledgement", () => {
    const journal = SettlementJournal.open(tempJournalPath());
    journal.bindAccount(ACCOUNT, true, { acknowledgement: ACCOUNT });
    expect(journal.health()).toMatchObject({
      writable: false,
      reason: "empty_journal_for_existing_account",
      detail: expect.stringContaining(`PXE_BRIDGE_JOURNAL_ADOPT_ACCOUNT=${ACCOUNT}@${journal.meta().journalId}`),
    });
  });

  it("spends the acknowledgement once: it cannot authorise a later journal loss", () => {
    const first = SettlementJournal.open(tempJournalPath());
    const ack = `${ACCOUNT}@${first.meta().journalId}`;
    first.bindAccount(ACCOUNT, true, { acknowledgement: ack });
    expect(first.health()).toEqual({ writable: true });
    marked(first);
    first.close();

    // The journal is lost and a fresh one appears beside the same account,
    // with the old acknowledgement still in the environment.
    const replacement = SettlementJournal.open(tempJournalPath());
    expect(replacement.meta().journalId).not.toBe(first.meta().journalId);
    replacement.bindAccount(ACCOUNT, true, { acknowledgement: ack });
    expect(replacement.health()).toMatchObject({
      writable: false,
      reason: "empty_journal_for_existing_account",
    });
    expect(() => replacement.claim("op-2", fingerprint, terms)).toThrow(JournalWriteError);
  });

  it("ignores a leftover acknowledgement once the journal is bound", () => {
    const path = tempJournalPath();
    const journal = SettlementJournal.open(path);
    const ack = `${ACCOUNT}@${journal.meta().journalId}`;
    journal.bindAccount(ACCOUNT, true, { acknowledgement: ack });
    journal.close();
    const reopened = SettlementJournal.open(path);
    reopened.bindAccount(ACCOUNT, true, { acknowledgement: "anything@else" });
    expect(reopened.health()).toEqual({ writable: true });
  });

  it("refuses adoption while the legacy audit log says so, and never asks otherwise", () => {
    const journal = SettlementJournal.open(tempJournalPath());
    let asked = 0;
    journal.bindAccount(ACCOUNT, true, {
      acknowledgement: `${ACCOUNT}@${journal.meta().journalId}`,
      legacyAuditRefusal: () => {
        asked += 1;
        return "1 unresolved key(s) (k1)";
      },
    });
    expect(asked).toBe(1);
    expect(journal.health()).toMatchObject({
      writable: false,
      reason: "legacy_audit_unresolved",
      detail: expect.stringContaining("k1"),
    });

    // A fresh account adopts nothing, so the legacy log is not consulted.
    const fresh = SettlementJournal.open(tempJournalPath());
    fresh.bindAccount(ACCOUNT, false, { legacyAuditRefusal: () => "never asked" });
    expect(fresh.health()).toEqual({ writable: true });
  });

  it("refuses adoption when the legacy check itself fails", () => {
    const journal = SettlementJournal.open(tempJournalPath());
    journal.bindAccount(ACCOUNT, true, {
      acknowledgement: `${ACCOUNT}@${journal.meta().journalId}`,
      legacyAuditRefusal: () => {
        throw new Error("EACCES");
      },
    });
    expect(journal.health()).toMatchObject({ writable: false, reason: "legacy_audit_unresolved" });
  });

  it("refuses writes until an account is bound, and refuses another account", () => {
    const path = tempJournalPath();
    const journal = SettlementJournal.open(path);
    expect(journal.health()).toMatchObject({ writable: false, reason: "account_unbound" });
    journal.bindAccount(ACCOUNT, false);
    journal.close();
    const other = SettlementJournal.open(path);
    other.bindAccount("0x" + "9".repeat(64), false);
    expect(other.health()).toMatchObject({ writable: false, reason: "account_mismatch" });
  });

  it("disables writes when a marked operation has no recorded transaction", () => {
    const path = tempJournalPath();
    const journal = openBoundJournal(path);
    marked(journal);
    journal.close();
    const db = new Database(path);
    db.prepare("DELETE FROM attempts").run();
    db.close();
    const reopened = SettlementJournal.open(path);
    expect(reopened.health()).toMatchObject({
      writable: false,
      reason: "missing_transaction_identity",
    });
    expect(reopened.get("op-1")?.state).toBe("may_broadcast");
  });

  it("persists an immutable allowlist snapshot identity across restart", () => {
    const path = tempJournalPath();
    const root = "0x" + "12".repeat(32);
    const recipients = [
      { address: "0x" + "bb".repeat(32), index: 9 },
      { address: "0x" + "aa".repeat(32), index: 2 },
    ];
    const journal = openBoundJournal(path);
    journal.recordAllowlistSnapshot(root, recipients);
    const generation = journal.meta().generation;
    journal.recordAllowlistSnapshot(root.toUpperCase().replace("0X", "0x"), recipients);
    expect(journal.meta().generation).toBe(generation);
    journal.close();

    const reopened = SettlementJournal.open(path);
    reopened.bindAccount(ACCOUNT, true);
    expect(reopened.allowlistSnapshot(root)).toMatchObject({
      root,
      recipients: [
        { address: recipients[1]!.address, index: 2 },
        { address: recipients[0]!.address, index: 9 },
      ],
    });
    let conflict: unknown;
    try {
      reopened.recordAllowlistSnapshot(root, [{ address: recipients[0]!.address, index: 2 }]);
    } catch (cause) {
      conflict = cause;
    }
    expect(conflict).toBeInstanceOf(Error);
    expect((conflict as Error).message).toContain("already bound");
    expect((conflict as Error).message).not.toContain(root);
  });

  it("keeps a RootUpdate outbox entry and retry state across restart", () => {
    const path = tempJournalPath();
    const journal = openBoundJournal(path);
    const entry = {
      id: "run:root:7",
      root: "0x" + "12".repeat(32),
      rootBlock: "7",
      payload: {
        root: "0x" + "12".repeat(32),
        rootBlock: "7",
        attestedAt: 1,
        signature: "0x" + "34".repeat(65),
      },
      idempotencyKey: "0x" + "34".repeat(32),
    };
    journal.enqueueRootUpdate(entry);
    const generation = journal.meta().generation;
    journal.enqueueRootUpdate(entry);
    expect(journal.meta().generation).toBe(generation);
    journal.recordRootUpdateAttempt("run:root:7", {
      delivered: false,
      error: "relay unavailable",
    });
    journal.close();

    const reopened = SettlementJournal.open(path);
    reopened.bindAccount(ACCOUNT, true);
    expect(reopened.pendingRootUpdates()).toMatchObject([
      {
        id: "run:root:7",
        rootBlock: "7",
        attempts: 1,
        lastError: "relay unavailable",
      },
    ]);
    reopened.recordRootUpdateAttempt("run:root:7", { delivered: true });
    expect(reopened.pendingRootUpdates()).toEqual([]);
  });

  it("retires every undelivered RootUpdate but the newest row", () => {
    const journal = openBoundJournal(tempJournalPath());
    const enqueue = (block: number) =>
      journal.enqueueRootUpdate({
        id: `run:root:${block}`,
        root: "0x" + "12".repeat(32),
        rootBlock: String(block),
        payload: { rootBlock: String(block) },
        idempotencyKey: "0x" + block.toString(16).padStart(64, "0"),
      });
    for (const block of [7, 8, 9]) enqueue(block);
    const generation = journal.meta().generation;

    expect(journal.retireSupersededRootUpdates()).toBe(2);
    expect(journal.pendingRootUpdates().map((entry) => entry.id)).toEqual(["run:root:9"]);
    expect(journal.latestRootUpdate()?.id).toBe("run:root:9");
    expect(journal.meta().generation).toBe(generation + 1);

    // Nothing left to retire: no write, no generation bump.
    expect(journal.retireSupersededRootUpdates()).toBe(0);
    expect(journal.meta().generation).toBe(generation + 1);

    // A delivered newest row supersedes every older undelivered one, and is kept.
    enqueue(10);
    journal.recordRootUpdateAttempt("run:root:10", { delivered: true });
    expect(journal.retireSupersededRootUpdates()).toBe(1);
    expect(journal.pendingRootUpdates()).toEqual([]);
    expect(journal.latestRootUpdate()).toMatchObject({ id: "run:root:10" });
    journal.close();
  });

  it("migrates a v1 journal atomically without losing recovery state", () => {
    const path = tempJournalPath();
    const journal = openBoundJournal(path);
    marked(journal);
    journal.close();
    const db = new Database(path);
    db.exec(`
      DROP INDEX root_update_pending;
      DROP TABLE root_update_outbox;
      DROP TABLE allowlist_snapshots;
      ALTER TABLE attempts DROP COLUMN partial_note_randomness;
      UPDATE meta SET value = '1' WHERE key = 'schema_version';
    `);
    db.close();

    const migrated = SettlementJournal.open(path);
    migrated.bindAccount(ACCOUNT, true);
    expect(migrated.health()).toEqual({ writable: true });
    expect(migrated.get("op-1")).toMatchObject({ state: "may_broadcast" });
    expect(migrated.attempts("op-1")).toMatchObject([{ attempt: 1, partialNoteRandomness: null }]);
    migrated.recordAllowlistSnapshot("0x" + "56".repeat(32), []);
    expect(migrated.allowlistSnapshot("0x" + "56".repeat(32))).toBeDefined();
  });

  it("journals the partial-note randomness with the bytes, across a crash before broadcast", () => {
    const path = tempJournalPath();
    const journal = openBoundJournal(path);
    journal.claim("op-1", fingerprint, terms);
    expect(journal.recordPrepared("op-1", tx(1))).toBe(1);
    // Proven and journaled, never asked about, never marked: what a crash
    // between prepare and broadcast leaves. synchronous=FULL committed it.
    journal.close();

    const reopened = SettlementJournal.open(path);
    reopened.bindAccount(ACCOUNT, true);
    expect(reopened.health()).toEqual({ writable: true });
    expect(reopened.get("op-1")).toMatchObject({ state: "prepared", currentAttempt: 1 });
    expect(reopened.attempts("op-1")).toMatchObject([
      { attempt: 1, txHash: tx(1).txHash, partialNoteRandomness: randomness(1), mayBroadcastAt: null },
    ]);
    expect(reopened.attemptBytes("op-1", 1)).toEqual(tx(1).txBytes);
  });

  it("refuses to journal a prepared transaction without well-formed randomness", () => {
    const journal = openBoundJournal();
    journal.claim("op-1", fingerprint, terms);
    for (const partialNoteRandomness of ["", "0x" + "AB".repeat(32), "0x" + "ab".repeat(31)]) {
      expect(() => journal.recordPrepared("op-1", { ...tx(1), partialNoteRandomness })).toThrow(
        JournalWriteError,
      );
    }
    // A caller bug, not a durability fault; and nothing was journaled.
    expect(journal.health()).toEqual({ writable: true });
    expect(journal.get("op-1")).toMatchObject({ state: "claimed", currentAttempt: null });
    expect(journal.attempts("op-1")).toEqual([]);
  });

  /** Rewrites a current journal as schema 2: no randomness column. */
  function asSchema2(path: string): void {
    const db = new Database(path);
    db.exec(`
      UPDATE operations
        SET observation_json = json_remove(observation_json, '$.partialNoteRandomness')
        WHERE observation_json IS NOT NULL;
      ALTER TABLE attempts DROP COLUMN partial_note_randomness;
      UPDATE meta SET value = '2' WHERE key = 'schema_version';
    `);
    db.close();
  }

  it("migrates a schema 2 journal, never inventing randomness for its attempts", () => {
    const path = tempJournalPath();
    const journal = openBoundJournal(path);
    marked(journal, "op-final");
    journal.recordTerminal("op-final", {
      state: "finalized",
      txHash: tx(1).txHash,
      expirationTimestamp: "1900000000",
      executionResult: "success",
      blockHash: "0x" + "b".repeat(64),
      blockNumber: "7",
      receiptStatus: "finalized",
      observedAt: 1,
      effects: { state: "available", noteHashes: ["0x01"], nullifiers: ["0x02"] },
      partialNoteRandomness: randomness(1),
    });
    journal.claim("op-prepared", fingerprint, terms);
    journal.recordPrepared("op-prepared", tx(2));
    journal.close();
    asSchema2(path);

    const migrated = SettlementJournal.open(path);
    migrated.bindAccount(ACCOUNT, true);
    expect(migrated.health()).toEqual({ writable: true });
    expect(migrated.attempts("op-prepared")).toMatchObject([{ attempt: 1, partialNoteRandomness: null }]);
    // A terminal observation recorded before schema 3 reads as null, never
    // as a value from anywhere else.
    expect(migrated.get("op-final")?.observation).toMatchObject({
      state: "finalized",
      partialNoteRandomness: null,
    });
    // A new attempt under the same operation carries its own.
    expect(migrated.recordPrepared("op-prepared", tx(3))).toBe(2);
    expect(migrated.attempts("op-prepared").map((a) => a.partialNoteRandomness)).toEqual([
      null,
      randomness(3),
    ]);
  });

  it("keeps recovery reads of an unmigrated schema 2 journal working", () => {
    const path = tempJournalPath();
    const journal = openBoundJournal(path);
    marked(journal);
    journal.close();
    asSchema2(path);
    // Writes disabled before migration: the file stays schema 2.
    rmSync(`${path}.hwm`);

    const reopened = SettlementJournal.open(path);
    expect(reopened.health()).toMatchObject({ writable: false, reason: "rollback_detected" });
    expect(reopened.attempts("op-1")).toMatchObject([
      { attempt: 1, txHash: tx(1).txHash, partialNoteRandomness: null },
    ]);
  });

  it("disables writes on malformed stored randomness without echoing it", () => {
    const path = tempJournalPath();
    const journal = openBoundJournal(path);
    marked(journal);
    journal.close();
    const db = new Database(path);
    db.prepare("UPDATE attempts SET partial_note_randomness = ?").run("0xnot-a-field");
    db.close();

    const reopened = SettlementJournal.open(path);
    const health = reopened.health();
    expect(health).toMatchObject({ writable: false, reason: "journal_inconsistent" });
    expect(JSON.stringify(health)).not.toContain("not-a-field");
  });

  it("disables writes on a schema version it does not know", () => {
    const path = tempJournalPath();
    openBoundJournal(path).close();
    const db = new Database(path);
    db.prepare("UPDATE meta SET value = '99' WHERE key = 'schema_version'").run();
    db.close();
    expect(SettlementJournal.open(path).health()).toMatchObject({
      writable: false,
      reason: "unknown_schema_version",
    });
  });

  it("mirrors every write's generation to the high-water mark", () => {
    const path = tempJournalPath();
    const journal = openBoundJournal(path);
    marked(journal);
    const mark = JSON.parse(readFileSync(`${path}.hwm`, "utf8")) as { generation: number };
    expect(mark.generation).toBe(journal.meta().generation);
  });
});

describe("SettlementJournal startup invariant", () => {
  /** Leaves op-1 claimed, prepared or marked, then closes the journal. */
  function journalWith(state: "claimed" | "prepared" | "marked"): string {
    const path = tempJournalPath();
    const journal = openBoundJournal(path);
    journal.claim("op-1", fingerprint, terms);
    if (state !== "claimed") {
      const attempt = journal.recordPrepared("op-1", tx(1));
      if (state === "marked") journal.markMayBroadcast("op-1", attempt, terms.amount);
    }
    journal.close();
    return path;
  }

  /** Edits the file behind the journal's back; the generation is untouched. */
  function tamper(path: string, sql: string): void {
    const db = new Database(path);
    db.exec(sql);
    db.close();
  }

  it.each([
    ["a prepared operation with a marked attempt", "prepared", "UPDATE attempts SET may_broadcast_at = 1"],
    ["a prepared operation with a spend", "prepared", "INSERT INTO spends VALUES ('op-1', '1000', 1)"],
    ["a marked operation with no spend", "marked", "DELETE FROM spends"],
    ["a marked operation whose attempt is unmarked", "marked", "UPDATE attempts SET may_broadcast_at = NULL"],
    [
      "a claimed operation with a marked attempt",
      "marked",
      "UPDATE operations SET state = 'claimed', current_attempt = NULL; DELETE FROM spends",
    ],
    ["a spend for an operation never marked", "claimed", "INSERT INTO spends VALUES ('op-1', '1000', 1)"],
    ["a spend for an operation that does not exist", "marked", "INSERT INTO spends VALUES ('ghost', '1', 1)"],
    [
      "terms that are not the fingerprint's",
      "marked",
      `UPDATE operations SET terms_json = replace(terms_json, '"amount":"1000"', '"amount":"9"')`,
    ],
    ["a state the code never writes", "claimed", "UPDATE operations SET state = 'sending'"],
    // The spend rows rebuild the rolling window: each must be the mark's own.
    ["a spend smaller than the terms amount", "marked", "UPDATE spends SET amount = '999'"],
    ["a spend older than its mark", "marked", "UPDATE spends SET at = at - 86400000"],
    ["a non-canonical spend amount", "marked", "UPDATE spends SET amount = '01000'"],
    ["a malformed spend amount", "marked", "UPDATE spends SET amount = '1e3'"],
    ["a spend time that is not an integer", "marked", "UPDATE spends SET at = 'yesterday'"],
  ] as const)("disables writes (and so every replay) on %s, keeping reads", (_name, state, sql) => {
    const path = journalWith(state);
    tamper(path, sql);
    const reopened = SettlementJournal.open(path);
    reopened.bindAccount(ACCOUNT, false);
    expect(reopened.health()).toMatchObject({ writable: false, reason: "journal_inconsistent" });
    expect(reopened.get("op-1")).toBeDefined();
    expect(() => reopened.claim("op-1", fingerprint, terms)).toThrow(JournalWriteError);
  });

  it.each([
    ["a prepared operation", "prepared"],
    ["a marked operation", "marked"],
  ] as const)("treats a malformed transaction hash on %s as a missing identity", (_name, state) => {
    const path = journalWith(state);
    tamper(path, "UPDATE attempts SET tx_hash = '0x' || substr(tx_hash, 4)");
    expect(SettlementJournal.open(path).health()).toMatchObject({
      writable: false,
      reason: "missing_transaction_identity",
    });
  });

  it("rebuilds the rolling window from the spend rows", () => {
    const journal = openBoundJournal();
    marked(journal);
    const limits = new TransactionLimits({ dailyLimit: 5000n });
    expect(journal.restoreSpendWindow(0, (spends) => limits.restore(spends))).toBe(1);
    expect(limits.windowStatus().committed).toBe(1000n);
    expect(journal.health()).toEqual({ writable: true });
  });

  it("disables writes and readiness, never an empty window, when the window cannot be rebuilt", () => {
    const journal = openBoundJournal();
    marked(journal);
    const restored = journal.restoreSpendWindow(0, () => {
      throw new Error("restore exploded");
    });
    expect(restored).toBeUndefined();
    expect(journal.health()).toMatchObject({
      writable: false,
      reason: "spend_window_unreadable",
      detail: expect.stringContaining("restore exploded"),
    });
    expect(() => journal.claim("op-2", fingerprint, terms)).toThrow(JournalWriteError);
  });

  it("disables writes when the spend rows themselves cannot be read", () => {
    const journal = openBoundJournal();
    journal.close();
    expect(journal.restoreSpendWindow(0, () => 0)).toBeUndefined();
    expect(journal.health()).toMatchObject({ writable: false, reason: "spend_window_unreadable" });
  });

  it("passes every state the code itself writes", () => {
    const path = tempJournalPath();
    const journal = openBoundJournal(path);
    journal.claim("claimed", fingerprint, terms);
    journal.claim("held", fingerprint, terms);
    journal.recordPrepared("held", tx(6));
    journal.recordHold("held", "may_broadcast_denied");
    journal.claim("refused", fingerprint, terms);
    journal.recordNotSubmitted("refused", "corridor_mismatch", true);
    journal.claim("abandoned", fingerprint, terms);
    journal.recordPrepared("abandoned", tx(7));
    journal.recordNotSubmitted("abandoned", "validity_bound_passed", false);
    journal.claim("rearmed", fingerprint, terms);
    journal.recordNotSubmitted("rearmed", "prepare_failed", true);
    journal.reclaim("rearmed");
    marked(journal, "sent");
    journal.close();
    const reopened = SettlementJournal.open(path);
    reopened.bindAccount(ACCOUNT, false);
    expect(reopened.health()).toEqual({ writable: true });
  });
});

describe("SettlementJournal file permissions", () => {
  const mode = (path: string) => statSync(path).mode & 0o777;

  it("creates the journal and its high-water mark owner-only", () => {
    const path = tempJournalPath();
    const journal = openBoundJournal(path);
    marked(journal);
    expect(mode(path)).toBe(0o600);
    expect(mode(`${path}.hwm`)).toBe(0o600);
  });

  it("tightens an existing journal and its side files at open", () => {
    const path = tempJournalPath();
    openBoundJournal(path).close();
    chmodSync(path, 0o644);
    chmodSync(`${path}.hwm`, 0o644);
    // An empty rollback journal is not hot; SQLite ignores it.
    writeFileSync(`${path}-journal`, "", { mode: 0o644 });
    chmodSync(`${path}-journal`, 0o644);
    const reopened = SettlementJournal.open(path);
    expect(mode(path)).toBe(0o600);
    expect(mode(`${path}.hwm`)).toBe(0o600);
    if (existsSync(`${path}-journal`)) expect(mode(`${path}-journal`)).toBe(0o600);
    reopened.bindAccount(ACCOUNT, false);
    expect(reopened.health()).toEqual({ writable: true });
  });

  it("refuses to start in a directory others can write", () => {
    const path = tempJournalPath();
    chmodSync(dirname(path), 0o770);
    expect(() => SettlementJournal.open(path)).toThrow(JournalPermissionError);
    expect(existsSync(path)).toBe(false);
  });
});
