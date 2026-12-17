// oxlint-disable effecttsgo/node-builtin-import -- Patches node:child_process before the Effect runtime starts.
// Effect-free so the desktop main process and standalone service launcher can call it at startup.
// oxlint-disable-next-line t3code/namespace-node-imports -- Default import exposes the mutable CJS module object for syncBuiltinESMExports.
import NodeChildProcess from "node:child_process";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

const INSTALLED_SYMBOL = Symbol.for("t3code.windowsHideDefaultInstalled");

const WINDOWS_CONSOLE_SHELL_NAMES = new Set([
  "cmd",
  "cmd.exe",
  "powershell",
  "powershell.exe",
  "pwsh",
  "pwsh.exe",
]);

export interface WindowsHideCandidateOptions {
  readonly windowsHide?: boolean | undefined;
  readonly detached?: boolean | undefined;
  readonly shell?: boolean | string | undefined;
  readonly stdio?: unknown;
  readonly silent?: boolean | undefined;
}

const stripSurroundingQuotes = (value: string): string =>
  value.length >= 2 &&
  ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    ? value.slice(1, -1)
    : value;

/** True when the spawned command is a Windows console shell or batch shim rather than a direct GUI app. */
export const isWindowsConsoleShellCommand = (
  command: string,
  options?: Pick<WindowsHideCandidateOptions, "shell">,
): boolean => {
  if (options?.shell === true || typeof options?.shell === "string") return true;
  const trimmed = stripSurroundingQuotes(command.trim());
  if (trimmed.length === 0) return false;
  const base = NodePath.win32.basename(trimmed).toLowerCase();
  return WINDOWS_CONSOLE_SHELL_NAMES.has(base) || base.endsWith(".cmd") || base.endsWith(".bat");
};

const inheritsConsole = (
  options: Pick<WindowsHideCandidateOptions, "stdio" | "silent"> | undefined,
  defaultInheritsStdio: boolean,
): boolean => {
  const stdio = options?.stdio;
  if (stdio === undefined) return defaultInheritsStdio && options?.silent !== true;
  if (stdio === "inherit") return true;
  if (Array.isArray(stdio)) {
    return stdio.some((entry) => entry === "inherit" || entry === 0 || entry === 1 || entry === 2);
  }
  return false;
};

const hasAttachedConsole = (): boolean =>
  Boolean(process.stdin?.isTTY || process.stdout?.isTTY || process.stderr?.isTTY);

/**
 * Defaults `windowsHide: true` when spawning on Windows without an explicit preference, while
 * keeping detached direct GUI apps visible and letting interactive terminal children inherit an
 * existing console.
 */
export function applyWindowsHideDefault<T extends WindowsHideCandidateOptions>(
  command: string,
  options: T | undefined,
  config?: {
    readonly hasConsole?: boolean;
    readonly defaultInheritsStdio?: boolean;
  },
): T & { readonly windowsHide?: boolean | undefined } {
  if (options?.windowsHide !== undefined) return options;
  if (options?.detached === true) {
    return isWindowsConsoleShellCommand(command, options)
      ? ({ ...options, windowsHide: true } as T & { readonly windowsHide?: boolean | undefined })
      : ((options ?? {}) as T & { readonly windowsHide?: boolean | undefined });
  }
  const hasConsole = config?.hasConsole ?? hasAttachedConsole();
  if (hasConsole && inheritsConsole(options, config?.defaultInheritsStdio ?? false)) {
    return (options ?? {}) as T & { readonly windowsHide?: boolean | undefined };
  }
  return { ...options, windowsHide: true } as T & { readonly windowsHide?: boolean | undefined };
}

const isOptionsObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const patchSpawnLikeArgs = (
  command: unknown,
  args: Array<unknown>,
  defaultInheritsStdio = false,
): Array<unknown> => {
  if (typeof command !== "string") return [command, ...args];
  const next = [...args];
  const optionsIndex = Array.isArray(next[0]) ? 1 : 0;
  const current = next[optionsIndex];
  if (current === undefined) {
    next[optionsIndex] = applyWindowsHideDefault(command, undefined, { defaultInheritsStdio });
  } else if (isOptionsObject(current)) {
    next[optionsIndex] = applyWindowsHideDefault(command, current as WindowsHideCandidateOptions, {
      defaultInheritsStdio,
    });
  }
  return [command, ...next];
};

const patchExecArgs = (command: unknown, args: Array<unknown>): Array<unknown> => {
  if (typeof command !== "string") return [command, ...args];
  const next = [...args];
  const applyForExec = (options: WindowsHideCandidateOptions | undefined) => {
    const patched = applyWindowsHideDefault(command, { ...options, shell: options?.shell ?? true });
    if (options === undefined) {
      return patched.windowsHide === undefined ? {} : { windowsHide: patched.windowsHide };
    }
    return options.shell === undefined
      ? {
          ...options,
          ...(patched.windowsHide === undefined ? {} : { windowsHide: patched.windowsHide }),
        }
      : patched;
  };
  if (next.length === 0) {
    next.push(applyForExec(undefined));
  } else if (typeof next[0] === "function") {
    next.unshift(applyForExec(undefined));
  } else if (isOptionsObject(next[0])) {
    next[0] = applyForExec(next[0] as WindowsHideCandidateOptions);
  }
  return [command, ...next];
};

const patchExecFileArgs = (file: unknown, args: Array<unknown>): Array<unknown> => {
  if (typeof file !== "string") return [file, ...args];
  const next = [...args];
  let index = 0;
  if (Array.isArray(next[index])) index++;
  const current = next[index];
  if (current === undefined) {
    next[index] = applyWindowsHideDefault(file, undefined);
  } else if (typeof current === "function") {
    next.splice(index, 0, applyWindowsHideDefault(file, undefined));
  } else if (isOptionsObject(current)) {
    next[index] = applyWindowsHideDefault(file, current as WindowsHideCandidateOptions);
  }
  return [file, ...next];
};

type ChildProcessModule = typeof NodeChildProcess & {
  [INSTALLED_SYMBOL]?: boolean;
};

/**
 * Installs a process-wide Windows default on `node:child_process` so subprocesses triggered without
 * a console window hide cmd/console windows by default, including inside third-party dependencies.
 */
export function installWindowsHideDefault(
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Runs before the Effect runtime starts.
  platform: NodeJS.Platform = process.platform,
  target: ChildProcessModule = NodeChildProcess,
): void {
  if (platform !== "win32" || target[INSTALLED_SYMBOL]) return;
  target[INSTALLED_SYMBOL] = true;

  const origSpawn = target.spawn;
  const origSpawnSync = target.spawnSync;
  const origExec = target.exec;
  const origExecSync = target.execSync;
  const origExecFile = target.execFile;
  const origExecFileSync = target.execFileSync;
  const origFork = target.fork;
  const origExecPromisify = (
    origExec as unknown as Record<symbol, ((...args: Array<unknown>) => unknown) | undefined>
  )[NodeUtil.promisify.custom];
  const origExecFilePromisify = (
    origExecFile as unknown as Record<symbol, ((...args: Array<unknown>) => unknown) | undefined>
  )[NodeUtil.promisify.custom];

  const wrappedSpawn = function (this: unknown, command: unknown, ...args: Array<unknown>) {
    return Reflect.apply(origSpawn, this, patchSpawnLikeArgs(command, args));
  };
  const wrappedSpawnSync = function (this: unknown, command: unknown, ...args: Array<unknown>) {
    return Reflect.apply(origSpawnSync, this, patchSpawnLikeArgs(command, args));
  };
  const wrappedExec = function (this: unknown, command: unknown, ...args: Array<unknown>) {
    return Reflect.apply(origExec, this, patchExecArgs(command, args));
  };
  const wrappedExecSync = function (this: unknown, command: unknown, ...args: Array<unknown>) {
    return Reflect.apply(origExecSync, this, patchExecArgs(command, args));
  };
  const wrappedExecFile = function (this: unknown, file: unknown, ...args: Array<unknown>) {
    return Reflect.apply(origExecFile, this, patchExecFileArgs(file, args));
  };
  const wrappedExecFileSync = function (this: unknown, file: unknown, ...args: Array<unknown>) {
    return Reflect.apply(origExecFileSync, this, patchSpawnLikeArgs(file, args));
  };
  const wrappedFork = function (this: unknown, modulePath: unknown, ...args: Array<unknown>) {
    return Reflect.apply(origFork, this, patchSpawnLikeArgs(modulePath, args, true));
  };

  if (origExecPromisify !== undefined) {
    Object.defineProperty(wrappedExec, NodeUtil.promisify.custom, {
      value(this: unknown, command: unknown, ...args: Array<unknown>) {
        return Reflect.apply(origExecPromisify, this, patchExecArgs(command, args));
      },
      configurable: true,
    });
  }
  if (origExecFilePromisify !== undefined) {
    Object.defineProperty(wrappedExecFile, NodeUtil.promisify.custom, {
      value(this: unknown, file: unknown, ...args: Array<unknown>) {
        return Reflect.apply(origExecFilePromisify, this, patchExecFileArgs(file, args));
      },
      configurable: true,
    });
  }

  target.spawn = wrappedSpawn as typeof target.spawn;
  target.spawnSync = wrappedSpawnSync as typeof target.spawnSync;
  target.exec = wrappedExec as typeof target.exec;
  target.execSync = wrappedExecSync as typeof target.execSync;
  target.execFile = wrappedExecFile as typeof target.execFile;
  target.execFileSync = wrappedExecFileSync as typeof target.execFileSync;
  target.fork = wrappedFork as typeof target.fork;

  if (target === NodeChildProcess) {
    NodeModule.syncBuiltinESMExports();
  }
}
