// oxlint-disable effecttsgo/node-builtin-import -- Reads the nightly icon catalog and its Icon Composer source.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";

import { createBuildConfig, DESKTOP_ELECTRON_LANGUAGES } from "./build-desktop-artifact.ts";

it.layer(NodeServices.layer)("build-desktop-artifact (fork)", (it) => {
  // An upstream sync brought upstream's nightly Assets.car (2027-01-02), and macOS 26 draws that
  // catalog instead of icon.icns, replacing the fork mark with upstream's logo on the Mac app.
  it("keeps the fork dot-matrix T3 in the macOS 26 nightly icon catalog", () => {
    const repoRoot = NodePath.join(import.meta.dirname, "..");
    const sourceSvg = NodeFS.readFileSync(
      NodePath.join(repoRoot, "assets/nightly/app-icon.icon/Assets/text.svg"),
      "utf8",
    );
    const nightlyCatalog = NodeFS.readFileSync(
      NodePath.join(repoRoot, "assets/nightly/Assets.car"),
      "latin1",
    );
    const productionCatalog = NodeFS.readFileSync(
      NodePath.join(repoRoot, "assets/prod/Assets.car"),
      "latin1",
    );
    assert.include(sourceSvg, "Fork mark: T3 is a Tailscale-style dot matrix");
    assert.include(nightlyCatalog, "Fork mark: T3 is a Tailscale-style dot");
    assert.include(nightlyCatalog, 'r="5.244"');
    assert.notInclude(nightlyCatalog, "M33.4509 93V47.56");
    assert.notInclude(productionCatalog, "Fork mark");
  });

  it("keeps the Traditional Chinese Electron resources on every platform", () => {
    assert.deepStrictEqual(DESKTOP_ELECTRON_LANGUAGES, ["en-US", "zh-TW", "zh_TW"]);
    // Verify both actual file basenames against electron-builder's literal
    // matching rule. Hyphens alone incorrectly delete macOS's zh_TW.lproj.
    for (const locale of ["en", "en-US", "zh-TW", "zh_TW"]) {
      const language = locale.toLowerCase();
      assert.isTrue(
        DESKTOP_ELECTRON_LANGUAGES.some(
          (wanted) =>
            wanted.toLowerCase() === language ||
            wanted.toLowerCase().startsWith(`${language}-`) ||
            wanted.toLowerCase().startsWith(`${language}_`),
        ),
        `Preserves Electron locale ${locale}`,
      );
    }
  });

  it.effect("uses the local development hook and an isolated fork identity", () =>
    Effect.gen(function* () {
      const config = yield* createBuildConfig(
        "mac",
        "dmg",
        "0.0.45-nightly.20261007.1",
        true,
        false,
        undefined,
        undefined,
      );
      const mac = config.mac as Record<string, unknown>;
      assert.equal(config.appId, "com.jason5545.t3code.nightly");
      assert.equal(config.productName, "T3 Code Jason (Nightly)");
      assert.equal(mac.type, "development");
      assert.equal(mac.notarize, false);
      assert.equal(mac.preAutoEntitlements, false);
      assert.notProperty(mac, "provisioningProfile");
      assert.match(String(mac.sign), /sign-macos-development\.ts$/);
      assert.deepEqual(config.publish, [
        {
          provider: "github",
          owner: "jason5545",
          repo: "t3code",
          releaseType: "prerelease",
          channel: "nightly",
        },
      ]);
    }).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({
            env: {
              T3CODE_MACOS_SIGNING_MODE: "development",
              T3CODE_MACOS_DEVELOPMENT_IDENTITY: "A".repeat(40),
              T3CODE_DESKTOP_UPDATE_REPOSITORY: "jason5545/t3code",
            },
          }),
        ),
      ),
    ),
  );
});
