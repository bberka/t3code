import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";

export const ELEVATED_TASK_FOLDER = "\\T3Elevated\\";

const ElevatedRunTool = Tool.make("t3_elevated_run", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ChildProcessSpawner.ChildProcessSpawner,
  ],
  description:
    "Windows only. Run an administrator action the user registered ahead of time as a scheduled task in the T3Elevated folder. The user is asked to approve each run in T3 Code. Omit `task` to list the registered tasks. Use only when an action needs admin rights, such as stopping an elevated service, and say why in `reason`.",
  parameters: Schema.Struct({
    task: Schema.optionalKey(
      Schema.String.annotate({ description: "Registered task name. Omit to list them." }),
    ),
    reason: Schema.optionalKey(
      Schema.String.annotate({ description: "Shown to the user in the approval prompt." }),
    ),
  }),
  success: Schema.Struct({
    tasks: Schema.Array(Schema.String),
    ran: Schema.optionalKey(
      Schema.Struct({
        task: Schema.String,
        status: Schema.String,
        lastResult: Schema.String,
      }),
    ),
    note: Schema.optionalKey(Schema.String),
  }),
}).annotate(Tool.Destructive, true);

export const ElevatedToolkit = Toolkit.make(ElevatedRunTool);
