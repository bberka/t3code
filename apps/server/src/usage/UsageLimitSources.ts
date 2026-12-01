import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  HttpQuotaResponse,
  UsageLimitSourceError,
  type HttpQuotaAccount,
  type ServerProviderUsageWindow,
  type UsageLimitSourceConsumeResetCreditInput,
  type ProviderConsumeResetCreditResult,
  type UsageLimitSourceAccount,
  type UsageLimitSourceSnapshot,
} from "@t3tools/contracts/providerUsageLimits";
import {
  DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL,
  UsageLimitSourceConfig,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import { settingsSecretLiteral } from "@t3tools/contracts/settingsSecretValue";
import type { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { resolveServerBackgroundActivitySettings } from "@t3tools/shared/backgroundActivitySettings";
import { hubRoutes, planUsageWindows, windowLimitsModel } from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpClientError from "effect/http/HttpClientError";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as SecretResolverLayer from "../secrets/SecretResolver.ts";
import { resolveSettingsSecrets } from "../secrets/settingsSecretValue.ts";
import * as Settings from "../serverSettings.ts";
import { makeCliproxyApi } from "./cliproxyApi.ts";

const decodeHttpQuotaJson = Schema.decodeUnknownEffect(Schema.fromJsonString(HttpQuotaResponse));
const decodeHttpQuotaResponse = Effect.fn("UsageLimitSources.decodeHttpQuotaResponse")(function* (
  response: HttpClientResponse.HttpClientResponse,
) {
  let bytes = 0;
  const text = yield* response.stream.pipe(
    Stream.mapEffect((chunk) => {
      bytes += chunk.byteLength;
      return bytes > 1024 * 1024
        ? Effect.fail(
            new HttpClientError.DecodeError({
              request: response.request,
              response,
              description: "HTTP quota response exceeds 1 MiB.",
            }),
          )
        : Effect.succeed(chunk);
    }),
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (text, chunk) => text + chunk,
    ),
  );
  return yield* decodeHttpQuotaJson(text);
});

export class UsageLimitSources extends Context.Service<
  UsageLimitSources,
  {
    readonly current: Effect.Effect<ReadonlyArray<UsageLimitSourceSnapshot>>;
    readonly streamChanges: Stream.Stream<ReadonlyArray<UsageLimitSourceSnapshot>>;
    readonly refresh: Effect.Effect<void>;
    readonly consumeResetCredit: (
      input: UsageLimitSourceConsumeResetCreditInput,
    ) => Effect.Effect<ProviderConsumeResetCreditResult, UsageLimitSourceError>;
  }
>()("t3/usage/UsageLimitSources") {}

function sourceLabel(id: string, config: UsageLimitSourceConfig): string {
  if (config.label) return config.label;
  const fallback = id.trim() || "Usage limit source";
  try {
    return new URL(config.url).host || fallback;
  } catch {
    return fallback;
  }
}

/**
 * A refused read of one account keeps its last good reading, as provider probes keep their bars
 * (see ServerProviderUsageLimits); a reading with none to keep stays listed as unreadable.
 */
function keepLastGoodReadings(
  previous: ReadonlyArray<UsageLimitSourceSnapshot>,
  next: ReadonlyArray<UsageLimitSourceSnapshot>,
): ReadonlyArray<UsageLimitSourceSnapshot> {
  return next.map((source) => {
    // Auth file names can be reused, so only the same hub and login may lend a reading.
    const before = previous.find(
      (candidate) => candidate.id === source.id && candidate.endpoint === source.endpoint,
    );
    if (!before) return source;
    return {
      ...source,
      accounts: source.accounts.map((account) => {
        if (account.usageLimits.unavailable?.reason !== "probeFailed") return account;
        // Without a listed login, a reused auth file name cannot be told apart from the old one.
        if (account.email === undefined && account.workspaceId === undefined) return account;
        const last = before.accounts.find(
          (candidate) =>
            candidate.id === account.id &&
            candidate.driver === account.driver &&
            // Fingerprinted Antigravity readings omit the listed identity, so they are never lent.
            candidate.usageLimits.credentialFingerprint === undefined &&
            candidate.email === account.email &&
            candidate.workspaceId === account.workspaceId,
        );
        if (!last || last.usageLimits.unavailable) return account;
        // Only the reading is lent; an unread model list stays unknown.
        return { ...last, models: account.models };
      }),
    };
  });
}

function samePlainValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    for (let index = 0; index < left.length; index += 1) {
      if (!samePlainValue(left[index], right[index])) return false;
    }
    return true;
  }
  const before = left as Record<string, unknown>;
  const after = right as Record<string, unknown>;
  for (const key of Object.keys(before)) {
    if (!samePlainValue(before[key], Object.hasOwn(after, key) ? after[key] : undefined)) {
      return false;
    }
  }
  for (const key of Object.keys(after)) {
    if (!Object.hasOwn(before, key) && after[key] !== undefined) {
      return false;
    }
  }
  return true;
}

function watchedUsageLimitSettings(
  settings: Pick<ServerSettings, "usageLimitSources" | "secretProviders">,
) {
  const hasEnabledSecretSource = Object.values(settings.usageLimitSources).some(
    (config) => config.enabled && typeof config.managementKey !== "string",
  );
  return {
    usageLimitSources: settings.usageLimitSources,
    ...(hasEnabledSecretSource ? { secretProviders: settings.secretProviders } : {}),
  };
}

function missingManagementKey(config: UsageLimitSourceConfig): string {
  return typeof config.managementKey === "string"
    ? "No management key configured."
    : "Could not read the management key from its secret provider.";
}

// Each hub read makes management calls for every account, so minute-long health checks read it less often.
const HUB_AUTOMATIC_READ_INTERVAL_MS = 5 * 60_000;

/**
 * AgentPassage (APX) hubs report every configured account on `/admin/quota`, which also covers the
 * backends whose usage is a balance or local counts rather than a quota window.
 */
const ApxQuotaWindow = Schema.Struct({
  label: Schema.optional(Schema.String),
  used_percent: Schema.optional(Schema.Number),
  left_percent: Schema.optional(Schema.Number),
  window_mins: Schema.optional(Schema.Number),
  resets_at: Schema.optional(Schema.NullOr(Schema.String)),
});
const ApxQuotaGroup = Schema.Struct({
  id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  primary: Schema.optional(Schema.NullOr(ApxQuotaWindow)),
  secondary: Schema.optional(Schema.NullOr(ApxQuotaWindow)),
});
const ApxQuotaAccount = Schema.Struct({
  account_id: Schema.String,
  account_name: Schema.optional(Schema.String),
  backend: Schema.optional(Schema.String),
  source: Schema.optional(Schema.String),
  plan_type: Schema.optional(Schema.String),
  credits: Schema.optional(Schema.String),
  balances: Schema.optional(
    Schema.Array(
      Schema.Struct({
        currency: Schema.optional(Schema.String),
        amount: Schema.optional(Schema.Number),
      }),
    ),
  ),
  primary: Schema.optional(Schema.NullOr(ApxQuotaWindow)),
  secondary: Schema.optional(Schema.NullOr(ApxQuotaWindow)),
  groups: Schema.optional(Schema.Array(ApxQuotaGroup)),
  local_5h_reqs: Schema.optional(Schema.Number),
  local_7d_reqs: Schema.optional(Schema.Number),
  tokens_5h: Schema.optional(Schema.Number),
  tokens_7d: Schema.optional(Schema.Number),
  error: Schema.optional(Schema.String),
});
const ApxQuota = Schema.Struct({ accounts: Schema.Array(ApxQuotaAccount) });
type ApxQuotaAccount = typeof ApxQuotaAccount.Type;
type ApxQuotaWindow = typeof ApxQuotaWindow.Type;
const decodeApxQuota = Schema.decodeUnknownEffect(ApxQuota);

/** APX calls the backend `grok` where a hub lists it as the `xai` auth-file provider. */
function apxBackendOf(hubProvider: string): string {
  return hubProvider === "xai" ? "grok" : hubProvider;
}

// The pooled read reports drivers, APX reports backends.
const APX_BACKEND_OF_DRIVER: Readonly<Record<string, string>> = {
  codex: "codex",
  claudeAgent: "claude",
  grok: "grok",
};

const APX_DRIVER_OF_BACKEND: Readonly<Record<string, string>> = {
  agy: "antigravity",
  "opencode-go": "opencode",
  opencode: "opencode",
  codex: "codex",
  claude: "claudeAgent",
  grok: "grok",
  xai: "grok",
};

function apxDriverOf(backend: string): ProviderDriverKind | null {
  const mapped =
    APX_DRIVER_OF_BACKEND[backend] ?? backend.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
  return /^[a-z0-9][a-z0-9-]*$/i.test(mapped) ? ProviderDriverKind.make(mapped) : null;
}

function apxWindowId(label: string, fallbackIndex: number): string {
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || `w${fallbackIndex + 1}`;
}

function apxQuotaUrl(rawUrl: string): string | null {
  try {
    const base = new URL(rawUrl);
    // Users often paste the hub's web panel URL, which ends in management.html.
    base.pathname = base.pathname.replace(/(\/management\.html)?\/?$/i, "/");
    return new URL("admin/quota", base).toString();
  } catch {
    return null;
  }
}

function apxWindowKind(
  label: string,
  windowMins: number | undefined,
): ServerProviderUsageWindow["kind"] {
  const mins = windowMins ?? 0;
  if (mins >= 35_000) return "monthly";
  if (mins >= 8_000) return "weekly";
  if (mins > 0) return "session";
  if (/month|30d/i.test(label)) return "monthly";
  if (/week|7d/i.test(label)) return "weekly";
  if (/5h|hour|session/i.test(label)) return "session";
  return "other";
}

function apxResetAt(resetsAt: string | null | undefined): string | undefined {
  const text = resetsAt?.trim();
  if (!text) return undefined;
  const parsed = DateTime.make(text);
  // Go sends the zero time for a window that has no reset, which is not a real instant.
  if (Option.isNone(parsed) || DateTime.toPartsUtc(parsed.value).year < 2000) return undefined;
  return DateTime.formatIso(parsed.value);
}

function formatTokenCount(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(Math.round(tokens));
}

function apxWindowsOf(account: ApxQuotaAccount): Array<ServerProviderUsageWindow> {
  const windows: Array<ServerProviderUsageWindow> = [];
  const push = (window: ApxQuotaWindow | null | undefined, scope: string | undefined) => {
    if (!window) return;
    const base = window.label?.trim() || "Limit";
    const name = scope?.trim();
    const label = name && !base.startsWith(name) ? `${name} · ${base}` : base;
    const usedPercent = Math.max(
      0,
      Math.min(
        100,
        typeof window.used_percent === "number"
          ? window.used_percent
          : typeof window.left_percent === "number"
            ? 100 - window.left_percent
            : 0,
      ),
    );
    const resetsAt = apxResetAt(window.resets_at);
    const windowDurationMins =
      typeof window.window_mins === "number" &&
      Number.isFinite(window.window_mins) &&
      window.window_mins > 0
        ? Math.round(window.window_mins)
        : undefined;
    windows.push({
      id: apxWindowId(label, windows.length),
      kind: apxWindowKind(label, window.window_mins),
      label,
      usedPercent,
      ...(resetsAt ? { resetsAt } : {}),
      ...(windowDurationMins !== undefined ? { windowDurationMins } : {}),
    });
  };
  const groups = (account.groups ?? []).filter((group) => group.primary || group.secondary);
  if (groups.length > 0) {
    for (const group of groups) {
      push(group.primary, group.name ?? group.id);
      push(group.secondary, group.name ?? group.id);
    }
  } else {
    push(account.primary, undefined);
    push(account.secondary, undefined);
  }
  return windows;
}

function apxPooledAccount(
  account: ApxQuotaAccount,
  backend: string,
  windows: ReadonlyArray<ServerProviderUsageWindow>,
  checkedAt: string,
  index: number,
): UsageLimitSourceAccount | null {
  const driver = apxDriverOf(backend);
  if (!driver) return null;
  const id = account.account_id.trim() || `apx-${index + 1}`;
  const email = account.account_name?.trim() || id;
  const plan = account.plan_type?.trim();
  return {
    id,
    driver,
    email,
    ...(plan ? { plan } : {}),
    usageLimits: {
      checkedAt,
      windows,
    },
  };
}

function apxQuotaAccount(account: ApxQuotaAccount, index: number): HttpQuotaAccount {
  const balances = account.balances ?? [];
  const details: string[] = balances.map((balance) => {
    const amount = (typeof balance.amount === "number" ? balance.amount : 0).toFixed(2);
    const currency = balance.currency?.trim() ?? "";
    return !currency || currency === "USD" ? `$${amount} USD` : `${amount} ${currency}`;
  });
  // APX mirrors balances into `credits` as "bal: 1.48 USD"; avoid repeating it when balances exist.
  const credits = balances.length === 0 ? account.credits?.trim() : undefined;
  if (credits) details.push(credits);
  const req5h = account.local_5h_reqs ?? 0;
  const req7d = account.local_7d_reqs ?? 0;
  const tok5h = account.tokens_5h ?? 0;
  const tok7d = account.tokens_7d ?? 0;
  details.push(`5h: ${req5h} req · ${formatTokenCount(tok5h)} tok`);
  details.push(`7d: ${req7d} req · ${formatTokenCount(tok7d)} tok`);
  const failure = account.source === "unavailable" ? account.error?.trim() : undefined;
  if (failure) details.push(failure);

  const plan = account.plan_type?.trim();
  const badge =
    plan ||
    (balances.length > 0
      ? "balance"
      : account.source === "local-tracked"
        ? "local"
        : account.source === "local-budget"
          ? "budget"
          : account.source === "unavailable"
            ? "unavailable"
            : undefined);
  const id = account.account_id.trim() || `apx-${index + 1}`;
  const backend = account.backend?.trim();
  return {
    id,
    label: account.account_name?.trim() || id,
    ...(backend ? { backend } : {}),
    ...(badge ? { badge } : {}),
    ...(details.length > 0 ? { details } : {}),
    windows: [],
  };
}

/** @public */
export const make = Effect.gen(function* () {
  const api = yield* makeCliproxyApi;
  const http = yield* HttpClient.HttpClient;
  const settingsService = yield* Settings.ServerSettingsService;
  const secrets = yield* SecretResolver.SecretResolver;
  const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
  const readManagementKey = Effect.fn("UsageLimitSources.readManagementKey")(function* (
    config: UsageLimitSourceConfig,
  ) {
    const resolved = yield* resolveSettingsSecrets(secrets, UsageLimitSourceConfig, config);
    return settingsSecretLiteral(resolved.managementKey);
  });
  const stateRef = yield* Ref.make<ReadonlyArray<UsageLimitSourceSnapshot>>([]);
  const changes = yield* Effect.acquireRelease(
    PubSub.unbounded<ReadonlyArray<UsageLimitSourceSnapshot>>(),
    PubSub.shutdown,
  );

  // Hubs that are not AgentPassage lack the endpoint, so a refused read changes nothing.
  const readApxQuota = Effect.fn("UsageLimitSources.readApxQuota")(function* (
    config: UsageLimitSourceConfig,
    managementKey: string,
  ) {
    const url = apxQuotaUrl(config.url);
    if (!url) return null;
    const result = yield* http
      .execute(
        HttpClientRequest.get(url).pipe(
          HttpClientRequest.setHeader("Accept", "application/json"),
          HttpClientRequest.setHeader("Authorization", `Bearer ${managementKey}`),
        ),
      )
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.json),
        Effect.flatMap(decodeApxQuota),
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.timeout("5 seconds"),
        Effect.result,
      );
    return result._tag === "Success" ? result.success.accounts : null;
  });

  const readSource = Effect.fn("UsageLimitSources.readSource")(function* (
    id: UsageLimitSourceId,
    config: UsageLimitSourceConfig,
  ) {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    const url = URL.parse(config.url);
    const base = {
      id,
      kind: config.kind,
      label: sourceLabel(id, config),
      ...(config.kind === "cliproxy" && url && /^https?:$/.test(url.protocol)
        ? {
            origin: url.origin,
            endpoint: `${url.origin}${url.pathname.replace(/(\/management\.html)?\/*$/i, "")}`,
          }
        : {}),
      // A token or query can scope the dataset, and neither may reach clients, so only an
      // anonymous bare URL names a source that environments share. Its path is kept as is.
      ...(config.kind === "http" &&
      url &&
      /^https?:$/.test(url.protocol) &&
      !url.search &&
      config.managementKey === ""
        ? { endpoint: `${url.origin}${url.pathname}` }
        : {}),
      checkedAt,
    } as const;
    const managementKey = yield* readManagementKey(config);
    if (config.kind === "http") {
      if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) {
        return { ...base, accounts: [], error: "Invalid HTTP quota source URL." };
      }
      if (typeof config.managementKey !== "string" && !managementKey) {
        return { ...base, accounts: [], error: "Could not resolve the quota source token." };
      }
      const request = HttpClientRequest.get(url).pipe(
        HttpClientRequest.setHeader("Accept", "application/json"),
      );
      const result = yield* http
        .execute(
          managementKey
            ? request.pipe(HttpClientRequest.setHeader("Authorization", `Bearer ${managementKey}`))
            : request,
        )
        .pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap(decodeHttpQuotaResponse),
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
          Effect.timeout("10 seconds"),
          Effect.result,
        );
      return result._tag === "Success"
        ? { ...base, accounts: [], quotaAccounts: result.success.accounts }
        : { ...base, accounts: [], error: "Could not read the HTTP quota source." };
    }
    if (managementKey.length === 0) {
      return { ...base, accounts: [], error: missingManagementKey(config) };
    }
    const accounts = yield* api
      .readAccounts({ url: config.url, managementKey })
      .pipe(Effect.result);
    if (accounts._tag === "Failure") {
      yield* Effect.logDebug("usage limit source read failed", { id, cause: accounts.failure });
      return { ...base, accounts: [], error: accounts.failure.detail };
    }
    const { unreadProviders } = accounts.success;
    const needsApxQuota =
      unreadProviders.length > 0 ||
      accounts.success.accounts.some((account) => account.usageLimits.unavailable !== undefined);
    const apxAccounts = needsApxQuota ? yield* readApxQuota(config, managementKey) : null;
    if (!apxAccounts) {
      return {
        ...base,
        accounts: accounts.success.accounts,
        ...(unreadProviders.length > 0 ? { unreadProviders } : {}),
      };
    }
    // The pooled bars already show a backend the hub read, so only the others need a row of their own.
    const coveredBackends = new Set(
      accounts.success.accounts.flatMap((account) => {
        const backend = APX_BACKEND_OF_DRIVER[account.driver];
        return backend && !account.usageLimits.unavailable ? [backend] : [];
      }),
    );
    const pooledApxAccounts: Array<UsageLimitSourceAccount> = [];
    const quotaAccounts: Array<HttpQuotaAccount> = [];
    const apxCoveredBackends = new Set<string>();
    for (const [index, account] of apxAccounts.entries()) {
      const backend = account.backend?.trim();
      if (!backend || coveredBackends.has(backend)) continue;
      const windows = apxWindowsOf(account);
      if (windows.length > 0) {
        const pooled = apxPooledAccount(account, backend, windows, checkedAt, index);
        if (pooled) {
          pooledApxAccounts.push(pooled);
          apxCoveredBackends.add(backend);
          continue;
        }
      }
      quotaAccounts.push(apxQuotaAccount(account, index));
      apxCoveredBackends.add(backend);
    }
    const remainingUnread = unreadProviders.filter(
      (provider) => !apxCoveredBackends.has(apxBackendOf(provider)),
    );
    return {
      ...base,
      accounts: [...accounts.success.accounts, ...pooledApxAccounts],
      ...(quotaAccounts.length > 0 ? { quotaAccounts } : {}),
      ...(remainingUnread.length > 0 ? { unreadProviders: remainingUnread } : {}),
    };
  });

  const publish = Effect.fn("UsageLimitSources.publish")(function* (
    next: ReadonlyArray<UsageLimitSourceSnapshot>,
  ) {
    const changed = yield* Ref.modify(stateRef, (previous) =>
      samePlainValue(previous, next) ? [false, previous] : [true, next],
    );
    if (changed) yield* PubSub.publish(changes, next);
  });

  // Serialize refreshes so slow old-settings reads cannot resurrect removed sources after newer refreshes.
  const refreshLock = yield* Semaphore.make(1);
  const refreshSources = Effect.fn("UsageLimitSources.refresh")(
    function* (automatic: boolean) {
      const settings = yield* settingsService.getSettings.pipe(
        Effect.orElseSucceed((): ServerSettings | null => null),
      );
      const entries = Object.entries(settings?.usageLimitSources ?? {}).filter(
        ([, config]) => config.enabled,
      );
      const previous = yield* Ref.get(stateRef);
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      const snapshots = yield* Effect.forEach(
        entries,
        ([id, config]) => {
          const last =
            automatic && config.kind === "cliproxy"
              ? previous.find((source) => source.id === id)
              : undefined;
          return last && now - Date.parse(last.checkedAt) < HUB_AUTOMATIC_READ_INTERVAL_MS
            ? Effect.succeed(last)
            : readSource(id as UsageLimitSourceId, config);
        },
        { concurrency: "unbounded" },
      );
      yield* publish(keepLastGoodReadings(yield* Ref.get(stateRef), snapshots));
    },
    refreshLock.withPermits(1),
    Effect.ignoreCause({ log: true }),
  );
  const refresh = refreshSources(false);
  const automaticRefresh = refreshSources(true);

  // Shares the refresh lock so a stale in-flight read cannot overwrite a redemption.
  const consumeResetCredit = Effect.fn("UsageLimitSources.consumeResetCredit")(function* (
    input: UsageLimitSourceConsumeResetCreditInput,
  ) {
    const settings = yield* settingsService.getSettings.pipe(
      // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; clients show only this detail
      Effect.mapError(() => new UsageLimitSourceError({ detail: "Could not read hub settings." })),
    );
    const config = settings.usageLimitSources[input.sourceId];
    if (!config?.enabled || config.kind !== "cliproxy") {
      return yield* new UsageLimitSourceError({
        detail: "The usage limit source is missing or disabled.",
      });
    }
    const managementKey = yield* readManagementKey(config);
    if (managementKey.length === 0) {
      return yield* new UsageLimitSourceError({ detail: missingManagementKey(config) });
    }
    const result = yield* api.consume(
      { url: config.url, managementKey },
      input.accountId,
      input.creditId,
    );
    // A redemption changes the reading, so a refused re-read must not bring back the one before it.
    const snapshot = yield* readSource(input.sourceId, config);
    const previous = yield* Ref.get(stateRef);
    yield* publish(previous.map((source) => (source.id === input.sourceId ? snapshot : source)));
    return result;
  }, refreshLock.withPermits(1));

  const emptyWatchedSettings = {
    usageLimitSources: {} as ServerSettings["usageLimitSources"],
  };
  const intervalOf = (settings: ServerSettings) =>
    Duration.toMillis(
      resolveServerBackgroundActivitySettings(settings).providerHealthRefreshInterval,
    );
  const intervalChanges = yield* Queue.sliding<void>(1);
  const lastInterval = yield* Ref.make<number | undefined>(undefined);
  const settingsChanges = (yield* settingsService.subscribeChanges).pipe(
    Stream.tap((settings) =>
      Ref.getAndSet(lastInterval, intervalOf(settings)).pipe(
        Effect.flatMap((previous) =>
          previous === intervalOf(settings)
            ? Effect.void
            : Queue.offer(intervalChanges, undefined).pipe(Effect.asVoid),
        ),
      ),
    ),
  );
  yield* Stream.concat(
    Stream.fromEffect(
      settingsService.getSettings.pipe(
        Effect.map(watchedUsageLimitSettings),
        Effect.orElseSucceed(() => emptyWatchedSettings),
      ),
    ),
    settingsChanges.pipe(Stream.map(watchedUsageLimitSettings)),
  ).pipe(
    Stream.changesWith((previous, next) => samePlainValue(previous, next)),
    Stream.drop(1),
    Stream.runForEach(() => refresh),
    Effect.forkScoped,
  );

  const interval = settingsService.getSettings.pipe(
    Effect.map(
      (settings) => resolveServerBackgroundActivitySettings(settings).providerHealthRefreshInterval,
    ),
    Effect.orElseSucceed(() => DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL),
  );
  yield* Effect.forever(
    interval.pipe(
      Effect.tap((wait) => Ref.set(lastInterval, Duration.toMillis(wait))),
      Effect.flatMap((wait) =>
        // oxlint-disable-next-line effecttsgo/race-first-with-sleep-to-timeout -- races the interval against a settings-change signal, not a timeout
        Effect.raceFirst(
          Effect.sleep(Duration.isPositive(wait) ? wait : "60 seconds").pipe(Effect.as(true)),
          Queue.take(intervalChanges).pipe(Effect.as(false)),
        ),
      ),
      Effect.flatMap((elapsed) => (elapsed ? interval : Effect.succeed(Duration.zero))),
      Effect.flatMap((current) =>
        Duration.isPositive(current)
          ? backgroundPolicy.shouldRunScopeWork({ type: "provider-status" })
          : Effect.succeed(false),
      ),
      Effect.flatMap((shouldRun) => (shouldRun ? automaticRefresh : Effect.void)),
      Effect.ignoreCause({ log: true }),
    ),
  ).pipe(Effect.forkScoped);

  yield* refresh.pipe(Effect.forkScoped);

  return {
    current: Ref.get(stateRef),
    consumeResetCredit,
    refresh,
    get streamChanges() {
      return Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          const snapshot = yield* Ref.get(stateRef);
          return Stream.concat(Stream.make(snapshot), Stream.fromSubscription(subscription)).pipe(
            Stream.changesWith((previous, next) => samePlainValue(previous, next)),
          );
        }),
      );
    },
  } satisfies UsageLimitSources["Service"];
});

export const layer = Layer.effect(UsageLimitSources, make).pipe(
  Layer.provide(SecretResolverLayer.layer),
);

/** A hub returns a usage limit only when every account it routes the model to is spent. */
export function hubPoolResetAt(
  sources: ReadonlyArray<UsageLimitSourceSnapshot>,
  driver: ProviderDriverKind,
  model: string | null,
  now: number,
): string | null {
  let earliest: number | null = null;
  const routes = hubRoutes(sources, driver, model);
  for (const account of sources.flatMap((source) => source.accounts).filter(routes)) {
    // An unread account may be the one still blocked, so its refill is unknown.
    if (account.usageLimits.unavailable) return null;
    const spent = account.usageLimits.windows.filter(
      (window) => window.usedPercent >= 100 && windowLimitsModel(window, model),
    );
    if (spent.length === 0) return null;
    const resets = spent.map((window) => Date.parse(window.resetsAt ?? ""));
    if (resets.some((reset) => !Number.isFinite(reset))) return null;
    const recoversAt = Math.max(...resets);
    if (recoversAt <= now) return null;
    earliest = earliest === null ? recoversAt : Math.min(earliest, recoversAt);
  }
  return earliest === null ? null : DateTime.formatIso(DateTime.makeUnsafe(earliest));
}

/** Whether a read newer than `since` shows an account the hub routes the model to with room. */
export function hubRouteOpen(
  sources: ReadonlyArray<UsageLimitSourceSnapshot>,
  driver: ProviderDriverKind,
  model: string,
  since: number,
  now: number,
): boolean {
  const routes = hubRoutes(sources, driver, model, { requireListedModel: true });
  return sources
    .flatMap((source) => source.accounts)
    .filter(routes)
    .some(({ driver: accountDriver, usageLimits }) => {
      if (usageLimits.unavailable || !(Date.parse(usageLimits.checkedAt) > since)) return false;
      const windows = planUsageWindows(accountDriver, usageLimits.windows);
      const hasPlan =
        accountDriver === "claudeAgent" &&
        windows.some((w) => w.id === "five_hour" || w.id === "seven_day");
      const applicable = windows.filter(
        (w) =>
          !(hasPlan && w.id === "monthly_spend") &&
          windowLimitsModel(w, model) &&
          (!w.modelIds || w.modelIds.includes(model)) &&
          (!w.providerIds || w.providerIds.includes(model.split("/")[0] ?? "")),
      );
      return (
        applicable.length > 0 &&
        applicable.every(
          (w) => w.overageAllowed || w.usedPercent < 100 || Date.parse(w.resetsAt ?? "") <= now,
        )
      );
    });
}

export class UsageLimitResetFallback extends Context.Reference<{
  readonly resetAt: (
    driver: ProviderDriverKind,
    endpoint: string,
    model: string | null,
  ) => Effect.Effect<string | null>;
}>("t3/usage/UsageLimitResetFallback", {
  defaultValue: () => ({ resetAt: () => Effect.succeed(null) }),
}) {}

export const layerResetFallback = Layer.effect(
  UsageLimitResetFallback,
  Effect.gen(function* () {
    const sources = yield* UsageLimitSources;
    return {
      resetAt: Effect.fn("UsageLimitResetFallback.resetAt")(function* (driver, endpoint, model) {
        // Only the hub at the instance's endpoint serves its turns.
        const atEndpoint = Effect.map(sources.current, (current) =>
          current.filter((source) => source.origin === endpoint),
        );
        if ((yield* atEndpoint).length === 0) return null;
        // The pool usually ran out after the last poll, so the cached accounts still show room.
        yield* sources.refresh.pipe(Effect.timeout("5 seconds"), Effect.ignore);
        return hubPoolResetAt(
          yield* atEndpoint,
          driver,
          model,
          DateTime.toEpochMillis(yield* DateTime.now),
        );
      }),
    };
  }),
);
