import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";

/** How full the instance's account is for `model`: its most-used applicable limit window, or null when unread. */
function usedPercentFor(provider: ServerProvider, model: string, now: number): number | null {
  const windows = provider.usageLimits?.windows ?? [];
  const applicable = windows.filter(
    (window: ServerProviderUsageWindow) =>
      window.modelIds === undefined ||
      window.modelIds.length === 0 ||
      window.modelIds.includes(model),
  );
  if (applicable.length === 0) return null;
  // A window past its reset has refilled even if the last probe predates it.
  return Math.max(
    ...applicable.map((window) =>
      window.resetsAt !== undefined && Date.parse(window.resetsAt) <= now ? 0 : window.usedPercent,
    ),
  );
}

/**
 * Picks the sibling instance of the same driver with the most quota left. Keeps the user's choice
 * unless at least two instances report limits and another is strictly less used.
 */
export function pickLeastUsedInstance(input: {
  readonly selection: ModelSelection;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly isInstanceEnabled: (instanceId: ProviderInstanceId) => boolean;
  readonly now: number;
}): ProviderInstanceId {
  const { selection } = input;
  const chosen = input.providers.find((provider) => provider.instanceId === selection.instanceId);
  if (chosen === undefined) return selection.instanceId;

  const candidates = input.providers
    .filter(
      (provider) =>
        provider.driver === chosen.driver &&
        provider.enabled &&
        provider.installed &&
        provider.status !== "error" &&
        provider.status !== "disabled" &&
        provider.auth.status !== "unauthenticated" &&
        provider.models.some((model) => model.slug === selection.model) &&
        input.isInstanceEnabled(provider.instanceId),
    )
    .flatMap((provider) => {
      const used = usedPercentFor(provider, selection.model, input.now);
      return used === null ? [] : [{ instanceId: provider.instanceId, used }];
    });
  if (candidates.length < 2) return selection.instanceId;

  const current = candidates.find((candidate) => candidate.instanceId === selection.instanceId);
  const best = candidates.reduce((least, next) => (next.used < least.used ? next : least));
  return current !== undefined && current.used <= best.used ? current.instanceId : best.instanceId;
}
