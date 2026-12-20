import type { PermissionBrokerRequest, PermissionBrokerResult } from "@zcode/contracts";
import { OFFICIAL_CUA_PERMISSION_RULE_TOOL_NAME } from "@zcode/shared";
import type { KeyEvent } from "@mbears/opentui-core";
import type React from "react";
import type { ApprovalDecision, ApprovalPrompt } from "./app-model.js";
import { approvalDecisions } from "./app-model.js";
import { clampIndex } from "./app-input.js";
import { handleQuestionKey, questionStateScrolledTo } from "./app-question-state.js";
import { asRecord, stringField } from "./state.js";
// Local patch (approval-window): the keys that move the window of the request.
import { scrolledOffset } from "./app-approval-window.js";

const COMMAND_INPUT_FIELD = "command";
const DESCRIPTION_INPUT_FIELD = "description";

// Local patch (approval-scrollbar): the thumb and the wheel of the panel move the window of the
// request, or of the question, that the panel shows - the first of the queue.
export function scrollShownApprovalBody(
  setApprovalQueue: React.Dispatch<React.SetStateAction<ApprovalPrompt[]>>,
  offset: number,
): void {
  setApprovalQueue((current) => withShownBodyScroll(current, offset));
}

/**
 * Local patch (approval-scrollbar): a turn of the wheel over the panel moves that window by
 * `lines`, from where the window is. The turn is counted in the update of the queue, where the
 * state is the latest: turns that come before the panel is drawn again are not lost.
 */
export function turnShownApprovalBody(
  setApprovalQueue: React.Dispatch<React.SetStateAction<ApprovalPrompt[]>>,
  lines: number,
): void {
  setApprovalQueue((current) => {
    const [first] = current;
    const window = (first?.questionState ?? first)?.window;
    if (!first || !window) return current;
    const shown = first.questionState ?? first;
    const last = window.total - window.rows;
    const offset = Math.max(0, Math.min(last, (shown.bodyScroll ?? window.offset) + lines));
    return withShownBodyScroll(current, offset);
  });
}

/** The queue with the window of its first request, or question, moved to the given first line. */
function withShownBodyScroll(current: ApprovalPrompt[], offset: number): ApprovalPrompt[] {
  const [first, ...rest] = current;
  if (!first) return current;
  if (!first.questionState) return [{ ...first, bodyScroll: offset }, ...rest];
  return [
    { ...first, questionState: questionStateScrolledTo(first.questionState, offset) },
    ...rest,
  ];
}

export function decisionsForApproval(request: PermissionBrokerRequest): ApprovalDecision[] {
  return request.approvalMode === "user-once" ? ["allow_once", "deny"] : approvalDecisions;
}

export function handleApprovalKey(
  key: KeyEvent,
  approval: ApprovalPrompt,
  setApprovalQueue: React.Dispatch<React.SetStateAction<ApprovalPrompt[]>>,
  setStatus: (status: string) => void,
): void {
  if (approval.questionState) {
    handleQuestionKey(key, approval, setApprovalQueue, setStatus);
    return;
  }

  // Local patch (approval-window): the body of the request scrolls under the decisions,
  // which keep Up and Down for themselves.
  const scrolled = scrolledOffset(key, approval.window);
  if (scrolled !== undefined) {
    setApprovalQueue((current) => {
      const [first, ...rest] = current;
      return first === approval ? [{ ...first, bodyScroll: scrolled }, ...rest] : current;
    });
    return;
  }

  if (key.name === "up" || key.name === "down") {
    const decisions = decisionsForApproval(approval.request);
    const delta = key.name === "up" ? -1 : 1;
    setApprovalQueue((current) => {
      const [first, ...rest] = current;
      if (!first) return current;
      const selectedIndex = decisions.indexOf(first.selectedDecision);
      return [
        {
          ...first,
          selectedDecision:
            decisions[clampIndex(selectedIndex + delta, decisions.length)] ?? "deny",
        },
        ...rest,
      ];
    });
    return;
  }

  if (key.name === "return") {
    resolveApproval(approval, approval.selectedDecision, setApprovalQueue, setStatus);
    return;
  }

  if (key.name === "escape") {
    resolveApproval(approval, "deny", setApprovalQueue, setStatus);
  }
}

export function approvalDecisionLabel(
  decision: ApprovalDecision,
  request?: PermissionBrokerRequest,
): string {
  if (decision === "allow_once") return "Allow once";
  if (decision === "allow_project") {
    return request && isOfficialCuaProjectApproval(request)
      ? "Always allow Computer Use in this project"
      : "Always allow in this project";
  }
  return "Deny";
}

export function isOfficialCuaProjectApproval(request: PermissionBrokerRequest): boolean {
  return permissionUpdatesForApproval(request).some(
    (update) =>
      update.type === "addRules" &&
      update.behavior === "allow" &&
      update.rules.some((rule) => rule.toolName === OFFICIAL_CUA_PERMISSION_RULE_TOOL_NAME),
  );
}

export function approvalRequestDescription(request: PermissionBrokerRequest): string {
  return stringField(asRecord(request.input), DESCRIPTION_INPUT_FIELD) ?? request.reason;
}

export function previewPermissionInput(input: unknown): string {
  const command = stringField(asRecord(input), COMMAND_INPUT_FIELD);
  if (command) return command;
  if (typeof input === "string") return input;
  try {
    return JSON.stringify(input);
  } catch {
    return String(input);
  }
}

export function approvalPermissionScopes(
  request: PermissionBrokerRequest,
): Array<{ kind: "exact" | "prefix"; text: string }> {
  const scopes: Array<{ kind: "exact" | "prefix"; text: string }> = [];
  for (const update of permissionUpdatesForApproval(request)) {
    if (update.type !== "addRules" || update.behavior !== "allow") continue;
    for (const rule of update.rules) {
      if (rule.toolName.toLowerCase() !== "bash") continue;
      const content = rule.ruleContent?.trim();
      if (!content) continue;
      scopes.push(
        content.endsWith(":*")
          ? { kind: "prefix", text: `${content.slice(0, -2)} …` }
          : { kind: "exact", text: content },
      );
    }
  }
  return scopes.slice(0, 5);
}

function resolveApproval(
  approval: ApprovalPrompt,
  decision: ApprovalDecision,
  setApprovalQueue: React.Dispatch<React.SetStateAction<ApprovalPrompt[]>>,
  setStatus: (status: string) => void,
): void {
  approval.cleanup();
  approval.resolve(createApprovalResult(approval.request, decision));
  setApprovalQueue((current) => current.filter((item) => item !== approval));
  setStatus(`Permission ${approvalStatusLabel(decision)} for ${approval.request.toolName}.`);
}

export function createApprovalResult(
  request: PermissionBrokerRequest,
  decision: ApprovalDecision,
): PermissionBrokerResult {
  if (
    decision === "deny" ||
    (decision === "allow_project" && request.approvalMode === "user-once")
  ) {
    return {
      decision: "deny",
      reason: "Denied in TUI",
      resolvedAt: new Date(),
    };
  }

  return {
    decision: "allow",
    permissionUpdates:
      decision === "allow_project" ? permissionUpdatesForApproval(request) : undefined,
    reason: decision === "allow_project" ? "Approved for this project in TUI" : "Approved in TUI",
    resolvedAt: new Date(),
  };
}

function permissionUpdatesForApproval(request: PermissionBrokerRequest) {
  if (request.suggestedPermissionUpdates?.length) return request.suggestedPermissionUpdates;
  const permissionRuleContent = ruleContentFromApprovalInput(request.input);
  return [
    {
      behavior: "allow" as const,
      rules: [
        {
          toolName: request.toolName,
          ...(permissionRuleContent ? { ruleContent: permissionRuleContent } : {}),
        },
      ],
      type: "addRules" as const,
    },
  ];
}

function approvalStatusLabel(decision: ApprovalDecision): string {
  if (decision === "deny") return "denied";
  return decision === "allow_project" ? "approved for this project" : "approved";
}

function ruleContentFromApprovalInput(input: unknown): string | undefined {
  if (typeof input === "string") return input;
  const record = asRecord(input);
  for (const key of [COMMAND_INPUT_FIELD, "url", "file_path", "path", "pattern"]) {
    const value = stringField(record, key);
    if (value) return value;
  }
  return undefined;
}
