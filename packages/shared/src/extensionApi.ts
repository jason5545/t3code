import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

/**
 * Fork patch 30: what installed extensions see of T3, on web (`t3`) and in a server part's
 * calls (`context.t3`). It is a public contract: extensions check `apiVersion` and say so when
 * a server is older. Upstream's types stay behind it, so an upstream change is absorbed here.
 */
/**
 * 3: pages/actions/navigation/shortcuts/StatusNotices. 4: replies/requests/composer.
 * 5: settle. 6: projects/start. 7: ModelPicker. 8: live activity & reasoning text/streaming.
 */
export const EXTENSION_API_VERSION = 8;

/** Since API 4: a reply's first characters unless the caller asks for more. */
export const REPLY_PREVIEW_CHARS = 600;
export const REPLY_MAX_CHARS = 100_000;
export const REPLY_MAX_THREADS = 200;

/** Since API 4: a thread's newest finished assistant message. Times are ISO strings. */
export interface ExtensionReply {
  readonly threadId: string;
  readonly messageId: string;
  readonly runId: string | null;
  /** Cut to the characters asked for; `length` is the whole message's. */
  readonly text: string;
  readonly length: number;
  readonly truncated: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** The thread ids and characters a replies read takes; anything else is a TypeError. */
export function readReplyQuery(
  threadIds: unknown,
  options: unknown,
): { readonly threadIds: ReadonlyArray<string>; readonly chars: number } {
  if (
    !Array.isArray(threadIds) ||
    threadIds.length > REPLY_MAX_THREADS ||
    !threadIds.every((id) => typeof id === "string")
  ) {
    throw new TypeError(`Replies are read for at most ${REPLY_MAX_THREADS} thread ids.`);
  }
  const chars =
    typeof options === "object" && options !== null && "chars" in options
      ? options.chars
      : REPLY_PREVIEW_CHARS;
  if (
    typeof chars !== "number" ||
    !Number.isInteger(chars) ||
    chars < 1 ||
    chars > REPLY_MAX_CHARS
  ) {
    throw new TypeError(`chars is a whole number from 1 to ${REPLY_MAX_CHARS}.`);
  }
  return { threadIds: [...new Set(threadIds as ReadonlyArray<string>)], chars };
}

const LATEST_MESSAGE_CHARS = 2000;

/** One thread as an extension sees it. Times are ISO strings. */
export interface ExtensionThreadSummary {
  /** Web only; a server part only sees its own environment. */
  readonly environmentId: string | null;
  readonly id: string;
  readonly projectId: string;
  readonly projectTitle: string | null;
  /** The project's folder; the thread works in `worktreePath` when that is set. */
  readonly projectRoot: string | null;
  readonly title: string;
  readonly provider: string;
  readonly model: string;
  /** The reasoning effort option, when the model has one. */
  readonly effort: string | null;
  /** "idle", or the latest run's status. */
  readonly status: string;
  readonly activeRunId: string | null;
  readonly latestRunId: string | null;
  readonly runRequestedAt: string | null;
  readonly runStartedAt: string | null;
  readonly runCompletedAt: string | null;
  readonly pendingRequest: {
    /** Since API 4: what `t3.threads.respond` takes. */
    readonly id: string;
    readonly kind: string;
    readonly createdAt: string;
    readonly userOnly: boolean;
  } | null;
  /**
   * Always null since upstream's new orchestrator keeps message bodies out of shell rows;
   * read replies with `t3.threads.readReplies` (API 4).
   */
  readonly latestMessage: {
    readonly role: string;
    readonly text: string;
    readonly updatedAt: string;
  } | null;
  readonly parentThreadId: string | null;
  readonly launchedByThreadId: string | null;
  /** "fork", "subagent", "side-chat" or null for a top-level thread. */
  readonly relationship: string | null;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly ephemeral: boolean;
  readonly lastVisitedAt: string | null;
  readonly settledAt: string | null;
  readonly archivedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const iso = (value: DateTime.Utc | null | undefined) =>
  value === null || value === undefined ? null : DateTime.formatIso(value);

const effortOf = (selection: OrchestrationV2ThreadShell["modelSelection"]) => {
  const options = Array.isArray(selection.options) ? selection.options : [];
  const option = options.find(({ id }) => id === "effort" || id === "reasoningEffort");
  return option === undefined || option.value === null ? null : String(option.value);
};

export interface ExtensionProjectInfo {
  readonly title: string;
  readonly workspaceRoot: string;
}

interface CachedSummary {
  readonly project: ExtensionProjectInfo | null;
  readonly summary: ExtensionThreadSummary;
}
const summaries = new WeakMap<OrchestrationV2ThreadShell, Map<string, CachedSummary>>();

/** Built once per shell and project, so a list that did not change keeps the same summaries. */
export function summarizeThreadShell(
  shell: OrchestrationV2ThreadShell,
  environmentId: string | null,
  project: ExtensionProjectInfo | null,
): ExtensionThreadSummary {
  const key = environmentId ?? "";
  const cached = summaries.get(shell)?.get(key);
  if (cached !== undefined && cached.project === project) return cached.summary;
  const message = shell.latestVisibleMessage;
  const request = shell.pendingRuntimeRequest;
  const summary: ExtensionThreadSummary = {
    environmentId,
    id: shell.id,
    projectId: shell.projectId,
    projectTitle: project?.title ?? null,
    projectRoot: project?.workspaceRoot ?? null,
    title: shell.title,
    provider: shell.providerInstanceId,
    model: shell.modelSelection.model,
    effort: effortOf(shell.modelSelection),
    status: shell.status,
    activeRunId: shell.activeRunId,
    latestRunId: shell.latestRunId,
    runRequestedAt: iso(shell.latestRunRequestedAt),
    runStartedAt: iso(shell.latestRunStartedAt),
    runCompletedAt: iso(shell.latestRunCompletedAt),
    pendingRequest:
      request === null
        ? null
        : {
            id: request.id,
            kind: request.kind,
            createdAt: DateTime.formatIso(request.createdAt),
            userOnly: request.userOnly === true,
          },
    latestMessage:
      message === null
        ? null
        : {
            role: message.role,
            text: message.text.slice(0, LATEST_MESSAGE_CHARS),
            updatedAt: DateTime.formatIso(message.updatedAt),
          },
    parentThreadId: shell.lineage.parentThreadId,
    launchedByThreadId: shell.launchedByThreadId ?? null,
    relationship:
      shell.lineage.sideChat === true ? "side-chat" : shell.lineage.relationshipToParent,
    branch: shell.branch,
    worktreePath: shell.worktreePath,
    ephemeral: shell.ephemeral === true,
    lastVisitedAt: iso(shell.lastVisitedAt),
    settledAt: iso(shell.settledAt),
    archivedAt: iso(shell.archivedAt),
    createdAt: DateTime.formatIso(shell.createdAt),
    updatedAt: DateTime.formatIso(shell.updatedAt),
  };
  let byEnvironment = summaries.get(shell);
  if (byEnvironment === undefined) {
    byEnvironment = new Map();
    summaries.set(shell, byEnvironment);
  }
  byEnvironment.set(key, { project, summary });
  return summary;
}

/** A tool step of a run, as `t3.runs.activity` returns it. */
export interface ExtensionActivityItem {
  readonly ordinal: number;
  readonly type: string;
  readonly status: string;
  readonly title: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly updatedAt: string;
  /** command_execution: the command line, cut to 64 KiB. */
  readonly command?: string;
  /** file_change: the file, as the provider named it. */
  readonly file?: string;
  /** dynamic_tool: the tool and its input, every string cut to 1,000 characters; null over 256 KiB. */
  readonly tool?: { readonly name: string | null; readonly input: unknown };
  /** Since API 8, reasoning: the thought text, cut to 32 KiB. */
  readonly text?: string;
  /** Since API 8, reasoning: whether text is still streaming. */
  readonly streaming?: boolean;
}

/** Since API 8: one live step of a run, as `t3.threads.useActivity` returns it. */
export interface ExtensionLiveStep {
  readonly id: string;
  readonly ordinal: number;
  readonly kind: string;
  readonly text: string;
  readonly status: string;
  readonly failed: boolean;
  readonly at: string | null;
}

/** Since API 8: the newest reasoning segment of a run, streaming live. */
export interface ExtensionLiveReasoning {
  readonly id: string;
  readonly ordinal: number;
  readonly text: string;
  readonly streaming: boolean;
  readonly status: string;
  readonly updatedAt: string;
}

/** Since API 8: live activity of a thread's latest run, streamed over the thread detail. */
export interface ExtensionLiveActivity {
  readonly runId: string;
  readonly status: string;
  readonly current: ExtensionLiveStep | null;
  readonly last: ExtensionLiveStep | null;
  readonly reasoning: ExtensionLiveReasoning | null;
  readonly lastActivityAt: string | null;
}

export interface ExtensionRunActivity {
  readonly run: {
    readonly id: string;
    readonly ordinal: number;
    readonly status: string;
    readonly requestedAt: string;
    readonly startedAt: string | null;
    readonly completedAt: string | null;
    /** The message that started the run. */
    readonly trigger: { readonly text: string; readonly createdBy: string | null } | null;
  } | null;
  /** The newest update of any item in the run. */
  readonly lastActivityAt: string | null;
  /** The newest item still pending, running or waiting, of any type. */
  readonly current: ExtensionActivityItem | null;
  /** Commands, file changes and tool calls after `afterOrdinal`, oldest first, at most 500. */
  readonly items: ReadonlyArray<ExtensionActivityItem>;
  /** Pass as `afterOrdinal` to read only what came next; -1 when there is nothing. */
  readonly lastOrdinal: number;
  /** More items follow `lastOrdinal`. */
  readonly hasMore: boolean;
}
