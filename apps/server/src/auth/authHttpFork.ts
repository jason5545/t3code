import {
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type ServerAuthSessionMethod,
} from "@t3tools/contracts/auth";
import {
  EnvironmentOperationForbiddenError,
  type EnvironmentInternalError,
} from "@t3tools/contracts/environmentHttp";
import { type AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { type ExtensionCallRequest, type ExtensionsRequest } from "@t3tools/contracts/extensions";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as ExtensionCalls from "../extensions/ExtensionCalls.ts";
import * as ExtensionStore from "../extensions/ExtensionStore.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import type * as AuthHttp from "./http.ts";
import type * as SessionStore from "./SessionStore.ts";
import * as TailscalePairing from "./TailscalePairing.ts";

/**
 * Fork patches 6 and 7 in the `auth` HTTP group: Tailscale pairing, tailnet server
 * discovery, and renewing a browser's session cookie. `http.ts` hands over the
 * helpers these need, so this module never imports it at runtime.
 */
export const make = Effect.fn("AuthHttpFork.make")(function* (helpers: {
  readonly sessions: SessionStore.SessionStore["Service"];
  readonly annotateEnvironmentRequest: typeof AuthHttp.annotateEnvironmentRequest;
  readonly requireEnvironmentScope: typeof AuthHttp.requireEnvironmentScope;
  readonly failEnvironmentInternal: typeof AuthHttp.failEnvironmentInternal;
  readonly appendCredentialResponseHeaders: Effect.Effect<
    void,
    never,
    HttpServerRequest.HttpServerRequest
  >;
  readonly appendSessionCookie: (
    request: HttpServerRequest.HttpServerRequest,
    cookieName: string,
    token: string,
    expiresAt: DateTime.DateTime,
  ) => Effect.Effect<void, EnvironmentInternalError, HttpServerRequest.HttpServerRequest>;
}) {
  // Optional so routes built without it (tests) refuse instead of requiring it.
  const tailscalePairing = yield* Effect.serviceOption(TailscalePairing.TailscalePairing);

  const failPairingRefused = (refusal: TailscalePairing.TailscalePairingRefusal) =>
    Effect.currentParentSpan.pipe(
      Effect.map((span) => span.traceId),
      Effect.orElseSucceed(() => "unavailable"),
      Effect.flatMap((traceId) =>
        Effect.fail(
          new EnvironmentOperationForbiddenError({
            code: "operation_forbidden",
            // Only a blocked node learns why; the requester is that node itself.
            reason:
              refusal === "revoked" ? "tailscale_pairing_revoked" : "tailscale_pairing_refused",
            traceId,
          }),
        ),
      ),
    );

  const tailscalePairingHandler = Effect.fn("environment.auth.tailscalePairing")(
    function* () {
      yield* helpers.annotateEnvironmentRequest("tailscalePairing");
      const request = yield* HttpServerRequest.HttpServerRequest;
      yield* helpers.appendCredentialResponseHeaders;
      return yield* Option.match(tailscalePairing, {
        onNone: () =>
          Effect.fail(new TailscalePairing.TailscalePairingRefusedError({ reason: "disabled" })),
        onSome: (service) => service.issueCredential(TailscalePairing.pairingRequestOf(request)),
      });
    },
    Effect.catchTags({
      TailscalePairingRefusedError: (error) => failPairingRefused(error.reason),
      TailscalePairingStoreError: (error) =>
        helpers.failEnvironmentInternal("pairing_credential_issuance_failed", error),
      ServerAuthInvalidCredentialError: (error) =>
        helpers.failEnvironmentInternal("pairing_credential_issuance_failed", error),
      // A managed policy that allows no remote clients refuses this like pairing turned off.
      ManagedPolicyRefusedError: () => failPairingRefused("disabled"),
    }),
    Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
      helpers.failEnvironmentInternal("pairing_credential_issuance_failed", error),
    ),
  );

  const tailnetServers = Effect.fn("environment.auth.tailnetServers")(function* () {
    yield* helpers.annotateEnvironmentRequest("tailnetServers");
    yield* helpers.requireEnvironmentScope(AuthOrchestrationReadScope);
    return yield* Option.match(tailscalePairing, {
      onNone: () => Effect.succeed([]),
      onSome: (service) => service.discoverServers(),
    });
  });

  // Fork patch 30. Optional like Tailscale pairing: routes built without the store answer empty.
  const extensionStore = yield* Effect.serviceOption(ExtensionStore.ExtensionStore);
  const extensions = Effect.fn("environment.auth.extensions")(function* (input: {
    readonly payload: ExtensionsRequest;
  }) {
    yield* helpers.annotateEnvironmentRequest("extensions");
    yield* helpers.requireEnvironmentScope(
      input.payload.action === "read" ? AuthOrchestrationReadScope : AuthEnvironmentMaintainScope,
    );
    return yield* Option.match(extensionStore, {
      onNone: () =>
        Effect.succeed({
          extensions: [],
          marketplaceUrl: "",
          marketplace: null,
          webModules: null,
          error: "This server does not manage extensions.",
        }),
      onSome: (store) => store.handle(input.payload),
    });
  });

  // Fork patch 30: a read needs the scope that reads threads; anything else the scope that runs
  // agents, which can already run any command on this machine.
  const extensionCalls = yield* Effect.serviceOption(ExtensionCalls.ExtensionCalls);
  const extensionCall = Effect.fn("environment.auth.extensionCall")(function* (input: {
    readonly payload: ExtensionCallRequest;
  }) {
    yield* helpers.annotateEnvironmentRequest("extensionCall");
    yield* helpers.requireEnvironmentScope(AuthOrchestrationReadScope);
    if (Option.isNone(extensionCalls)) {
      return { ok: false, error: "This server does not run extension calls." } as const;
    }
    const prepared = yield* extensionCalls.value.prepare(input.payload);
    if (prepared._tag === "Refused") return { ok: false, error: prepared.error } as const;
    if (!prepared.readOnly) yield* helpers.requireEnvironmentScope(AuthOrchestrationOperateScope);
    return yield* prepared.run;
  });

  /**
   * A browser drops its cookie at the deadline the cookie was set with, whatever the
   * server renews. Renewing just before the socket opens lets the same response carry
   * the new deadline.
   */
  const renewBrowserSessionCookie = Effect.fn("environment.auth.renewBrowserSessionCookie")(
    function* (session: {
      readonly sessionId: AuthSessionId;
      readonly method: ServerAuthSessionMethod;
    }) {
      if (session.method !== "browser-session-cookie") return;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const credential = EnvironmentAuth.selectRequestCredential(
        request,
        helpers.sessions.cookieName,
        helpers.sessions.legacyCookieName,
      );
      if (credential?.source !== "cookie") return;
      const expiresAt = yield* helpers.sessions.renewIfDue(
        session.sessionId,
        TailscalePairing.renewalCheckOf(tailscalePairing, request),
      );
      if (Option.isSome(expiresAt)) {
        yield* helpers.appendSessionCookie(
          request,
          helpers.sessions.cookieName,
          credential.token,
          expiresAt.value,
        );
      }
    },
  );

  return {
    tailscalePairing: tailscalePairingHandler,
    tailnetServers,
    extensions,
    extensionCall,
    renewBrowserSessionCookie,
  };
});
