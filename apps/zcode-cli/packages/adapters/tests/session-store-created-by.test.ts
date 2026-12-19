import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  applySqliteSchemaMigration,
  ensureSqliteSchemaMigrationTable,
} from "@zcode/shared/sqlite-migrations";
import { createProjectId, createSessionId } from "@zcode/contracts";
import { createSqliteSessionStore } from "../src/storage/index.js";
import { SQLITE_MIGRATIONS } from "../src/storage/session-store/migrations.js";

// Local patch (child-sessions-panel): the session whose turn created another one with
// CreateSession or ForkSession is kept on the session row, so that the list of the sessions
// created by a session survives a restart of the process. parent_id is not used for it: that
// column names a subagent child or a fork source.

const MIGRATION = "0028_session_created_by";
const INDEX = "session_created_by_idx";
const roots: string[] = [];
// The store keeps the write-ahead log of its file open: close it before the directory goes.
const open: Array<{ close(): void }> = [];

afterEach(async () => {
  for (const handle of open.splice(0)) handle.close();
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

async function temporaryDirectory(prefix: string) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return join(root, "session.sqlite");
}

async function openStore() {
  const store = await createSqliteSessionStore({
    dbPath: await temporaryDirectory("zcode-session-created-by-"),
  });
  open.push(store);
  return store;
}

const sessionColumns = (db: DatabaseSync): string[] =>
  db
    .prepare("pragma table_info(session)")
    .all()
    .map((column) => String(column.name));

const hasIndex = (db: DatabaseSync): boolean =>
  db.prepare("select 1 from sqlite_master where type='index' and name=?").get(INDEX) !== undefined;

describe("session creator link", () => {
  it("stores the creator given at creation and lists the sessions it created", async () => {
    const store = await openStore();
    const projectID = createProjectId("created-by");
    const creator = createSessionId("creator");
    const other = createSessionId("other");
    const firstChild = createSessionId("first-child");
    const secondChild = createSessionId("second-child");
    const childOfOther = createSessionId("child-of-other");
    for (const [id, createdBySessionID] of [
      [creator, undefined],
      [other, undefined],
      [firstChild, creator],
      [secondChild, creator],
      [childOfOther, other],
    ] as const) {
      await store.createSession({
        id,
        projectID,
        slug: id,
        directory: "/work/example",
        title: id,
        version: "1",
        ...(createdBySessionID ? { createdBySessionID } : {}),
      });
    }

    await expect(store.getSession(firstChild)).resolves.toMatchObject({
      createdBySessionID: creator,
    });
    await expect(store.getSession(creator)).resolves.not.toHaveProperty("createdBySessionID");
    // The sessions one turn created are roots of their own: the list filter combines with the rest.
    await expect(store.listSessions({ createdBy: creator, roots: true })).resolves.toEqual([
      expect.objectContaining({ id: secondChild, createdBySessionID: creator }),
      expect.objectContaining({ id: firstChild, createdBySessionID: creator }),
    ]);
    await expect(store.listSessions({ createdBy: creator, limit: 1 })).resolves.toEqual([
      expect.objectContaining({ id: secondChild }),
    ]);
    await expect(store.listSessions({ createdBy: createSessionId("nobody") })).resolves.toEqual([]);
    await expect(store.listSessions()).resolves.toHaveLength(5);
  });

  it("sets the creator of an existing session and keeps the first one known", async () => {
    const store = await openStore();
    const projectID = createProjectId("created-by");
    const creator = createSessionId("creator");
    const child = createSessionId("child");
    const base = { projectID, slug: child, directory: "/work/example", version: "1" };
    await store.createSession({ ...base, id: creator, slug: creator, title: creator });
    await store.createSession({ ...base, id: child, title: child });
    await expect(store.getSession(child)).resolves.not.toHaveProperty("createdBySessionID");

    // The sessions created before the link existed get it when their creator is opened.
    await expect(
      store.updateSession({ id: child, createdBySessionID: creator }),
    ).resolves.toMatchObject({ id: child, createdBySessionID: creator });
    // The row of a live session is written again on changes: the link is not lost with it,
    // and a later writer does not name another creator.
    await store.createSession({ ...base, id: child, title: "renamed" });
    await expect(store.getSession(child)).resolves.toMatchObject({
      title: "renamed",
      createdBySessionID: creator,
    });
    await store.createSession({
      ...base,
      id: child,
      title: "again",
      createdBySessionID: createSessionId("later"),
    });
    await expect(store.getSession(child)).resolves.toMatchObject({
      title: "again",
      createdBySessionID: creator,
    });
    // A title change leaves the link alone.
    await store.updateSession({ id: child, title: "custom", titleSource: "custom" });
    await expect(store.getSession(child)).resolves.toMatchObject({
      createdBySessionID: creator,
    });
  });

  it("adds the column and the index to a database last opened before the link existed", async () => {
    const dbPath = await temporaryDirectory("zcode-session-created-by-legacy-");
    const legacy = new DatabaseSync(dbPath);
    legacy.exec("BEGIN IMMEDIATE");
    ensureSqliteSchemaMigrationTable(legacy);
    for (const migration of SQLITE_MIGRATIONS.filter((item) => item.id < MIGRATION))
      applySqliteSchemaMigration(legacy, migration);
    legacy.exec("COMMIT");
    expect(sessionColumns(legacy)).not.toContain("created_by_session_id");
    expect(hasIndex(legacy)).toBe(false);
    legacy
      .prepare(
        "INSERT INTO session(id,project_id,slug,directory,title,version,time_created,time_updated) VALUES(?,?,?,?,?,?,?,?)",
      )
      .run("old", "project", "old", "/work/example", "older session", "1", 1, 1);
    legacy.close();

    const store = await createSqliteSessionStore({ dbPath });
    open.push(store);
    expect(store.debugMigrationIds()).toEqual(expect.arrayContaining([MIGRATION]));
    await expect(store.listSessions()).resolves.toEqual([
      expect.objectContaining({ id: "old", title: "older session" }),
    ]);
    await expect(store.listSessions()).resolves.toEqual([
      expect.not.objectContaining({ createdBySessionID: expect.anything() }),
    ]);

    const upgraded = new DatabaseSync(dbPath);
    try {
      expect(sessionColumns(upgraded)).toContain("created_by_session_id");
      expect(hasIndex(upgraded)).toBe(true);
      expect(
        upgraded.prepare("select created_by_session_id from session where id='old'").get(),
      ).toEqual({ created_by_session_id: null });
    } finally {
      upgraded.close();
    }
  });

  it("names the column and the index in the reference schema", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(
        await readFile(
          new URL("../src/storage/session-store/schema.baseline.sql", import.meta.url),
          "utf8",
        ),
      );
      expect(sessionColumns(db)).toContain("created_by_session_id");
      expect(hasIndex(db)).toBe(true);
    } finally {
      db.close();
    }
  });
});
