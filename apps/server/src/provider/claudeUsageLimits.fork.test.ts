import { describe, expect, it } from "vite-plus/test";

import { claudeRateLimitEventToUpdate } from "./claudeUsageLimits.ts";

const noNames = { overageIncluded: undefined } as const;

describe("claudeRateLimitEventToUpdate (fork)", () => {
  it("lands the streamed overage-included bucket on the row the probe named", () => {
    const event = {
      status: "allowed",
      rateLimitType: "seven_day_overage_included" as never,
      utilization: 0.4,
    } as const;
    expect(claudeRateLimitEventToUpdate(event, noNames)).toBeUndefined();
    expect(claudeRateLimitEventToUpdate(event, { overageIncluded: "Fable" })).toEqual({
      windows: [
        {
          id: "seven_day_fable",
          kind: "weekly",
          label: "Weekly · Fable",
          usedPercent: 40,
          windowDurationMins: 10080,
          model: "Fable",
        },
      ],
    });
  });

  it("reads every window from the undeclared unifiedWindows map of a captured event", () => {
    // Captured from a Claude CLI `rate_limit_event`; most carry no top-level utilization.
    const captured = {
      status: "allowed",
      resetsAt: 1791714600,
      rateLimitType: "five_hour",
      overageStatus: "rejected",
      overageDisabledReason: "org_level_disabled",
      isUsingOverage: false,
      unifiedWindows: {
        five_hour: { utilization: 0.25, resetsAt: 1791714600 },
        seven_day: { utilization: 0.32, resetsAt: 1791759600 },
        seven_day_overage_included: { utilization: 0, resetsAt: 1791759600 },
      },
    } as const;
    expect(claudeRateLimitEventToUpdate(captured, { overageIncluded: "Fable" })).toEqual({
      windows: [
        {
          id: "five_hour",
          kind: "session",
          label: "Session",
          usedPercent: 25,
          windowDurationMins: 300,
          resetsAt: "2026-10-11T10:30:00.000Z",
        },
        {
          id: "seven_day",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 32,
          windowDurationMins: 10080,
          resetsAt: "2026-10-11T23:00:00.000Z",
        },
        {
          id: "seven_day_fable",
          kind: "weekly",
          label: "Weekly · Fable",
          usedPercent: 0,
          windowDurationMins: 10080,
          model: "Fable",
          resetsAt: "2026-10-11T23:00:00.000Z",
        },
      ],
    });
  });

  it("keeps the top-level window when unifiedWindows does not report it", () => {
    const event = {
      status: "allowed",
      rateLimitType: "five_hour",
      utilization: 0.5,
      unifiedWindows: { seven_day_unknown: { utilization: 0.1 } },
    } as const;
    expect(claudeRateLimitEventToUpdate(event, noNames)).toEqual({
      windows: [
        {
          id: "five_hour",
          kind: "session",
          label: "Session",
          usedPercent: 50,
          windowDurationMins: 300,
        },
      ],
    });
  });
});
