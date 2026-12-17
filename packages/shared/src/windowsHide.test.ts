import * as NodeUtil from "node:util";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  applyWindowsHideDefault,
  installWindowsHideDefault,
  isWindowsConsoleShellCommand,
} from "./windowsHide.ts";

describe("isWindowsConsoleShellCommand", () => {
  it("recognizes shell options and Windows console shells/shims", () => {
    expect(isWindowsConsoleShellCommand("git", { shell: true })).toBe(true);
    expect(isWindowsConsoleShellCommand("git", { shell: "cmd.exe" })).toBe(true);
    expect(isWindowsConsoleShellCommand("C:\\Windows\\System32\\cmd.exe")).toBe(true);
    expect(isWindowsConsoleShellCommand('"C:\\Windows\\System32\\cmd.exe"')).toBe(true);
    expect(isWindowsConsoleShellCommand("powershell.exe")).toBe(true);
    expect(isWindowsConsoleShellCommand("pwsh")).toBe(true);
    expect(isWindowsConsoleShellCommand("C:\\Tools\\code.cmd")).toBe(true);
    expect(isWindowsConsoleShellCommand("C:\\Tools\\idea.bat")).toBe(true);
  });

  it("does not misclassify direct GUI executables", () => {
    expect(isWindowsConsoleShellCommand("C:\\Windows\\explorer.exe")).toBe(false);
    expect(isWindowsConsoleShellCommand("C:\\Program Files\\IDE\\idea64.exe")).toBe(false);
  });
});

describe("applyWindowsHideDefault", () => {
  it("sets windowsHide: true when triggered without a console window", () => {
    expect(applyWindowsHideDefault("git", undefined, { hasConsole: false })).toEqual({
      windowsHide: true,
    });
    expect(applyWindowsHideDefault("git", { stdio: "inherit" }, { hasConsole: false })).toEqual({
      stdio: "inherit",
      windowsHide: true,
    });
    expect(
      applyWindowsHideDefault("worker.js", undefined, {
        hasConsole: false,
        defaultInheritsStdio: true,
      }),
    ).toEqual({
      windowsHide: true,
    });
  });

  it("preserves console inheritance when an interactive parent console is attached", () => {
    expect(applyWindowsHideDefault("claude", { stdio: "inherit" }, { hasConsole: true })).toEqual({
      stdio: "inherit",
    });
    expect(
      applyWindowsHideDefault("claude", { stdio: [0, "inherit", "inherit"] }, { hasConsole: true }),
    ).toEqual({
      stdio: [0, "inherit", "inherit"],
    });
    expect(
      applyWindowsHideDefault("worker.js", undefined, {
        hasConsole: true,
        defaultInheritsStdio: true,
      }),
    ).toEqual({});
    expect(
      applyWindowsHideDefault(
        "worker.js",
        { silent: true },
        { hasConsole: true, defaultInheritsStdio: true },
      ),
    ).toEqual({
      silent: true,
      windowsHide: true,
    });
  });

  it("hides piped spawns even when the parent has a console", () => {
    expect(applyWindowsHideDefault("git", { stdio: "pipe" }, { hasConsole: true })).toEqual({
      stdio: "pipe",
      windowsHide: true,
    });
    expect(applyWindowsHideDefault("git", undefined, { hasConsole: true })).toEqual({
      windowsHide: true,
    });
  });

  it("hides detached console shells/shims but leaves detached GUI apps visible", () => {
    expect(
      applyWindowsHideDefault("code", { detached: true, shell: true }, { hasConsole: false }),
    ).toEqual({
      detached: true,
      shell: true,
      windowsHide: true,
    });
    expect(
      applyWindowsHideDefault(
        "C:\\Windows\\System32\\cmd.exe",
        { detached: true },
        { hasConsole: false },
      ),
    ).toEqual({
      detached: true,
      windowsHide: true,
    });
    expect(
      applyWindowsHideDefault(
        "C:\\Windows\\explorer.exe",
        { detached: true },
        { hasConsole: false },
      ),
    ).toEqual({
      detached: true,
    });
  });

  it("respects an explicit windowsHide preference", () => {
    expect(
      applyWindowsHideDefault("cmd.exe", { windowsHide: false }, { hasConsole: false }),
    ).toEqual({
      windowsHide: false,
    });
  });
});

describe("installWindowsHideDefault", () => {
  const makeFakeChildProcess = () => {
    const exec = vi.fn();
    const execCustom = vi.fn();
    Object.defineProperty(exec, NodeUtil.promisify.custom, {
      value: execCustom,
      configurable: true,
    });
    const execFile = vi.fn();
    const execFileCustom = vi.fn();
    Object.defineProperty(execFile, NodeUtil.promisify.custom, {
      value: execFileCustom,
      configurable: true,
    });
    return {
      module: {
        spawn: vi.fn(),
        spawnSync: vi.fn(),
        exec,
        execSync: vi.fn(),
        execFile,
        execFileSync: vi.fn(),
        fork: vi.fn(),
      },
      spies: {
        execCustom,
        execFileCustom,
      },
    };
  };

  it("is a no-op on non-Windows platforms", () => {
    const { module } = makeFakeChildProcess();
    const origSpawn = module.spawn;
    installWindowsHideDefault("linux", module as never);
    expect(module.spawn).toBe(origSpawn);
  });

  it("patches all child_process entrypoints and preserves util.promisify.custom", () => {
    const { module, spies } = makeFakeChildProcess();
    const origSpawn = module.spawn;
    const origSpawnSync = module.spawnSync;
    const origExec = module.exec;
    const origExecSync = module.execSync;
    const origExecFile = module.execFile;
    const origExecFileSync = module.execFileSync;
    const origFork = module.fork;

    installWindowsHideDefault("win32", module as never);
    installWindowsHideDefault("win32", module as never);

    module.spawn("git", ["status"]);
    expect(origSpawn).toHaveBeenCalledWith("git", ["status"], { windowsHide: true });

    module.spawnSync("git", { cwd: "C:\\repo" });
    expect(origSpawnSync).toHaveBeenCalledWith("git", { cwd: "C:\\repo", windowsHide: true });

    const cb = () => {};
    module.exec("echo hi", cb);
    expect(origExec).toHaveBeenCalledWith("echo hi", { windowsHide: true }, cb);

    module.execSync("echo hi", { encoding: "utf8" });
    expect(origExecSync).toHaveBeenCalledWith("echo hi", {
      encoding: "utf8",
      windowsHide: true,
    });

    module.execFile("git", ["status"], cb);
    expect(origExecFile).toHaveBeenCalledWith("git", ["status"], { windowsHide: true }, cb);

    module.execFileSync("git", ["status"]);
    expect(origExecFileSync).toHaveBeenCalledWith("git", ["status"], { windowsHide: true });

    module.fork("worker.js", ["--flag"], { silent: true });
    expect(origFork).toHaveBeenCalledWith("worker.js", ["--flag"], {
      silent: true,
      windowsHide: true,
    });

    const execAsync = NodeUtil.promisify(module.exec);
    void execAsync("echo hi");
    expect(spies.execCustom).toHaveBeenCalledWith("echo hi", { windowsHide: true });

    const execFileAsync = NodeUtil.promisify(module.execFile);
    void execFileAsync("git", ["status"]);
    expect(spies.execFileCustom).toHaveBeenCalledWith("git", ["status"], { windowsHide: true });
  });
});
