import { expect, it } from "vite-plus/test";
import { shouldFinalizeBackgroundReply } from "./turnFoldReplies.ts";

it("does not finalize a short Antigravity progress note on a background wake", () => {
  const text =
    "Updated the label to 'Adding items is not supported for this project.' in both places. Waiting for the tests and typecheck to finish now.";
  expect(shouldFinalizeBackgroundReply({ text })).toBe(false);
  expect(
    shouldFinalizeBackgroundReply({
      text: "The two codecs differ in compression speed. ".repeat(12),
    }),
  ).toBe(true);
});
