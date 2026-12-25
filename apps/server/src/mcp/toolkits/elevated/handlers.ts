import { CommandId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { windowsSystem32Path } from "@t3tools/shared/windowsSystem";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import { ELEVATED_TASK, ElevatedToolkit } from "./tools.ts";

const WAIT_SECONDS = 120;
const APPROVAL_TIMEOUT_SECONDS = 120;
const APPROVAL_POLL_MS = 250;
const MAX_OUTPUT = 8_000;
const SETUP_HINT =
  "Run scripts/windows/register-elevated-task.ps1 once in an elevated PowerShell to enable it.";

const ElevatedRequest = Schema.fromJsonString(
  Schema.Struct({ id: Schema.String, command: Schema.String, cwd: Schema.String }),
);
const ElevatedResult = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.String,
    exitCode: Schema.Number,
    output: Schema.NullOr(Schema.String),
  }),
);
const encodeRequest = Schema.encodeEffect(ElevatedRequest);
const decodeResult = Schema.decodeUnknownEffect(ElevatedResult);

const failure = (code: "invalid_request" | "capability_denied", message: string) =>
  new OrchestratorMcpFailure({ code, message });

const askThreadApproval = Effect.fn("elevated.askThreadApproval")(function* (message: string) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread === undefined) return undefined;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const threadId = scope.thread.threadId;
  const initial = yield* threadManagement
    .getThreadRecords(threadId, ["runs"])
    .pipe(Effect.orElseSucceed(() => undefined));
  const run = initial === undefined ? undefined : ThreadManagementService.latestActiveRun(initial);
  if (run === undefined || run.rootNodeId === null) return undefined;

  const runId = run.id;
  const nodeId = run.rootNodeId;
  const stamp = String(yield* Clock.currentTimeNanos);
  const requestId = RuntimeRequestId.make(`mcp-elevated:${stamp}`);

  const record = (approvalStatus: "pending" | "cancelled") =>
    threadManagement.dispatch({
      type: "mcp_approval.record",
      commandId: CommandId.make(`mcp-elevated:${stamp}:${approvalStatus}`),
      threadId,
      runId,
      nodeId,
      requestId,
      prompt: message,
      appName: "T3 Code",
      approvalStatus,
    });

  const closeCard = record("cancelled").pipe(Effect.ignore);

  const answered = yield* Effect.acquireUseRelease(
    record("pending").pipe(
      Effect.mapError((error) =>
        failure("invalid_request", `Could not show elevation approval prompt: ${error.message}`),
      ),
    ),
    () =>
      Effect.gen(function* () {
        while (true) {
          const projection = yield* threadManagement
            .getThreadRecords(threadId, ["runs", "runtimeRequests"])
            .pipe(Effect.orElseSucceed(() => undefined));
          if (projection === undefined) return "declined" as const;
          const request = projection.runtimeRequests.find((item) => item.id === requestId);
          if (request !== undefined && request.status !== "pending") {
            if (
              request.status === "resolved" &&
              (request.decision === "accept" ||
                request.decision === "acceptForSession" ||
                request.decision === "acceptAlways")
            ) {
              return "accepted" as const;
            }
            return "declined" as const;
          }
          const currentRun = projection.runs.find((candidate) => candidate.id === runId);
          if (
            currentRun === undefined ||
            ThreadManagementService.isTerminalRunStatus(currentRun.status) ||
            currentRun.rootNodeId !== nodeId
          ) {
            yield* closeCard;
            return "declined" as const;
          }
          yield* Effect.sleep(Duration.millis(APPROVAL_POLL_MS));
        }
      }).pipe(Effect.timeoutOption(Duration.seconds(APPROVAL_TIMEOUT_SECONDS))),
    (_, exit) => (Exit.isSuccess(exit) && Option.isSome(exit.value) ? Effect.void : closeCard),
  );

  return Option.isSome(answered) ? answered.value : ("declined" as const);
});

export const layer = McpToolAccess.toLayer(ElevatedToolkit, {
  t3_elevated_run: McpToolAccess.writesWithCapability(({ script, cwd, reason }) =>
    Effect.gen(function* () {
      if ((yield* HostProcess.Platform) !== "win32") {
        return yield* failure("invalid_request", "t3_elevated_run is only available on Windows.");
      }
      const fs = yield* FileSystem.FileSystem;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const systemRoot = yield* Config.String("SystemRoot").pipe(
        Config.withDefault(String.raw`C:\Windows`),
        Effect.orDie,
      );
      const localAppData = yield* Config.String("LOCALAPPDATA").pipe(
        Config.withDefault(""),
        Effect.orDie,
      );
      const schtasks = windowsSystem32Path({ SystemRoot: systemRoot }, "schtasks.exe");
      const run = (args: ReadonlyArray<string>) =>
        spawner
          .string(ChildProcess.make(schtasks, args, { stdin: "ignore" }), { includeStderr: true })
          .pipe(Effect.orElseSucceed(() => ""));

      const dir = `${localAppData}\\T3Elevated`;
      const registered = yield* run(["/Query", "/TN", ELEVATED_TASK]);
      if (localAppData === "" || !registered.includes("T3Elevated")) {
        return yield* failure("invalid_request", `Elevation is not set up. ${SETUP_HINT}`);
      }

      const message = [
        "Run this script as administrator?",
        ...(reason ? ["", `Reason: ${reason}`] : []),
        ...(cwd ? ["", `Folder: ${cwd}`] : []),
        "",
        "```powershell",
        script,
        "```",
      ].join("\n");

      const directAnswer = yield* askThreadApproval(message);
      const answer =
        directAnswer ??
        (yield* McpClientInput.askApproval({
          key: "elevated-run",
          state: `elevated-run ${cwd ?? ""}\n${script}`,
          message,
        }));
      if (answer === "asked") return { note: "Waiting for the user to approve." };
      if (answer !== "accepted") {
        return yield* failure(
          "capability_denied",
          answer === "declined"
            ? "The user declined to run it as administrator."
            : answer === "unavailable"
              ? "This client cannot ask the user, so nothing was run."
              : "T3 Code has no approval from the user for this run.",
        );
      }

      const unavailable = (cause: { readonly message: string }) =>
        failure("invalid_request", `Elevated run failed: ${cause.message}`);
      const id = String(yield* Clock.currentTimeNanos);
      const resultPath = `${dir}\\result.json`;
      yield* fs.makeDirectory(dir, { recursive: true }).pipe(Effect.ignore);
      yield* fs.remove(resultPath, { force: true }).pipe(Effect.ignore);
      const request = yield* encodeRequest({ id, command: script, cwd: cwd ?? "" }).pipe(
        Effect.mapError(unavailable),
      );
      yield* fs.writeFileString(`${dir}\\request.json`, request).pipe(Effect.mapError(unavailable));
      const started = yield* run(["/Run", "/TN", ELEVATED_TASK]);
      if (!/SUCCESS/iu.test(started)) {
        return yield* failure(
          "invalid_request",
          `Could not start the elevated task: ${started.trim()}`,
        );
      }

      for (let attempt = 0; attempt < WAIT_SECONDS; attempt++) {
        yield* Effect.sleep(Duration.seconds(1));
        const text = yield* fs.readFileString(resultPath).pipe(Effect.orElseSucceed(() => ""));
        // PowerShell's Set-Content -Encoding utf8 may start the file with a BOM.
        const result = yield* decodeResult(text.replace(/^\uFEFF/u, "")).pipe(
          Effect.orElseSucceed(() => undefined),
        );
        if (result === undefined || result.id !== id) continue;
        const body = result.output ?? "";
        return {
          exitCode: result.exitCode,
          output: body.length > MAX_OUTPUT ? `...${body.slice(-MAX_OUTPUT)}` : body,
        };
      }
      return { note: `Still running after ${WAIT_SECONDS}s. Its result lands in ${resultPath}.` };
    }),
  ),
});
