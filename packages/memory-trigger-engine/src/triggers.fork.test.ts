import { describe, expect, it } from "@effect/vitest";

import {
  compileSnapshot,
  compileTrigger,
  formatNote,
  LIMITS,
  matchToolCall,
  matchUserText,
  projectMatches,
  selectHits,
  type TriggerHit,
  unwrapShellCommand,
} from "./triggers.ts";

const home = "/Users/me";
const repo = { root: "/Users/me/GitHub/mcp-memory-worker", home };

const bash = (pattern: string, pattern_kind = "cmd") =>
  compileTrigger({
    key: "k",
    summary: "s",
    triggers: { signatures: [{ tool: "bash", target: "command", pattern_kind, pattern }] },
  });

const fires = (pattern: string, command: string, toolName = "Bash") =>
  matchToolCall([bash(pattern)], { host: "claude-code", toolName, input: { command } }, repo)
    .length === 1;

describe("signatures", () => {
  it("treats npm test, npm run test and PowerShell's & npm.cmd test as one command, not pnpm test", () => {
    expect(fires("npm test", "npm test")).toBe(true);
    expect(fires("npm test", "npm run test")).toBe(true);
    expect(fires("npm test", "& npm.cmd test", "PowerShell")).toBe(true);
    expect(fires("npm test", "pnpm test")).toBe(false);
  });

  it("rejects a one-token cmd signature as unspecific", () => {
    const trigger = bash("pbcopy");
    expect(trigger.signatures).toHaveLength(0);
    expect(trigger.rejected[0]).toMatchObject({ code: "signature_unspecific" });
    expect(bash("\\bpbcopy\\b", "regex").signatures).toHaveLength(1);
  });

  it("matches wrangler d1 execute with its flags, in any segment", () => {
    expect(
      fires(
        "wrangler d1 execute",
        'cd x && wrangler d1 execute memory-db --local --command "SELECT 1"',
      ),
    ).toBe(true);
    expect(fires("wrangler d1 execute", "wrangler d1 list")).toBe(false);
  });

  it("matches the script inside Codex's shell wrapper", () => {
    const codex = (command: string) =>
      matchToolCall(
        [bash("git rev-parse --show-toplevel")],
        { host: "import", toolName: "bash", input: { command } },
        repo,
      ).length;
    expect(codex("/bin/zsh -lc 'git rev-parse --show-toplevel'")).toBe(1);
    expect(codex(`bash -c "cd x && git rev-parse --show-toplevel"`)).toBe(1);
    expect(codex(String.raw`/bin/zsh -lc 'echo '\''git rev-parse --show-toplevel'\'''`)).toBe(0);
    expect(unwrapShellCommand(String.raw`/bin/zsh -lc 'echo '\''hi'\'''`)).toBe("echo 'hi'");
  });

  it("matches a path glob against the repository-relative path and the written path", () => {
    const trigger = compileTrigger({
      key: "k",
      summary: "s",
      triggers: {
        signatures: [
          { tool: "edit|write", target: "path", pattern_kind: "glob", pattern: "**/wrangler.toml" },
        ],
      },
    });
    const hit = (toolName: string, file_path: string) =>
      matchToolCall([trigger], { host: "claude-code", toolName, input: { file_path } }, repo)
        .length;
    expect(hit("Edit", "/Users/me/GitHub/mcp-memory-worker/wrangler.toml")).toBe(1);
    expect(hit("Write", "/elsewhere/wrangler.toml")).toBe(1);
    expect(hit("Read", "/Users/me/GitHub/mcp-memory-worker/wrangler.toml")).toBe(0);
  });
});

describe("terms", () => {
  const trigger = compileTrigger({
    key: "k",
    summary: "s",
    triggers: { terms: ["fetch", "蓬萊韻"] },
  });
  const matched = (text: string) =>
    matchUserText([trigger], text, repo).map((hit) => hit.rule.value);

  it("matches an ASCII term only as a whole word, ignoring case", () => {
    expect(matched("run a prefetch")).toEqual([]);
    expect(matched("then git fetch origin")).toEqual(["fetch"]);
    expect(matched("FETCH it")).toEqual(["fetch"]);
  });

  it("matches a Chinese term as a substring", () => {
    expect(matched("我們往蓬萊韻走")).toEqual(["蓬萊韻"]);
  });
});

describe("projects", () => {
  it("takes a folder name or a ~/ glob", () => {
    expect(projectMatches(["mcp-memory-worker"], repo)).toBe(true);
    expect(projectMatches(["memory"], repo)).toBe(false);
    expect(projectMatches(["~/GitHub/mcp-*"], repo)).toBe(true);
    expect(projectMatches(["~/GitHub/cwp-*"], repo)).toBe(false);
    expect(projectMatches(["/Users/me/GitHub/*"], repo)).toBe(true);
    expect(projectMatches([], { root: null, home })).toBe(true);
    expect(projectMatches(["mcp-memory-worker"], { root: null, home })).toBe(false);
  });

  it("keeps a project-scoped memory out of other projects", () => {
    const trigger = compileTrigger({
      key: "k",
      summary: "s",
      triggers: { terms: ["wrangler"], projects: ["mcp-memory-worker"] },
    });
    expect(matchUserText([trigger], "wrangler", repo)).toHaveLength(1);
    expect(
      matchUserText([trigger], "wrangler", { root: "/Users/me/GitHub/other", home }),
    ).toHaveLength(0);
  });
});

describe("limits", () => {
  const triggers = compileSnapshot({
    version: 1,
    items: ["a", "b", "c", "d"].map((key) => ({
      key,
      summary: `summary ${key}`,
      triggers: { terms: ["deploy"] },
    })),
  });
  const hits: TriggerHit[] = [...matchUserText(triggers, "deploy", repo)];

  it("sends at most three memories a turn", () => {
    expect(selectHits(hits, LIMITS.turn, () => false).map((hit) => hit.trigger.key)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("leaves out a line that would pass the character budget", () => {
    const long = compileTrigger({
      key: "long",
      summary: "x".repeat(1600),
      triggers: { terms: ["deploy"] },
    });
    const selected = selectHits(
      [...matchUserText([long], "deploy", repo), ...hits],
      LIMITS.turn,
      () => false,
    );
    expect(selected.map((hit) => hit.trigger.key)).toEqual(["a", "b", "c"]);
  });

  it("skips what was already sent and formats one line per memory", () => {
    const selected = selectHits(hits, LIMITS.turn, (key) => key === "a");
    expect(formatNote(selected).split("\n").slice(1)).toEqual([
      "[memory] b — summary b",
      "[memory] c — summary c",
      "[memory] d — summary d",
    ]);
  });
});
