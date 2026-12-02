const path = require("node:path");
const { precomputeMessages, lowerTaggedTemplates } = require("@generaltranslation/compiler/babel");

module.exports = function (api) {
  api.cache(true);
  return {
    // GT's plugins run before the preset's compiler. The first hashes each message at build time,
    // which Hermes is slow to do on a phone. The second turns tagged templates into calls: React
    // Compiler skips a component that holds a tagged template with a value in it.
    presets: [["babel-preset-expo", { unstable_transformImportMeta: true }]],
    plugins: [
      precomputeMessages,
      lowerTaggedTemplates,
      [
        require("../../scripts/i18n/autoTranslate.cjs"),
        {
          catalogFile: path.resolve(__dirname, "../web/src/locale/zh-TW.json"),
          runtimeFile: path.resolve(__dirname, "src/locale/autoTranslateRuntime.ts"),
          roots: [
            path.resolve(__dirname, "src"),
            path.resolve(__dirname, "../../packages/client-runtime/src"),
          ],
        },
      ],
    ],
  };
};
