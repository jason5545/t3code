import type { HistoryEvent, HistoryThread } from "@t3tools/memory-trigger-engine";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { projectRoot } from "./MemoryTriggers.ts";
import { hostForDriver } from "./observer.ts";

/** Longer commands are cut, as harness-memory cuts a match target (4 KB). */
const COMMAND_CHARS = 4_096;

interface ItemRow {
  readonly threadId: string;
  readonly runId: string | null;
  readonly runOrdinal: number | null;
  readonly type: string;
  readonly at: string;
  readonly text: string | null;
  readonly command: string | null;
  readonly fileName: string | null;
  readonly toolName: string | null;
  readonly toolInput: string | null;
  readonly driver: string | null;
}

interface ThreadRow {
  readonly threadId: string;
  readonly title: string | null;
  readonly worktreePath: string | null;
  readonly workspaceRoot: string | null;
}

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
// Tool input is stored as JSON; a value cut at the length limit stays text.
const parseJson = (text: string | null): unknown =>
  text === null ? undefined : Option.getOrElse(decodeJson(text), () => text);

/**
 * The user messages and tool steps of the last `days` days on this server, per thread in order.
 * Ephemeral threads are left out (they are purged anyway); one scan of the turn items.
 */
export const readHistory = Effect.fn("MemoryTriggers.readHistory")(function* (days: number) {
  const sql = yield* SqlClient.SqlClient;
  const since = DateTime.formatIso(
    DateTime.makeUnsafe((yield* Clock.currentTimeMillis) - days * 24 * 60 * 60 * 1000),
  );
  const threads = yield* sql<ThreadRow>`
    SELECT
      t.thread_id AS "threadId",
      json_extract(t.payload_json, '$.title') AS "title",
      json_extract(t.payload_json, '$.worktreePath') AS "worktreePath",
      p.workspace_root AS "workspaceRoot"
    FROM orchestration_v2_projection_threads AS t
    LEFT JOIN projection_projects AS p ON p.project_id = t.project_id
    WHERE json_extract(t.payload_json, '$.ephemeral') IS NOT 1
  `;
  const items = yield* sql<ItemRow>`
    SELECT
      i.thread_id AS "threadId",
      i.run_id AS "runId",
      json_extract(r.payload_json, '$.ordinal') AS "runOrdinal",
      i.type AS "type",
      i.updated_at AS "at",
      CASE WHEN i.type = 'user_message' THEN json_extract(i.payload_json, '$.text') END AS "text",
      CASE WHEN i.type = 'command_execution'
        THEN substr(json_extract(i.payload_json, '$.input'), 1, ${COMMAND_CHARS}) END AS "command",
      CASE WHEN i.type = 'file_change' THEN json_extract(i.payload_json, '$.fileName') END AS "fileName",
      CASE WHEN i.type = 'dynamic_tool' THEN json_extract(i.payload_json, '$.toolName') END AS "toolName",
      CASE WHEN i.type = 'dynamic_tool'
        THEN substr(json_extract(i.payload_json, '$.input'), 1, ${COMMAND_CHARS}) END AS "toolInput",
      json_extract(i.payload_json, '$.nativeItemRef.driver') AS "driver"
    FROM orchestration_v2_projection_turn_items AS i
    LEFT JOIN orchestration_v2_projection_runs AS r ON r.run_id = i.run_id
    WHERE i.type IN ('user_message', 'command_execution', 'file_change', 'dynamic_tool')
      AND i.updated_at >= ${since}
    ORDER BY i.thread_id, i.ordinal
  `;
  const known = new Map(threads.map((thread) => [thread.threadId, thread] as const));
  const byThread = new Map<string, HistoryEvent[]>();
  for (const row of items) {
    if (!known.has(row.threadId)) continue;
    const base = {
      threadId: row.threadId,
      runId: row.runId ?? "",
      runOrdinal: row.runOrdinal ?? 0,
      at: row.at,
    };
    const event: HistoryEvent | null =
      row.type === "user_message"
        ? row.text === null || row.text === ""
          ? null
          : { kind: "user", ...base, text: row.text }
        : row.type === "command_execution"
          ? row.command === null || row.command === ""
            ? null
            : {
                kind: "tool",
                ...base,
                host: "import",
                toolName: "bash",
                input: { command: row.command },
                label: row.command,
              }
          : row.type === "file_change"
            ? row.fileName === null
              ? null
              : {
                  kind: "tool",
                  ...base,
                  host: "import",
                  toolName: "edit",
                  input: { file_path: row.fileName },
                  label: row.fileName,
                }
            : row.toolName === null
              ? null
              : {
                  kind: "tool",
                  ...base,
                  host:
                    row.driver === "claudeAgent"
                      ? "claude-code"
                      : hostForDriver(row.driver ?? undefined),
                  toolName: row.toolName,
                  input: parseJson(row.toolInput),
                  label: `${row.toolName} ${row.toolInput ?? ""}`,
                };
    if (event === null) continue;
    const list = byThread.get(row.threadId) ?? [];
    list.push(event);
    byThread.set(row.threadId, list);
  }
  const result: HistoryThread[] = [];
  for (const [threadId, events] of byThread) {
    const thread = known.get(threadId)!;
    const cwd = thread.worktreePath ?? thread.workspaceRoot;
    result.push({
      threadId,
      title: thread.title,
      root: cwd === null ? null : projectRoot(cwd),
      events,
    });
  }
  return result;
});
