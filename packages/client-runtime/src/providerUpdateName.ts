import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import { providerIconKind } from "@t3tools/contracts/ompProvider";
import { type ServerProvider } from "@t3tools/contracts/server";

/**
 * OMP runs on the Pi driver and every ACP Registry instance is its own agent, so update
 * prompts group and name them apart instead of by driver alone.
 */
export function providerUpdateKind(
  provider: Pick<ServerProvider, "driver" | "displayName" | "instanceId">,
): string {
  if (provider.driver === "acpRegistry") return `acpRegistry:${provider.instanceId}`;
  return providerIconKind(provider.driver, provider.displayName) ?? provider.driver;
}

export function providerUpdateName(
  provider: Pick<ServerProvider, "driver" | "displayName">,
): string {
  const named = provider.displayName?.trim();
  if (provider.driver === "acpRegistry")
    return named || PROVIDER_DISPLAY_NAMES[provider.driver] || provider.driver;
  if (providerIconKind(provider.driver, provider.displayName) === "omp") return named || "OMP";
  return PROVIDER_DISPLAY_NAMES[provider.driver] ?? provider.driver;
}
