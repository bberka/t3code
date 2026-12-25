import { describe, expect, it } from "@effect/vitest";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";

import { pickLeastUsedInstance } from "./accountBalancing.ts";

const NOW = Date.parse("2026-01-01T00:00:00Z");

function provider(
  id: string,
  usedPercent: number | null,
  overrides: Partial<ServerProvider> = {},
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00Z",
    models: [{ slug: "sonnet", name: "Sonnet", isCustom: false }],
    slashCommands: [],
    skills: [],
    ...(usedPercent === null
      ? {}
      : {
          usageLimits: {
            checkedAt: "2026-01-01T00:00:00Z",
            windows: [{ id: "w", kind: "weekly", label: "Weekly", usedPercent }],
          },
        }),
    ...overrides,
  } as ServerProvider;
}

const selection = (id: string): ModelSelection =>
  ({ instanceId: ProviderInstanceId.make(id), model: "sonnet" }) as ModelSelection;

const pick = (chosen: string, providers: ReadonlyArray<ServerProvider>) =>
  pickLeastUsedInstance({
    selection: selection(chosen),
    providers,
    isInstanceEnabled: () => true,
    now: NOW,
  });

describe("pickLeastUsedInstance", () => {
  it("moves to the sibling with more quota left and keeps ties and unread accounts", () => {
    expect(pick("a", [provider("a", 80), provider("b", 20)])).toBe("b");
    expect(pick("a", [provider("a", 20), provider("b", 20)])).toBe("a");
    expect(pick("a", [provider("a", 80), provider("b", null)])).toBe("a");
  });

  it("skips signed-out siblings and other drivers", () => {
    expect(
      pick("a", [
        provider("a", 80),
        provider("b", 10, { auth: { status: "unauthenticated" } }),
        provider("c", 10, { driver: ProviderDriverKind.make("codex") }),
      ]),
    ).toBe("a");
  });
});
