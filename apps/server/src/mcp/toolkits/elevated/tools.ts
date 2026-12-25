import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";

export const ELEVATED_TASK = "\\T3Elevated\\Run";

const ElevatedRunTool = Tool.make("t3_elevated_run", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ChildProcessSpawner.ChildProcessSpawner,
    FileSystem.FileSystem,
  ],
  description:
    "Windows only. Run a PowerShell script as administrator after the user reads it and approves it in T3 Code. Call it when a command failed with access denied or needs admin rights (services, HKLM, Program Files, elevated processes). Keep the script minimal. `reason` says why it is needed and is shown with the script.",
  parameters: Schema.Struct({
    script: Schema.String.annotate({
      description: "PowerShell script to run elevated. The user reads it before approving.",
    }),
    cwd: Schema.optionalKey(Schema.String.annotate({ description: "Working directory." })),
    reason: Schema.optionalKey(
      Schema.String.annotate({ description: "Why admin is needed. Shown with the script." }),
    ),
  }),
  success: Schema.Struct({
    exitCode: Schema.optionalKey(Schema.Number),
    output: Schema.optionalKey(Schema.String),
    note: Schema.optionalKey(Schema.String),
  }),
}).annotate(Tool.Destructive, true);

export const ElevatedToolkit = Toolkit.make(ElevatedRunTool);
