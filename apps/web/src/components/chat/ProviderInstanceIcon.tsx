import { type CSSProperties, type ReactNode, memo, useState } from "react";

import { xaiIcon } from "@t3tools/client-runtime/provider-clients";
import {
  normalizeProviderAccentColor,
  providerAccentForegroundColor,
  providerInstanceGlyphs,
  providerInstanceInitials,
  providerInstanceTabMetrics,
} from "@t3tools/client-runtime/state/provider-instance-display";

import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  AnthropicIcon,
  AntigravityIcon,
  ClaudeAI,
  Icon,
  OllamaIcon,
  OpenAI,
  OpenRouterIcon,
} from "../Icons";

import { cn } from "~/lib/utils";
import { providerClients } from "../settings/providerDriverMeta";
import { ProviderPackageIcon } from "./ProviderPackageIcon";
import {
  AcpRegistryAgentIcon,
  officialAcpRegistryIconUrlForAgentId,
  resolveOfficialAcpRegistryIconUrl,
} from "../settings/AcpRegistryIcon";

const PROVIDER_ICON_BY_PROVIDER: Partial<Record<ProviderDriverKind, Icon>> = {
  [ProviderDriverKind.make("codex")]: OpenAI,
  [ProviderDriverKind.make("claudeAgent")]: ClaudeAI,
  [ProviderDriverKind.make("antigravity")]: AntigravityIcon,
  // Text generators, by the service they reach (see textGeneratorBrand).
  [ProviderDriverKind.make("openai")]: OpenAI,
  [ProviderDriverKind.make("anthropic")]: AnthropicIcon,
  [ProviderDriverKind.make("openrouter")]: OpenRouterIcon,
  [ProviderDriverKind.make("ollama")]: OllamaIcon,
};

const PROVIDER_TEXT_COLOR_BY_PROVIDER: Partial<Record<ProviderDriverKind, string>> = {
  [ProviderDriverKind.make("codex")]: "text-black dark:text-white",
  [ProviderDriverKind.make("claudeAgent")]: "text-[#d97757]",
  [ProviderDriverKind.make("antigravity")]: "text-[#5b87bf]",
  [ProviderDriverKind.make("openai")]: "text-black dark:text-white",
  [ProviderDriverKind.make("anthropic")]: "text-black dark:text-white",
  [ProviderDriverKind.make("openrouter")]: "text-black dark:text-white",
  [ProviderDriverKind.make("ollama")]: "text-black dark:text-white",
};

const BUNDLED_LOGO_COLOR_BY_PROVIDER: Partial<Record<ProviderDriverKind, string>> = {
  [ProviderDriverKind.make("claudeAgent")]: "#d97757",
  [ProviderDriverKind.make("antigravity")]: "#5b87bf",
};

/** The logo's own color, or null for logos that swap between black and white per theme. */
export function providerLogoColor(driverKind: ProviderDriverKind): string | null {
  const fill = providerClients.get(driverKind)?.icon?.fill;
  if (fill) return fill.light === fill.dark ? fill.light : null;
  return BUNDLED_LOGO_COLOR_BY_PROVIDER[driverKind] ?? null;
}

export function providerTextColor(driverKind: ProviderDriverKind): {
  readonly className?: string;
  readonly style?: CSSProperties;
} {
  const icon = providerClients.get(driverKind)?.icon;
  if (icon) {
    return {
      className: "text-(--icon-light) dark:text-(--icon-dark)",
      style: { "--icon-light": icon.fill.light, "--icon-dark": icon.fill.dark } as CSSProperties,
    };
  }
  const className = PROVIDER_TEXT_COLOR_BY_PROVIDER[driverKind];
  return className ? { className } : {};
}

function resolveProviderInstanceAcpRegistryIconUrl(input: {
  readonly driverKind: ProviderDriverKind;
  readonly agentId?: string | undefined;
  readonly iconUrl?: string | undefined;
}): string | null {
  if (input.driverKind !== "acpRegistry") return null;
  return (
    resolveOfficialAcpRegistryIconUrl(input.iconUrl ?? null) ??
    officialAcpRegistryIconUrlForAgentId(input.agentId?.trim() || null)
  );
}

const MULTI_MODEL_DRIVERS = new Set<string>([
  "acpRegistry",
  "opencode",
  "pi",
  "openrouter",
  "openaiCompatible",
]);

function resolveCustomIconUrl(iconUrl: string | undefined): string | null {
  const trimmed = iconUrl?.trim();
  if (!trimmed) return null;
  if (resolveOfficialAcpRegistryIconUrl(trimmed) !== null) return null;
  if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

const LETTER_BADGES = [
  { pattern: /(?:^|[\s/:_-])deepseek(?:$|[\s/:_.-])/, letter: "D", color: "#4d6bfe" },
  { pattern: /(?:^|[\s/:_-])(glm|zhipu|z-ai)(?:$|[\s/:_.-])/, letter: "Z", color: "#3b6cff" },
  { pattern: /(?:^|[\s/:_-])(kimi|moonshot)(?:$|[\s/:_.-])/, letter: "K", color: "#1783ff" },
  { pattern: /(?:^|[\s/:_-])minimax(?:$|[\s/:_.-])/, letter: "M", color: "#f23f5d" },
  { pattern: /(?:^|[\s/:_-])(qwen\d*|qwq)(?:$|[\s/:_.-])/, letter: "Q", color: "#615ced" },
  { pattern: /(?:^|[\s/:_-])(nemotron|nvidia)(?:$|[\s/:_.-])/, letter: "N", color: "#76b900" },
  { pattern: /(?:^|[\s/:_-])(mimo|xiaomi)(?:$|[\s/:_.-])/, letter: "Mi", color: "#ff6900" },
  { pattern: /(?:^|[\s/:_-])(hy\d*|hunyuan)(?:$|[\s/:_.-])/, letter: "H", color: "#0052d9" },
] as const;

function renderModelFamilyBadge(
  driverKind: ProviderDriverKind,
  modelSlug: string | undefined,
  modelName: string | undefined,
): ReactNode {
  if (!MULTI_MODEL_DRIVERS.has(driverKind)) return null;
  const text = `${modelSlug ?? ""} ${modelName ?? ""}`.toLowerCase();
  if (!text.trim()) return null;
  if (/(?:^|[\s/:_-])(gemini|antigravity|agy)(?:$|[\s/:_.-])/.test(text)) {
    return <AntigravityIcon className="size-2.5" style={{ color: "#5b87bf" }} />;
  }
  if (/(?:^|[\s/:_-])(claude|anthropic|sonnet|opus|haiku|fable)(?:$|[\s/:_.-])/.test(text)) {
    return <ClaudeAI className="size-2.5" style={{ color: "#d97757" }} />;
  }
  if (/(?:^|[\s/:_-])(gpt|o1|o3|o4|codex|openai)(?:$|[\s/:_.-])/.test(text)) {
    return <OpenAI className="size-2.5 text-foreground" />;
  }
  if (/(?:^|[\s/:_-])(grok|xai)(?:$|[\s/:_.-])/.test(text)) {
    return <ProviderPackageIcon icon={xaiIcon} className="size-2.5" />;
  }
  if (/(?:^|[\s/:_-])(ollama)(?:$|[\s/:_.-])/.test(text)) {
    return <OllamaIcon className="size-2.5 text-foreground" />;
  }
  const letterBadge = LETTER_BADGES.find((badge) => badge.pattern.test(text));
  if (letterBadge) {
    return (
      <span className="text-5xs font-bold leading-none" style={{ color: letterBadge.color }}>
        {letterBadge.letter}
      </span>
    );
  }
  return null;
}

export const ProviderInstanceIcon = memo(function ProviderInstanceIcon(props: {
  driverKind: ProviderDriverKind;
  displayName: string;
  accentColor?: string | undefined;
  acpRegistryAgentId?: string | undefined;
  acpRegistryIconUrl?: string | undefined;
  modelSlug?: string | undefined;
  modelName?: string | undefined;
  showBadge?: boolean;
  badgeText?: string | undefined;
  badgeContent?: "initials" | "none";
  /**
   * "overlap" sets the tab on the logo's corner and keeps the logo's slot; "corner" hangs it
   * outside, for round avatar slots; "inline" puts it beside the logo and takes its own room.
   * Compact logos default to "inline": a 12px tab on a 14-16px logo would cover most of it.
   */
  badgePlacement?: "overlap" | "corner" | "inline";
  size?: "default" | "compact";
  className?: string;
  iconClassName?: string;
  badgeClassName?: string;
  indicatorBackground?: string;
}) {
  const Icon = PROVIDER_ICON_BY_PROVIDER[props.driverKind] ?? null;
  const packageIcon =
    providerClients.get(props.driverKind)?.icon ??
    (props.driverKind === "grok" ? xaiIcon : undefined);
  const indicatorBackground = props.indicatorBackground ?? "var(--card)";
  const accentColor = normalizeProviderAccentColor(props.accentColor);
  const accentStyle = accentColor
    ? ({
        "--provider-accent": accentColor,
        "--provider-accent-foreground": providerAccentForegroundColor(accentColor),
      } as CSSProperties)
    : undefined;
  const badgeContent = props.badgeContent ?? "initials";
  const iconClassName = cn(props.size === "compact" && "size-3.5", props.iconClassName);
  const isAcpRegistry = props.driverKind === "acpRegistry";
  // A custom OpenAI-compatible endpoint has no brand: show its name, marked with the protocol.
  const isCustomEndpoint = props.driverKind === "openaiCompatible";
  const [firstGlyph, ...restGlyphs] = isCustomEndpoint
    ? providerInstanceGlyphs(providerInstanceInitials(props.displayName))
    : [];
  const customIconUrl = resolveCustomIconUrl(props.acpRegistryIconUrl);
  const [failedCustomUrl, setFailedCustomUrl] = useState<string | null>(null);
  const showCustomImage = customIconUrl !== null && failedCustomUrl !== customIconUrl;
  const acpRegistryIconUrl = resolveProviderInstanceAcpRegistryIconUrl({
    driverKind: props.driverKind,
    agentId: props.acpRegistryAgentId,
    iconUrl: props.acpRegistryIconUrl,
  });
  const modelFamilyBadge = renderModelFamilyBadge(
    props.driverKind,
    props.modelSlug,
    props.modelName,
  );

  const compact = props.size === "compact";
  const tab = providerInstanceTabMetrics(compact ? 14 : 20);
  const rem = (px: number) => `${px / 16}rem`;
  const placement = props.badgePlacement ?? (compact ? "inline" : "overlap");
  const corner = placement === "corner";
  const inline = placement === "inline";
  const initialsTab =
    !isCustomEndpoint && props.showBadge && badgeContent === "initials" ? (
      <span
        className={cn(
          "pointer-events-none z-30 flex shrink-0 items-center justify-center font-bold leading-none tracking-wide whitespace-nowrap",
          inline ? "relative self-end" : "absolute",
          accentColor
            ? "bg-(--provider-accent) text-(--provider-accent-foreground)"
            : "text-foreground",
        )}
        style={{
          height: rem(tab.height),
          ...(corner
            ? { width: rem(tab.cornerWidth) }
            : { padding: `0 ${rem(compact ? 2.5 : tab.paddingHorizontal)}` }),
          borderRadius: rem(tab.borderRadius),
          fontSize: rem(tab.fontSize),
          boxShadow: `0 0 0 ${rem(tab.ring)} ${indicatorBackground}`,
          ...(accentColor
            ? {}
            : {
                background:
                  "light-dark(color-mix(in srgb, var(--foreground) 10%, var(--background)), color-mix(in srgb, var(--foreground) 24%, var(--background)))",
              }),
          ...(inline
            ? { marginLeft: rem(-tab.overlap), marginBottom: rem(-tab.drop) }
            : corner
              ? { left: `calc(100% - ${rem(tab.overlap)})`, bottom: rem(-tab.drop) }
              : { right: rem(-2), bottom: rem(-4) }),
        }}
        aria-hidden
      >
        {props.badgeText ?? providerInstanceInitials(props.displayName)}
      </span>
    ) : null;

  return (
    <span
      className={cn(
        "relative isolate z-30 inline-flex shrink-0 items-center justify-center overflow-visible",
        props.className,
      )}
      style={accentStyle}
      data-provider-accent-color={accentColor}
    >
      {showCustomImage ? (
        <img
          alt=""
          src={customIconUrl}
          decoding="async"
          referrerPolicy="no-referrer"
          className={cn("size-5 shrink-0 rounded-sm object-contain", iconClassName)}
          onError={() => setFailedCustomUrl(customIconUrl)}
          aria-hidden
        />
      ) : isAcpRegistry ? (
        <AcpRegistryAgentIcon
          className={cn("size-5 rounded-none bg-transparent", iconClassName)}
          fallbackClassName="size-full"
          icon={acpRegistryIconUrl}
        />
      ) : isCustomEndpoint ? (
        // The tile is a size container: below ~18px it keeps one letter and drops the mark.
        <span
          className={cn(
            "@container relative flex size-5 shrink-0 items-center justify-center rounded-md border bg-card text-4xs font-semibold leading-none text-foreground container-unskipped",
            iconClassName,
          )}
          aria-hidden
        >
          {firstGlyph}
          <span className="@max-[1.1rem]:hidden">{restGlyphs.join("")}</span>
          <span
            className={cn(
              "pointer-events-none absolute right-[-0.3125rem] bottom-[-0.3125rem] z-10 flex size-3 items-center justify-center rounded-full border bg-card text-foreground shadow-sm @max-[1.1rem]:hidden",
              props.badgeClassName,
            )}
            style={{ borderColor: indicatorBackground }}
          >
            <OpenAI className="size-2" />
          </span>
        </span>
      ) : packageIcon ? (
        <ProviderPackageIcon
          icon={packageIcon}
          className={cn("size-5 shrink-0", iconClassName)}
          aria-hidden
        />
      ) : Icon ? (
        <Icon className={cn("size-5 shrink-0", iconClassName)} aria-hidden />
      ) : (
        <span
          className={cn(
            "inline-flex items-center justify-center text-3xs font-semibold leading-none",
            iconClassName,
          )}
        >
          {props.badgeText ?? providerInstanceInitials(props.displayName)}
        </span>
      )}
      {modelFamilyBadge ? (
        <span
          className={cn(
            "pointer-events-none absolute right-[-0.1875rem] bottom-[-0.1875rem] z-10 flex size-3.5 items-center justify-center rounded-full border bg-card shadow-sm",
            props.size === "compact" && "size-3",
            props.badgeClassName,
          )}
          style={{ borderColor: indicatorBackground }}
          aria-hidden
        >
          {modelFamilyBadge}
        </span>
      ) : (
        <>
          {initialsTab}
          {!isCustomEndpoint && props.showBadge && badgeContent === "none" ? (
            <span
              className={cn(
                "pointer-events-none absolute right-0 bottom-0 z-10 flex h-3.5 min-w-3.5 rounded-full border shadow-sm",
                accentColor ? "bg-(--provider-accent)" : "bg-card",
                props.size === "compact" && "right-[-0.1875rem] bottom-[-0.1875rem] h-3 min-w-3",
                props.badgeClassName,
              )}
              style={{ borderColor: indicatorBackground }}
              aria-hidden
            />
          ) : null}
        </>
      )}
    </span>
  );
});
