import React from "react";
import type { ApprovalPrompt } from "./app-model.js";
import { palette } from "./app-model.js";
import { decisionsForApproval } from "./app-approval.js";
import {
  approvalDecisionLabel,
  isOfficialCuaProjectApproval,
  approvalPermissionScopes,
  approvalRequestDescription,
  previewPermissionInput,
} from "./app-approval.js";
import { truncateDisplay, wordWrappedLineCount } from "./app-terminal-width.js";
// Local patch (approval-window): the request is a window under decisions that stay in place.
import {
  approvalScrollbarTop,
  fitBodyWindow,
  queueLabel,
  windowPositionLabel,
  type WindowPiece,
} from "./app-approval-window.js";
// Local patch (approval-scrollbar): the thumb of the window in the padding of the panel, and the wheel.
import { PanelScrollbar, panelWheel } from "./app-approval-scrollbar.js";
import { QuestionPanel } from "./app-question-panel.js";

const h = React.createElement as (
  type: React.ElementType | string,
  props?: Record<string, unknown> | null,
  ...children: React.ReactNode[]
) => React.ReactElement;

const APPROVAL_FALLBACK_CONTENT_WIDTH = 80;
const APPROVAL_MIN_CONTENT_WIDTH = 8;
const APPROVAL_PREVIEW_MAX_CELLS = 120;

/**
 * 审批区：请求不属于当前主会话时（例如 CreateSession 建的后台会话），在面板上方标明来源。
 * 主会话的子代理和 workflow actor 已把 sessionId 改写为主会话，不标注；B 的子代理标注为 B。
 * Local patch (approval-window): the panel is no taller than the rows it may take, and
 * its title says where the request is in the queue.
 */
export function ApprovalArea({
  approval,
  contentWidth,
  copy,
  mainSessionId,
  maxRows,
  onScrollBody,
  onTurnBody,
  queueLength,
}: {
  approval: ApprovalPrompt;
  contentWidth?: number;
  copy: ReturnType<typeof import("@zcode/i18n").getZCodeCopy>["tui"];
  mainSessionId?: string;
  /** The rows the panel may take; undefined leaves it as tall as its rows. */
  maxRows?: number;
  // Local patch (approval-scrollbar): moves the window of the body to a line, for the thumb, and
  // by a number of lines, for the wheel.
  onScrollBody?: (offset: number) => void;
  onTurnBody?: (lines: number) => void;
  /** The requests waiting in the queue; the first of them is the one shown. */
  queueLength?: number;
}): React.ReactElement {
  const originSessionId = approvalOriginSessionId(approval.request.sessionId, mainSessionId);
  return h(
    React.Fragment,
    null,
    originSessionId
      ? h(
          "text",
          { style: { fg: palette.accent, height: 1, width: "100%" } },
          truncateDisplay(
            copy.approval.fromSession(originSessionId),
            normalizeApprovalContentWidth(contentWidth),
          ),
        )
      : null,
    h(ApprovalPanel, {
      approval,
      contentWidth,
      maxRows: originSessionId && maxRows !== undefined ? maxRows - 1 : maxRows,
      onScrollBody,
      onTurnBody,
      queueLength,
    }),
  );
}

/** 主会话未知时不猜测来源；只有确定不同才标注。 */
export function approvalOriginSessionId(
  requestSessionId: string,
  mainSessionId: string | undefined,
): string | undefined {
  return mainSessionId && requestSessionId !== mainSessionId ? requestSessionId : undefined;
}

export function ApprovalPanel({
  approval,
  contentWidth,
  maxRows,
  onScrollBody,
  onTurnBody,
  queueLength,
}: {
  approval: ApprovalPrompt;
  contentWidth?: number;
  maxRows?: number;
  // Local patch (approval-scrollbar): see ApprovalArea.
  onScrollBody?: (offset: number) => void;
  onTurnBody?: (lines: number) => void;
  queueLength?: number;
}): React.ReactElement {
  if (approval.questionState) {
    // Local patch (question-panel-height): the question panel measures its rows.
    // Local patch (question-panel-wheel): the question gets the wheel and the thumb from here, as
    // the request below does. They were not passed: in a window the thumb of a tall question was
    // drawn, but a turn of the wheel over the question moved nothing, nor did a drag of the thumb.
    return h(QuestionPanel, {
      contentWidth,
      maxRows,
      onScrollBody,
      onTurnBody,
      queueLength,
      state: approval.questionState,
    });
  }

  const rowContentWidth = normalizeApprovalContentWidth(contentWidth);
  const rows = approvalRows(approval, rowContentWidth);
  // Local patch (approval-window): the request scrolls under the decisions and the hint,
  // which stay in place however long it is. The window it shows is left on the prompt
  // for the keys.
  const fitted = fitBodyWindow({
    body: rows.body,
    contentWidth: rowContentWidth,
    maxRows,
    offset: approval.bodyScroll,
    pinned: rows.pinned,
  });
  if (fitted.window) approval.window = fitted.window;
  else delete approval.window;
  const pieces = fitted.window
    ? [
        {
          fg: palette.muted,
          height: 1,
          key: "position",
          text: truncateDisplay(
            `${windowPositionLabel(fitted.window)}. PgUp/PgDn scroll, Ctrl+Home/Ctrl+End to the start and the end`,
            rowContentWidth,
          ),
        },
        ...fitted.pieces,
      ]
    : fitted.pieces;

  return h(
    "box",
    {
      title: `Approval required: ${approval.request.toolName}${queueLabel(queueLength)}`,
      // Local patch (approval-scrollbar): a turn of the wheel over the panel moves the window.
      ...(fitted.window ? { onMouseScroll: panelWheel(fitted.window, onTurnBody) } : {}),
      style: {
        backgroundColor: palette.panel,
        border: true,
        borderColor: palette.warning,
        flexDirection: "column",
        height: fitted.height,
        marginBottom: 1,
        padding: 1,
        width: "100%",
      },
    },
    ...[...pieces, ...rows.pinned].map(panelRow),
    // Local patch (approval-scrollbar): the thumb of the window, beside its rows, in the right
    // padding of the panel. The request has its line over the window above them.
    fitted.window
      ? h(PanelScrollbar, {
          key: "approval-scrollbar",
          onScroll: onScrollBody,
          thumbColor: () => palette.muted,
          top: approvalScrollbarTop(true),
          window: fitted.window,
        })
      : null,
  );
}

// Local patch (approval-window): every row keeps the height of its wrapped lines, so that
// a panel shorter than its rows has them cut by the edge of the screen, not laid on each other.
function panelRow(row: WindowPiece): React.ReactElement {
  return h(
    "text",
    {
      key: row.key,
      style: { fg: row.fg, flexShrink: 0, height: row.height, width: "100%", wrapMode: "word" },
    },
    row.text,
  );
}

type ApprovalRows = { body: WindowPiece[]; pinned: WindowPiece[] };
/** The request scrolls; the decisions and the hint under them stay in place. */
function approvalRows(approval: ApprovalPrompt, contentWidth: number): ApprovalRows {
  const body: WindowPiece[] = [
    approvalTextRow(
      "reason",
      approvalRequestDescription(approval.request),
      palette.warning,
      contentWidth,
    ),
    approvalTextRow(
      "input",
      truncateDisplay(previewPermissionInput(approval.request.input), APPROVAL_PREVIEW_MAX_CELLS),
      palette.muted,
      contentWidth,
    ),
  ];

  for (const [index, scope] of approvalPermissionScopes(approval.request).entries()) {
    body.push(
      approvalTextRow(
        `scope-${index}`,
        `${scope.kind === "prefix" ? "Command prefix" : "Exact command only"}: ${scope.text}`,
        palette.muted,
        contentWidth,
      ),
    );
  }

  if (isOfficialCuaProjectApproval(approval.request)) {
    body.push(
      approvalTextRow(
        "computer-use-scope",
        "Do not ask again for official Computer Use actions in this project",
        palette.muted,
        contentWidth,
      ),
    );
  }

  const pinned: WindowPiece[] = [];
  for (const decision of decisionsForApproval(approval.request)) {
    pinned.push(
      approvalTextRow(
        decision,
        `${approval.selectedDecision === decision ? ">" : " "} ${approvalDecisionLabel(decision, approval.request)}`,
        approval.selectedDecision === decision ? palette.accent : palette.text,
        contentWidth,
      ),
    );
  }

  pinned.push(
    approvalTextRow(
      "help",
      "Up/Down choose, Enter confirms, Esc denies",
      palette.muted,
      contentWidth,
    ),
  );
  return { body, pinned };
}

function approvalTextRow(
  key: string,
  text: string,
  fg: string,
  contentWidth: number,
): WindowPiece {
  return {
    fg,
    height: wordWrappedLineCount(text, contentWidth),
    key,
    text,
  };
}

function normalizeApprovalContentWidth(contentWidth: number | undefined): number {
  if (contentWidth === undefined || !Number.isFinite(contentWidth)) {
    return APPROVAL_FALLBACK_CONTENT_WIDTH;
  }
  return Math.max(APPROVAL_MIN_CONTENT_WIDTH, Math.floor(contentWidth));
}
