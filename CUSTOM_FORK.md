# Personal T3 Code Nightly Fork (`bberka/t3code`)

This fork tracks **`pingdotgg/t3code` nightly release tags** (`v*-nightly.*`) rather than bleeding-edge `main`, keeping a small, surgical stack of commits on branch `custom/nightly`.

## Branch Layout

| Branch                     | Purpose                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `main`                     | Mirrors the latest synced `upstream` nightly release tag (`v*-nightly.*`). Never commit custom changes here. |
| `custom/nightly`           | Active working branch: `main` + the minimal custom commit stack below. Always rebased onto new nightly tags. |
| `archive/old-context-menu` | Historical archive of the old `bberka/t3code` `main` branch (`9da8543a`).                                    |

## Custom Feature Stack (Preserve All on Rebase)

Keep every change **as small as possible** so future rebases stay conflict-free.

1. **`ui: wider model picker, full model names, taller composer`**
   - `apps/web/src/index.css`: `@media (min-width: 640px)` overrides for `[data-model-picker-content]`, `[data-chat-provider-model-picker-label]`, `[data-model-picker-effort]`, and `.composer-tiptap`.
   - `apps/web/src/components/chat/ProviderModelPicker.tsx`: use `getDisplayModelName(selectedModel)` for `triggerTitle` so trigger and docked effort column show full model names.

2. **`ui: styled DOM context menus with icons, semantic colors, and crisp separators`**
   - `apps/web/src/localApi.ts`: route `contextMenu.show` / `close` to `showContextMenuFallback` / `dismissContextMenu` instead of Electron's plain native menu.
   - `apps/web/src/contextMenuFallback.ts`: add `external-link` icon, semantic icon tones (`warning`, `success`, `info`, `destructive`, `neutral`), clearer separator spacing, and `data-menu-item-id` / `data-menu-icon` / `data-menu-icon-tone` hooks for theme styling.

3. **`feat: add Open in GitHub context menu action for projects and threads`**
   - `apps/web/src/components/Sidebar.tsx`: add `resolveProjectGitHubUrl`, add `message-square-plus` / `copy` icons to project menu items, and add `"Open in GitHub"` (`open-github`) to project and thread context menus calling `api.shell.openExternal(url)`.
   - `apps/web/src/components/threadActionMenu.logic.ts`: add `"open-github"` to `ThreadActionMenuId`, `threadActionRequiresOperate` (allowed in read-only), `ThreadActionMenuState.canOpenGitHub`, and `buildThreadActionMenuItems`.

4. **`feat: add closeTerminalsOnSettle setting to close and kill thread terminals on settle`**
   - `packages/contracts/src/settings.ts`: add `closeTerminalsOnSettle` (default `true`) to `ClientSettingsSchema` and `ClientSettingsPatch`.
   - `apps/web/src/components/settings/SettingsPanels.tsx` + `apps/web/src/components/settings/settingsSearch.ts`: add "Close terminals on settle" Switch row in General Settings + reset-to-default + settings search entry.
   - `apps/web/src/hooks/useThreadActions.ts`: in `settleThread`, when `closeTerminalsOnSettle` is enabled, call `terminalEnvironment.close` (`{ threadId, deleteHistory: true }`, omitting `terminalId` to kill all PTYs for that thread) and `clearTerminalUiState(target)`.

5. **`feat: read all AgentPassage provider usages, balances, and local counts from /admin/quota`** + **`ui: render APX windowed accounts in native pooled bars and match PoolWindowCard for balance/local accounts`** + **`ui: fix Grok label and render local-tracked usage in bar cards`**
   - `packages/contracts/src/providerUsageLimits.ts`: add optional `backend`, `badge`, and `details` to `HttpQuotaAccount` (and export `type HttpQuotaAccount`).
   - `apps/server/src/usage/UsageLimitSources.ts`: for `cliproxy` sources with unread or failed accounts, optionally probe `<origin>/admin/quota` (AgentPassage), route windowed accounts (`agy/*` -> `antigravity`, `opencode-go/*` -> `opencode`) into `source.accounts` for native pooled bars, and map balance / local-tracked accounts (`deepseek`, `opencode`, etc.) into `quotaAccounts`.
   - `packages/shared/src/usageLimits.ts` + `packages/shared/src/usageLimitsCopy.ts`: include `quotaAccounts` on `cliproxy` sources as well as `http` sources.
   - `apps/web/src/components/usage/UsageLimitsPooled.tsx`: map `grok` -> `"Grok"` in `PoolSection`, render balance and local-tracked accounts in native `PoolWindowCard`-style sections with 5h/7d bar cards, and label `opencode-go` as `"OpenCode Go"`.

6. **`ui: keep No project in its own separate section at the top of the new-thread project picker`**
   - `apps/web/src/components/CommandPalette.tsx`: render `"No project"` in its own `NEW_THREAD_NO_PROJECT_GROUP` group at the very top of the `"New thread in..."` picker, separated from the `"Projects"` group below it while keeping `Ctrl+1..N` numbering on real projects.

7. **`feat: custom provider iconUrl, Grok xAI icon, and model-family corner badges`**
   - `packages/contracts/src/providerInstance.ts`: add optional `iconUrl` to `ProviderInstanceConfig`.
   - `apps/web/src/providerInstances.ts`: pass custom `iconUrl` through `applyProviderInstanceBranding` for all drivers (including local `acpRegistry` instances like AgentPassage).
   - `apps/web/src/components/settings/ProviderInstanceCard.tsx`: add an `"Icon URL"` `SettingsRow` input under `"Display name"`.
   - `apps/web/src/components/chat/ProviderInstanceIcon.tsx`: render `xaiIcon` for `grok`, render full-color `http(s)://` / `data:image/` custom `iconUrl` with error fallback, and show model-family brand icons (Gemini/Antigravity, Claude, OpenAI, Grok, Ollama, plus letter badges for DeepSeek, GLM, Kimi, MiniMax, Qwen, Nemotron, MiMo, Hunyuan) as corner badges on multi-model providers.
   - `apps/web/src/components/chat/ProviderModelPicker.tsx` + `apps/web/src/components/chat/ModelListRow.tsx`: pass `modelSlug` and `modelName` into `ProviderInstanceIcon`.

8. **`feat: add terminalShell setting to choose the integrated terminal shell`**
   - `packages/contracts/src/settings.ts`: add `terminalShell` (default `""`) to `ServerSettings` and `ServerSettingsPatch`.
   - `apps/server/src/terminal/Manager.ts`: read `settings.terminalShell` in `TerminalManager.make` (overriding `baseEnv.T3CODE_TERMINAL_SHELL` while still respecting per-session `runtimeEnv.T3CODE_TERMINAL_SHELL`), and match extensionless `pwsh`/`powershell` names on Windows.
   - `apps/web/src/components/settings/SettingsPanels.tsx` + `apps/web/src/components/settings/settingsSearch.ts`: add `"Terminal"` section and `"Terminal shell"` preset picker + custom path input in General Settings, reset-to-default, and settings search entry.

9. **`feat(desktop): require confirmation dialog before quitting`**
   - `apps/desktop/src/app/DesktopLifecycle.ts`: add `"confirming"` phase and native `showMessageBox` quit confirmation dialog in `before-quit` (default/cancel `Cancel`, confirm `Quit`), ignoring duplicate `before-quit` events while confirming and bypassing when `state.quitting` is already true (updater, relaunch, signals, fatal errors).
   - `apps/desktop/src/window/DesktopWindow.ts`: on Windows/Linux, intercept main window `close` when not already quitting and defer `electronApp.quit` so the confirmation dialog runs while the window is still open.
   - `apps/desktop/src/app/DesktopApp.ts`, `DesktopStartupRecovery.ts`, `DesktopBackendPool.ts`: mark `quitting = true` before programmatic error/recovery quits so they bypass the prompt.

10. **`feat(usage): show additive remaining percent across pooled accounts`**
    - `packages/shared/src/usageLimits.ts` (+ `usageLimits.test.ts`): add `totalRemainingPercent` to `LimitPoolWindow` as the rounded sum of each member account's remaining percentage (e.g. `200%` for 2 full accounts, `500%` for 5), while keeping normalized `remainingPercent` (`0–100%`) for bar widths, tones, and pace markers.
    - `apps/web/src/components/usage/UsageLimitsPooled.tsx`, `apps/web/src/components/chat/ThreadDetailsUsage.tsx`, `apps/mobile/src/features/usage/UsageLimitsPooled.tsx`, `apps/mobile-nitro/src/features/usage/UsageLimits.tsx`: render `pool.totalRemainingPercent` in pooled usage headlines and tooltips.

11. **`fix(windows): hide cmd windows by default when spawned without a console`**
    - `packages/shared/src/windowsHide.ts` (+ `windowsHide.test.ts`, exported via `@t3tools/shared/windowsHide`): patches `node:child_process` (`spawn`, `spawnSync`, `exec`, `execSync`, `execFile`, `execFileSync`, `fork`, and `util.promisify.custom`) with `syncBuiltinESMExports()` on `win32` to default `windowsHide: true` when no console is attached or stdio is not inheriting an attached terminal, while keeping detached direct GUI apps visible and hiding detached `.cmd`/`.bat`/shell shims.
    - `apps/desktop/src/main.ts` + `apps/server/src/bin.ts`: call `installWindowsHideDefault()` at process startup.
    - `apps/server/src/process/SpawnWorker.ts`, `externalLauncher.ts`, `device/{AgentDeviceShim,DeviceService,deviceToolMaintenance,sshDeviceScript}.ts`: apply `windowsHide: true` for worker-thread spawns, PowerShell/shell-wrapped external launches, and standalone inline device scripts.

12. **`feat(server): t3_elevated_run with direct in-app thread approvals across all providers`**
    - `packages/contracts/src/orchestrationV2.ts`: add internal `mcp_approval.record` command to `OrchestrationV2InternalCommand`.
    - `apps/server/src/orchestration-v2/Orchestrator.ts`: handle `mcp_approval.record` by opening/cancelling a standard `approval_request` turn item + `runtimeRequest` (`nativeRequestRef: null`), and short-circuit `dispatchRuntimeRequestRespond` when `nativeRequestRef === null` so Desktop, Web, and Mobile approvals resolve directly without forwarding to the provider process.
    - `apps/server/src/mcp/toolkits/elevated/{tools,handlers}.ts`: expose `t3_elevated_run` to run approved PowerShell scripts via `\T3Elevated\Run`; post approvals directly to the thread UI (works on ACP/agy, Claude, Codex, and all providers) and fall back to MCP elicitation for external clients.
    - `scripts/windows/{register-elevated-task,request-elevation}.ps1`: one-time scheduled task registration (`\T3Elevated\Run`) and standalone Windows dialog helper for non-T3 shells.

13. **`fix(web): size unsent draft sidebar rows to their two lines instead of reserving an empty bottom row`**
    - `apps/web/src/components/sidebar/SidebarDraftBlock.tsx` (+ `Sidebar.tsx`, `SidebarThreadRow.tsx`, `SidebarDraftBlock.browser.test.tsx`): remove `draftCardHeightRem` and fixed `h-(--sidebar-card-height)` on `SidebarDraftRow` so unsent draft cards fit their two lines (header + preview) without an empty bottom row.

14. **`feat(web): separate subagent list with search and scroll pagination`**
    - `apps/web/src/components/chat/ThreadRelationshipsControl.tsx` (+ `ThreadSubagentsPanel.tsx`, `threadSubagentsPanel.logic.ts`, `ThreadRelationshipsControl.browser.test.tsx`): split **Subagents** into its own `ThreadDetailsSection` separate from **Lineage**, add a shared `matchesSubagentSearch` filter + search box in both the Thread Details section and right-side Subagents panel, and replace the 6-initial / `+ Show N more` button with loading 50 rows initially and auto-loading the next 50 on scroll near the bottom.

15. **`feat(queue): add send-all command to combine and send queued messages`**
    - `packages/contracts/src/orchestrationV2.ts`, `packages/client-runtime/src/{operations/commands.ts,state/threadCommands.ts}`: add `queue.send-all` command and `sendAllQueuedRuns`.
    - `apps/server/src/orchestration-v2/Orchestrator.ts`, `apps/server/src/mcp/{McpHttpServer.ts,toolkits/thread/{tools,handlers}.ts}`, `packages/shared/src/t3McpToolPresentation.ts`: merge consecutive combinable queued runs in delivery order (cancelling the absorbed runs), start the first when idle/compacting or steer into the active run, and expose `t3_queue` action `send_all`.
    - `apps/web/src/components/chat/QueuedRunsControl.tsx`, `apps/mobile/src/features/threads/ThreadQueueControl.tsx`, `apps/mobile-nitro/src/{state/threadRun.ts,features/thread/QueueSheet.tsx}` (+ web/mobile i18n catalogs): add **Send all** button when 2+ sendable messages are queued.

---

## Agent Runbook: "Sync fork to latest nightly and update my local install"

When asked to update this fork and local T3 Code installation, follow these steps in `/home/berg/Projects/t3code`:

1. **Fetch & Check Upstream for Feature Overlap (REQUIRED before rebasing)**

   ```bash
   git fetch upstream --tags
   LATEST_TAG=$(git tag -l 'v*-nightly.*' --sort=-v:refname | head -n 1)
   git log --oneline main.."$LATEST_TAG"
   ```
   - Compare the upstream commits in `main..$LATEST_TAG` against **every custom feature (1–7)** listed above.
   - Check specifically whether upstream added or fixed any of our custom features (wider model picker / full model names, DOM context menus on Linux, Open in GitHub action, close terminals on settle, AgentPassage / multi-provider usage limits, Grok icon/label, separate "No project" group, custom provider `iconUrl`, or model-family icon badges).
   - **If upstream fully implemented a feature**: drop our redundant commit during rebase (and remove it from this doc) rather than duplicating it.
   - **If upstream partially implemented a feature**: trim our commit to only the remaining delta.
   - Always include an **"Upstream Overlap Check"** section in your final report to the user (even if no overlaps were found).

2. **Sync & Rebase**

   ```bash
   ./scripts/fork-sync.sh
   ```
   - This updates `main` to the latest `v*-nightly.*` release tag from `pingdotgg/t3code` and rebases `custom/nightly` onto it.
   - **If rebase hits a conflict**: inspect each conflicted file, resolve it while **preserving all still-needed features above** (check their intent in this file), `git add <files>`, and run `git rebase --continue`. Keep diffs minimal and avoid unused exports (`knip:check`).

3. **Install deps (if lockfile changed) & Verify**

   ```bash
   pnpm install --frozen-lockfile
   vp run @t3tools/contracts#typecheck
   vp run @t3tools/shared#typecheck
   vp run t3#typecheck
   vp run @t3tools/web#typecheck
   pnpm run knip:check
   ```

4. **Push to `origin` (`bberka/t3code`)**

   ```bash
   git push origin main
   git push --force-with-lease origin custom/nightly
   ```

5. **Build & Update Local Installation (`/opt/t3code-nightly-bin`)**

   ```bash
   ./scripts/fork-install-local.sh
   ```
   - Builds the Linux desktop bundle into `.fork-dist/app.asar` and installs it into `/opt/t3code-nightly-bin/resources/app.asar` (backing up the previous `app.asar` first).
   - Writing to `/opt/t3code-nightly-bin` requires `sudo`.
   - **NEVER restart T3 Code automatically** — other agents may be running; always let the user quit and relaunch T3 Code manually.

6. **Report to the User**
   - Report old tag -> new tag, **Upstream Overlap Check** (whether upstream shipped any of our custom features, and whether any custom commit was dropped or trimmed), any conflicts resolved, verification results, and remind the user to **manually quit T3 Code** (tray icon -> Quit, or `Ctrl+Q`) and relaunch it whenever ready.
