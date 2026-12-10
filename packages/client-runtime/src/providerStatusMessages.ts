/**
 * Provider status text is written by the server in English, so build-time
 * translation never sees it. Web and mobile wrap this with their own locale
 * check; text without a matching pattern stays English.
 */

import { translateProviderSetupMessage } from "./providerSetupMessages.ts";
import { translateBackgroundWorkSummary } from "./state/backgroundWorkText.ts";

type Rule = readonly [pattern: RegExp, chinese: (match: RegExpExecArray) => string];

const NAME = String.raw`(.+?)`;
// Server and agent text uses em dashes, which the product-copy lint rejects as literals.
const EM_DASH = String.fromCharCode(0x2014);
const rule = (source: string, chinese: (match: RegExpExecArray) => string): Rule => [
  new RegExp(`^${source}$`),
  chinese,
];

const RULES: ReadonlyArray<Rule> = [
  rule(`${NAME} is disabled in T3 Code settings\\.`, (m) => `${m[1]} 已在 T3 Code 設定中停用。`),
  rule(
    `Checking ${NAME} (CLI|SDK) availability\\.\\.\\.`,
    (m) => `正在檢查 ${m[1]} ${m[2]} 是否可用…`,
  ),
  rule(
    `${NAME} provider status has not been checked in this session yet\\.`,
    (m) => `本次工作階段尚未檢查 ${m[1]} 供應商狀態。`,
  ),
  rule(`${NAME} CLI is installed but failed to run\\.`, (m) => `${m[1]} CLI 已安裝，但無法執行。`),
  rule(
    `${NAME} CLI is installed but failed to run\\. Timed out while running command\\.`,
    (m) => `${m[1]} CLI 已安裝，但無法執行：執行指令逾時。`,
  ),
  rule(
    `${NAME} CLI is installed but timed out while running \`(.+)\`\\.`,
    (m) => `${m[1]} CLI 已安裝，但執行 \`${m[2]}\` 時逾時。`,
  ),
  rule(
    `${NAME} CLI is installed but not logged in\\. Run \`(.+)\`\\.`,
    (m) => `${m[1]} CLI 已安裝，但尚未登入。請執行 \`${m[2]}\`。`,
  ),
  rule(
    `${NAME} CLI is installed but ACP initialize failed\\. Model options may be incomplete\\.`,
    (m) => `${m[1]} CLI 已安裝，但 ACP 初始化失敗。模型選項可能不完整。`,
  ),
  rule(
    `${NAME} CLI is not authenticated\\. Run \`(.+)\` and try again\\.`,
    (m) => `${m[1]} CLI 尚未驗證。請執行 \`${m[2]}\` 後再試一次。`,
  ),
  rule(
    `Timed out while checking ${NAME} provider status\\.`,
    (m) => `檢查 ${m[1]} 供應商狀態時逾時。`,
  ),
  rule(
    `Could not verify ${NAME} authentication status from initialization result\\.`,
    (m) => `無法從初始化結果確認 ${m[1]} 的驗證狀態。`,
  ),
  rule(
    `${NAME} is available, but T3 Code could not refresh its models and commands\\. The live session will retry startup\\.`,
    (m) => `${m[1]} 可以使用，但 T3 Code 無法重新整理它的模型和指令。執行中的工作階段會重試啟動。`,
  ),
  rule(
    `${NAME} is available, but model and command discovery needs interactive input\\. The live session will handle it\\.`,
    (m) => `${m[1]} 可以使用，但探索模型和指令需要互動輸入，會交給執行中的工作階段處理。`,
  ),
  rule(
    `${NAME} (\\S+) is unsupported\\. Update to ${NAME} (\\S+) or newer\\.`,
    (m) => `不支援 ${m[1]} ${m[2]}。請更新到 ${m[3]} ${m[4]} 或更新版本。`,
  ),
  rule(
    `${NAME} v(\\S+) is too old\\. Upgrade to v(\\S+) or newer\\.`,
    (m) => `${m[1]} v${m[2]} 版本過舊。請升級到 v${m[3]} 或更新版本。`,
  ),
  rule(
    `${NAME} SDK catalog request timed out after (\\d+)ms\\.`,
    (m) => `${m[1]} SDK 目錄要求在 ${m[2]} 毫秒後逾時。`,
  ),
  rule(
    `Sign in with Cursor or add CURSOR_API_KEY in provider settings\\.`,
    () => "請登入 Cursor，或在供應商設定中加入 CURSOR_API_KEY。",
  ),
  rule(
    `OpenCode server rejected authentication\\. Check the server URL and password\\.`,
    () => "OpenCode 伺服器拒絕驗證。請檢查伺服器網址和密碼。",
  ),
  rule(
    `Couldn't reach the configured OpenCode server at (.+)\\. Check that the server is running and the URL is correct\\.`,
    (m) => `無法連到設定的 OpenCode 伺服器 ${m[1]}。請確認伺服器正在執行且網址正確。`,
  ),
  rule(
    `Failed to connect to the configured OpenCode server\\.`,
    () => "無法連線到設定的 OpenCode 伺服器。",
  ),
  rule(
    "OpenCode CLI \\(`opencode`\\) is not installed or not on PATH\\.",
    () => "OpenCode CLI（`opencode`）未安裝，或不在 PATH 中。",
  ),
  rule(`Failed to load OpenCode provider inventory(?:: (.+)|\\.)`, (m) =>
    m[1] ? `無法載入 OpenCode 供應商清單：${m[1]}` : "無法載入 OpenCode 供應商清單。",
  ),
  rule(`Failed to execute OpenCode CLI health check(?:: (.+)|\\.)`, (m) =>
    m[1] ? `無法執行 OpenCode CLI 健康檢查：${m[1]}` : "無法執行 OpenCode CLI 健康檢查。",
  ),
  rule(
    `Select an ACP Registry agent or configure a local ACP executable before starting a thread\\.`,
    () => "開始對話前，請選取一個 ACP Registry 代理程式，或設定本機 ACP 執行檔。",
  ),
  rule(
    `Checking ACP authentication, models, and commands in the background\\.\\.\\.`,
    () => "正在背景檢查 ACP 驗證、模型和指令…",
  ),
  rule(`Set up Codex to get started\\.`, () => "設定 Codex 即可開始使用。"),
  rule(`Sign in with ChatGPT to use Codex\\.`, () => "使用 ChatGPT 登入以使用 Codex。"),
  rule(
    `Could not check Codex right now\\. Retry, or reconnect in provider settings\\.`,
    () => "目前無法檢查 Codex。請重試，或在供應商設定中重新連線。",
  ),
  rule(`Waiting for another provider update to finish\\.`, () => "正在等待另一個供應商更新完成。"),
  rule(
    `Provider installation changed\\. Refresh and try again\\.`,
    () => "供應商安裝已變更。請重新整理後再試一次。",
  ),
  // Provider update progress and results from the server's maintenance runner.
  rule(`Checking for the latest version`, () => "正在檢查最新版本"),
  rule(`Running (.+)`, (m) => `正在執行 ${m[1]}`),
  rule(`Verifying the installed version`, () => "正在確認已安裝的版本"),
  rule(`Update timed out\\.`, () => "更新逾時。"),
  rule(`Update command exited with code (-?\\d+)\\.`, (m) => `更新指令以代碼 ${m[1]} 結束。`),
  rule(`Update command failed\\.`, () => "更新指令失敗。"),
  rule(`Update command failed to run\\.`, () => "無法執行更新指令。"),
  rule(`Provider refresh failed after update\\.`, () => "更新後重新整理供應商失敗。"),
  rule(`Failed to run update command (.+?): (.+)`, (m) => `無法執行更新指令 ${m[1]}：${m[2]}`),
  rule(`An update is already running for this provider\\.`, () => "這個供應商已有更新正在進行。"),
  rule(`This provider does not support one-click updates\\.`, () => "這個供應商不支援一鍵更新。"),
  rule(
    `This version is no longer recommended or this installer cannot install a specific version\\. Refresh provider settings\\.`,
    () => "這個版本已不建議使用，或這個安裝程式無法安裝指定版本。請重新整理供應商設定。",
  ),
  rule(
    `The latest provider version is incompatible with this T3 Code release\\. Review provider settings\\.`,
    () => "最新的供應商版本與這個 T3 Code 版本不相容。請檢查供應商設定。",
  ),
  rule(
    `Update command completed, but T3 Code could not verify the provider version\\.`,
    () => "更新指令已完成，但 T3 Code 無法確認供應商版本。",
  ),
  rule(
    `Update command completed, but T3 Code still detects an outdated provider version\\.`,
    () => "更新指令已完成，但 T3 Code 仍偵測到舊版供應商。",
  ),
  rule(`Provider updated\\.`, () => "供應商已更新。"),
  // Client-side update errors that reach the same display paths as server text.
  rule(`Provider update failed\\.`, () => "供應商更新失敗。"),
  rule(`Update timed out ${EM_DASH} try again\\.`, () => "更新逾時，請再試一次。"),
  rule(
    `This environment isn’t connected ${EM_DASH} try again once it reconnects\\.`,
    () => "這個環境尚未連線，重新連線後再試一次。",
  ),
  rule(`This connection cannot manage provider accounts\\.`, () => "此連線無法管理供應商帳號。"),
  // Notifications the server writes into a thread's timeline.
  rule(`T3 Code restarted and resumed this turn`, () => "T3 Code 重新啟動了，已接續這一回合"),
  rule(`T3 Code restarted and stopped background work`, () => "T3 Code 重新啟動了，背景工作已停止"),
  rule(`Continue where you left off\\.`, () => "從中斷的地方繼續。"),
  rule(`Resumed thread`, () => "已接續對話"),
  rule(`Background activity updated`, () => "背景活動已更新"),
  rule(`Delegated task "${NAME}" has a question`, (m) => `委派的工作「${m[1]}」有問題要問`),
  rule(`Delegated task has a question`, () => "委派的工作有問題要問"),
  rule(`#(\\d+): closed, stopped watching`, (m) => `#${m[1]}：已關閉，停止監看`),
  rule(`#(\\d+): stopped watching, could not read it`, (m) => `#${m[1]}：無法讀取，已停止監看`),
  rule(`Linked ${NAME}`, (m) => `已連結 ${m[1]}`),
  rule(`Could not link ${NAME}`, (m) => `無法連結 ${m[1]}`),
  rule(`Declined to link ${NAME}`, (m) => `已拒絕連結 ${m[1]}`),
  // The server's own run interrupt reasons; a reason an agent passes to Stop stays as written.
  rule(`Stopped by user`, () => "使用者已停止"),
  rule(`Run interrupted before provider start`, () => "供應商啟動前就已中斷"),
  // Approval option labels that adapters send with an approval request.
  rule(`Approve`, () => "核准"),
  rule(`Decline`, () => "拒絕"),
  rule(`Cancel`, () => "取消"),
  rule(`Always allow`, () => "一律允許"),
  rule(`Always allow this session`, () => "在此工作階段一律允許"),
  rule(`Allow all edits this session`, () => "在此工作階段允許所有編輯"),
  rule(`Allow every ${NAME} request this session`, (m) => `在此工作階段允許所有 ${m[1]} 要求`),
  rule(`Allow ${NAME} this session`, (m) => `在此工作階段允許 ${m[1]}`),
];

/** The zh-TW text for a known server provider status message, or null. */
export function translateProviderStatusMessage(message: string): string | null {
  const setup = translateProviderSetupMessage(message);
  if (setup !== null) return setup;
  for (const [pattern, chinese] of RULES) {
    const match = pattern.exec(message);
    if (match) return chinese(match);
  }
  return translateBackgroundWorkSummary(message);
}

/**
 * kimi-code answers `/compact` with fixed English notices as assistant text, and the end
 * notice arrives in the same message right after the start notice. Only a message that opens
 * with one of them is rewritten, so an agent quoting these words mid-answer stays as written.
 */
const COMPACTION_STARTED = `Context compaction started ${EM_DASH} it runs in the background and the compacted context applies once it finishes.`;
type Phrases = ReadonlyArray<readonly [english: string, chinese: string]>;
const COMPACTION_NOTICES: Phrases = [
  [COMPACTION_STARTED, "已開始壓縮上下文，會在背景執行，完成後才套用壓縮後的上下文。"],
  ["A context compaction is already running.", "已經有一個上下文壓縮在執行。"],
  ["Compaction completed.", "壓縮完成。"],
  ["Compaction cancelled.", "壓縮已取消。"],
  [
    "Compaction is blocked by the current turn; retry when the turn is idle.",
    "目前的回合擋住了壓縮，等回合結束再試一次。",
  ],
];
const COMPACTION_STATS: Phrases = [
  ["- Messages compacted: ", "- 已壓縮訊息："],
  ["- Tokens before: ", "- 壓縮前 token："],
  ["- Tokens after: ", "- 壓縮後 token："],
];

/** The zh-TW text for an assistant message made of kimi-code compaction notices, or null. */
export function translateAgentNotice(text: string): string | null {
  if (!COMPACTION_NOTICES.some(([english]) => text.startsWith(english))) return null;
  // kimi joins the end notice to the start notice with no break; give it its own paragraph.
  let translated = text.replace(
    `${COMPACTION_STARTED}Compaction`,
    `${COMPACTION_STARTED}\n\nCompaction`,
  );
  for (const [english, chinese] of [...COMPACTION_NOTICES, ...COMPACTION_STATS]) {
    translated = translated.replaceAll(english, chinese);
  }
  return translated;
}

/**
 * Model option names and values (reasoning effort, speed, thinking) also come
 * from the server. Only exact, known labels are translated; client code that
 * compares labels such as "Fast" must keep reading the English source.
 */
const PROVIDER_OPTION_LABELS: Readonly<Record<string, string>> = {
  Reasoning: "推理",
  "Reasoning effort": "推理程度",
  Thinking: "思考",
  Effort: "思考程度",
  Mode: "模式",
  "Fast Mode": "快速模式",
  "Fast mode": "快速模式",
  "Service Tier": "服務層級",
  "Context Window": "上下文視窗",
  None: "無",
  Off: "關閉",
  On: "開啟",
  Minimal: "最低",
  Low: "低",
  Medium: "中",
  High: "高",
  "Extra High": "超高",
  Max: "最高",
  Ultra: "極限",
  "Low Effort": "低",
  "Medium Effort": "中",
  "High Effort": "高",
  "Extra High Effort": "超高",
  Default: "預設",
  Standard: "標準",
  Normal: "一般",
  Fast: "快速",
  Ultrafast: "超快速",
  Flex: "彈性",
  "xhigh effort plus multi-agent workflow orchestration": "超高推理程度，加上多代理工作流程協調",
};

/** The zh-TW text for a known server model option label, or null. */
export function translateProviderOptionLabel(label: string): string | null {
  return PROVIDER_OPTION_LABELS[label] ?? null;
}

let chineseProviderOptionLabels = false;

/** Each app's translation runtime calls this once at startup, like `setChineseDurations`. */
export function setChineseProviderOptionLabels(enabled: boolean): void {
  chineseProviderOptionLabels = enabled;
}

/** For shared client code that builds option labels and cannot reach an app's locale. */
export function localizeProviderOptionLabelForStartup(label: string): string {
  return chineseProviderOptionLabels ? (translateProviderOptionLabel(label) ?? label) : label;
}

/** For shared client code that shows server-written notices and cannot reach an app's locale. */
export function localizeServerMessageForStartup(message: string): string {
  return chineseProviderOptionLabels
    ? (translateProviderStatusMessage(message) ?? message)
    : message;
}

/** For shared client code that shows an agent's fixed English notice (kimi-code's compaction). */
export function localizeAgentNoticeForStartup(text: string): string {
  return chineseProviderOptionLabels ? (translateAgentNotice(text) ?? text) : text;
}
