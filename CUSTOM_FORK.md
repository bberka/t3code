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

5. **`feat: read all AgentPassage provider usages, balances, and local counts from /admin/quota`**
   - `packages/contracts/src/providerUsageLimits.ts`: add optional `backend`, `badge`, and `details` to `HttpQuotaAccount` (and export `type HttpQuotaAccount`).
   - `apps/server/src/usage/UsageLimitSources.ts`: for `cliproxy` sources with unread or failed accounts, optionally probe `<origin>/admin/quota` (AgentPassage) and map uncovered backends (`agy`, `opencode-go`, `deepseek`, `opencode`, etc.) — including model-family groups, prepaid balances, and 5h/7d local counts — into `quotaAccounts`, clearing covered backends from `unreadProviders`.
   - `packages/shared/src/usageLimits.ts` + `packages/shared/src/usageLimitsCopy.ts`: include `quotaAccounts` on `cliproxy` sources as well as `http` sources.
   - `apps/web/src/components/usage/UsageLimitsPooled.tsx`: render `quotaAccounts` as a responsive 2-column grid of cards with colored progress bars, badges, balances, and 5h/7d local usage counts.

6. **`ui: keep No project in its own separate section at the top of the new-thread project picker`**
   - `apps/web/src/components/CommandPalette.tsx`: render `"No project"` in its own `NEW_THREAD_NO_PROJECT_GROUP` group at the very top of the `"New thread in..."` picker, separated from the `"Projects"` group below it while keeping `Ctrl+1..N` numbering on real projects.

---

## Agent Runbook: "Sync fork to latest nightly and update my local install"

When asked to update this fork and local T3 Code installation, follow these steps in `/home/berg/Projects/t3code`:

1. **Sync & Rebase**

   ```bash
   ./scripts/fork-sync.sh
   ```
   - This fetches the latest `v*-nightly.*` release tag from `pingdotgg/t3code`, updates `main` to that tag, and rebases `custom/nightly` onto it.
   - **If rebase hits a conflict**: inspect each conflicted file, resolve it while **preserving all 6 features above** (check their intent in this file), `git add <files>`, and run `git rebase --continue`. Keep diffs minimal and avoid unused exports (`knip:check`).

2. **Install deps (if lockfile changed) & Verify**

   ```bash
   pnpm install --frozen-lockfile
   vp run @t3tools/contracts#typecheck
   vp run @t3tools/shared#typecheck
   vp run t3#typecheck
   vp run @t3tools/web#typecheck
   pnpm run knip:check
   ```

3. **Push to `origin` (`bberka/t3code`)**

   ```bash
   git push origin main
   git push --force-with-lease origin custom/nightly
   ```

4. **Build & Update Local Installation (`/opt/t3code-nightly-bin`)**

   ```bash
   ./scripts/fork-install-local.sh
   ```
   - Builds the Linux unpacked desktop app into `.fork-dist/` and updates `/opt/t3code-nightly-bin` (backing up the previous `app.asar` first).
   - Writing to `/opt/t3code-nightly-bin` requires `sudo`.
   - **NEVER restart T3 Code automatically** — other agents may be running; always let the user quit and relaunch T3 Code manually.

5. **Report to the User**
   - Report old tag -> new tag, any conflicts resolved, verification results, and remind the user to **manually quit T3 Code** (tray icon -> Quit, or `Ctrl+Q`) and relaunch it whenever ready.
