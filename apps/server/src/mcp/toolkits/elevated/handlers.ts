import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { windowsSystem32Path } from "@t3tools/shared/windowsSystem";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as McpClientInput from "../../McpClientInput.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ELEVATED_TASK_FOLDER, ElevatedToolkit } from "./tools.ts";

const TASK_NAME = /^[A-Za-z0-9._-]{1,64}$/u;
const RUN_WAIT_ATTEMPTS = 60;

const failure = (code: "invalid_request" | "capability_denied", message: string) =>
  new OrchestratorMcpFailure({ code, message });

export const layer = McpToolAccess.toLayer(ElevatedToolkit, {
  t3_elevated_run: McpToolAccess.writesWithCapability(({ task, reason }) =>
    Effect.gen(function* () {
      if ((yield* HostProcess.Platform) !== "win32") {
        return yield* failure("invalid_request", "t3_elevated_run is only available on Windows.");
      }
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const schtasks = windowsSystem32Path(process.env, "schtasks.exe");
      const run = (args: ReadonlyArray<string>) =>
        spawner
          .string(ChildProcess.make(schtasks, args, { stdin: "ignore" }), { includeStderr: true })
          .pipe(Effect.orElseSucceed(() => ""));

      // `/FO CSV /NH` prints one `"\Folder\Name","next run","status"` row per task.
      const listed = yield* run(["/Query", "/FO", "CSV", "/NH"]);
      const tasks = listed
        .split(/\r?\n/u)
        .map((line) => /^"([^"]+)"/u.exec(line)?.[1] ?? "")
        .filter((name) => name.toLowerCase().startsWith(ELEVATED_TASK_FOLDER.toLowerCase()))
        .map((name) => name.slice(ELEVATED_TASK_FOLDER.length));

      if (task === undefined) {
        return {
          tasks,
          note:
            tasks.length === 0
              ? "No tasks registered. The user registers one with scripts/windows/register-elevated-task.ps1."
              : "Call again with `task` to run one.",
        };
      }
      if (!TASK_NAME.test(task) || !tasks.includes(task)) {
        return yield* failure(
          "invalid_request",
          `No registered elevated task "${task}". Registered: ${tasks.join(", ") || "none"}.`,
        );
      }

      const answer = yield* McpClientInput.askApproval({
        key: "elevated-run",
        state: `elevated-run ${task}`,
        message: `Run "${task}" as administrator?${reason ? `\n\n${reason}` : ""}`,
      });
      if (answer === "asked") return { tasks, note: "Waiting for the user to approve." };
      if (answer !== "accepted") {
        return yield* failure(
          "capability_denied",
          answer === "declined"
            ? "The user declined to run it as administrator."
            : "T3 Code has no approval from the user for this run.",
        );
      }

      const name = `${ELEVATED_TASK_FOLDER}${task}`;
      const started = yield* run(["/Run", "/TN", name]);
      if (!/SUCCESS/iu.test(started)) {
        return yield* failure("invalid_request", `Could not start "${task}": ${started.trim()}`);
      }
      const field = (text: string, label: string) =>
        new RegExp(`^${label}:[ \t]*(.*)$`, "imu").exec(text)?.[1]?.trim() ?? "";
      let info = "";
      for (let attempt = 0; attempt < RUN_WAIT_ATTEMPTS; attempt++) {
        yield* Effect.sleep(Duration.seconds(1));
        info = yield* run(["/Query", "/TN", name, "/FO", "LIST", "/V"]);
        if (field(info, "Status") !== "Running") break;
      }
      return {
        tasks,
        ran: {
          task,
          status: field(info, "Status"),
          lastResult: field(info, "Last Result"),
        },
      };
    }),
  ),
});
