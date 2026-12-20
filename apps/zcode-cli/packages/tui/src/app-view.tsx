import type { ModelUsageSummary, TodoItem, TurnId } from "@zcode/contracts";
import { useTerminalDimensions } from "@mbears/opentui-react";
import React from "react";
import type { AccountQuotaUsage } from "./app-account-quota.js";
import { ApprovalArea } from "./app-approval-panel.js";
// Local patch (approval-window): the rows the panel of an approval may take.
import { approvalPanelMaxRows } from "./app-approval-window.js";
import {
  actionPanelContentWidthForTerminal,
  AppShell,
  LoginRequiredPanel,
  SlashSuggestionPanel,
} from "./app-components.js";
import type { SelectionCopyOptions } from "./app-copy.js";
import { SelectionPanel } from "./app-selection-panel.js";
import { ContentPane } from "./app-transcript-components.js";
import { FileMentionPanel } from "./app-file-mention-panel.js";
import type { FileMentionState } from "./app-file-mentions.js";
import { EffortSuggestionPanel } from "./app-effort-suggestion-panel.js";
import { currentEditorRows, InputPane, type PromptInputEditor } from "./app-input-pane.js";
import { InputActiveStatus, type StatusNotice } from "./app-input-status.js";
import type { ProcessMemoryUsage } from "./app-process-memory.js";
// Local patch (terminal-queue-delete): the confirming state of the delete buttons.
import { useQueuedInputDelete } from "./app-queued-delete.js";
import {
  QueuedInputPanel,
  QUEUED_INPUT_WINDOW_MIN_ROWS,
  queuedInputListMaxRows,
  queuedInputReservedRows,
  useQueuedInputFold,
  useQueuedListTrim,
} from "./app-queued-inputs.js";
import { ModeSuggestionPanel } from "./app-mode-suggestion-panel.js";
import { ModelSuggestionPanel } from "./app-model-suggestion-panel.js";
import { useMcpSidebarStatus } from "./app-mcp-status.js";
import { Sidebar } from "./app-sidebar.js";
import { useSidebarFold } from "./app-sidebar-fold.js";
// Local patch (sidebar-mouse-resize): the handlers of the left edge.
import type { SidebarEdge } from "./app-sidebar-resize.js";
// Local patch (status-compact-confirm): the confirming state of the compact
// button of the status row.
import { useStatusCompactConfirm } from "./app-status-compact-confirm.js";
// Local patch (compact-while-running): whether a compaction of the session runs.
import { isCompactionRunning } from "./app-compact-timeline.js";
import {
  type SidebarLayout,
  type SidebarSectionId,
  type SidebarSectionExpansion,
} from "./app-sidebar-layout.js";
import type {
  ApprovalPrompt,
  CacheStats,
  ContextUsage,
  EffortCommandSelectionState,
  Message,
  ModifiedFileStat,
  ModeCommandSelectionState,
  ModelCommandSelectionState,
  NetworkRequest,
  QueuedInput,
  SelectionState,
  SlashSelectionState,
} from "./app-model.js";
import type { TuiEffortOption, TuiModeOption, TuiOptions, TuiWriteLayout } from "./types.js";
import type { TuiWorkflowCard } from "./app-workflow-mirror.js";
import type { SubagentItem } from "./app-subagents.js";
import { SubagentView } from "./app-subagent-view.js";
// Local patch (child-sessions-panel).
import type { SidebarViewsController } from "./app-session-children.js";
import { SessionView } from "./app-session-view.js";
import type { TuiChildSession } from "./types.js";
import { activeTuiTheme, type TuiThemeTokens } from "./theme/index.js";

const h = React.createElement as (
  type: React.ElementType | string,
  props?: Record<string, unknown> | null,
  ...children: React.ReactNode[]
) => React.ReactElement;

// Local patch (panel-memo): the same objects for as long as the view lives. A
// fresh empty list or a fresh function on every render of the view is a
// changed prop for a memoized component, and drew it for nothing.
const NO_QUEUED_INPUTS: QueuedInput[] = [];
const noDraftChange = () => {};
const noSubmit = () => {};

export function AppView(props: {
  // Local patch (child-sessions-panel): with the sessions the current session created.
  subagents?: SidebarViewsController;
  toggleSidebar?: () => boolean;
  activeTurnId?: TurnId;
  approvalQueue: ApprovalPrompt[];
  // Local patch (approval-scrollbar): moves the window of the request or the question the
  // panel shows, for its thumb and for the wheel over it.
  onScrollApprovalBody?: (offset: number) => void;
  onTurnApprovalBody?: (lines: number) => void;
  busy: boolean;
  cacheStats?: CacheStats;
  contextUsage: ContextUsage;
  copy: ReturnType<typeof import("@zcode/i18n").getZCodeCopy>["tui"];
  copyCurrentSelection: (options?: SelectionCopyOptions) => boolean;
  draft: string;
  editorRef: React.MutableRefObject<PromptInputEditor | null>;
  effortOptions: readonly TuiEffortOption[];
  effortSelection?: EffortCommandSelectionState;
  fileMention?: FileMentionState;
  inputCursorToEndVersion: number;
  lastError?: string;
  lastEvent: string;
  loginRequired: boolean;
  liveModelText: string;
  mode: string;
  modeOptions: readonly TuiModeOption[];
  modeSelection?: ModeCommandSelectionState;
  model: string;
  modifiedFiles: ModifiedFileStat[];
  // Local patch (model-effort-status-switcher): click-to-cycle handlers for
  // the model/effort segments in the status row next to the context badge.
  onStatusModelClick?: () => void;
  onStatusEffortClick?: () => void;
  // Local patch (status-compact-button): the operation of the compact button;
  // it runs once the click on the button is confirmed.
  onStatusCompactClick?: () => void;
  // Local patch (terminal-steer-send-now): the "send now" button of a row of the queue panel.
  onSendQueuedNow?: (pendingInputId: string) => void;
  // Local patch (terminal-queue-delete): the delete button of a row of the queue panel.
  onDeleteQueued?: (pendingInputId: string) => void;
  // Local patch (process-memory-indicator): the session's memory usage, the
  // notice a click on it shows, and that click handler.
  processMemory?: ProcessMemoryUsage;
  statusNotice?: StatusNotice;
  onStatusMemoryClick?: () => void;
  // Local patch (account-quota-indicator): the account quota shown in the
  // status row and the handler a click on it wakes.
  accountQuota?: AccountQuotaUsage;
  onStatusQuotaClick?: () => void;
  // Local patch (adddir-command): click handlers for the composer folder
  // badge — "➕" opens the native folder picker, the folder name lists the directories.
  onStatusAddDirClick?: () => void;
  onStatusDirClick?: () => void;
  modelOptions: readonly NonNullable<TuiOptions["modelOptions"]>[number][];
  modelSelection?: ModelCommandSelectionState;
  messages: Message[];
  networkRequests: NetworkRequest[];
  options: TuiOptions;
  queuedInputs?: QueuedInput[];
  selection?: SelectionState;
  setDraftValue: (value: string) => void;
  sidebarLayout: SidebarLayout;
  sidebarSections: SidebarSectionExpansion;
  // Local patch (sidebar-mouse-resize): the width the sidebar is drawn at and
  // the handlers of its left edge; the stock width and no handle unless given.
  sidebarWidth?: number;
  sidebarEdge?: SidebarEdge;
  slashCommands: readonly NonNullable<TuiOptions["slashCommands"]>[number][];
  slashSelection?: SlashSelectionState;
  status: string;
  statusDetails: string[];
  submitValue: (value: string) => void;
  thoughtLevel: string;
  // Local patch (adddir-command): additional working directories shown as a
  // count in the composer folder badge.
  workingDirectories: readonly string[];
  todos: TodoItem[];
  toggleSidebarSection?: (section: SidebarSectionId) => boolean;
  traceId?: string;
  // Local patch (transcript-row-memo): the theme the view is drawn in, passed
  // down to the memoized parts; the active one unless given.
  theme?: TuiThemeTokens;
  terminalWidth: number;
  usage?: ModelUsageSummary;
  workflowCardsByToolCallId?: ReadonlyMap<string, TuiWorkflowCard>;
  expandedWorkflowRunIds?: ReadonlySet<string>;
}): React.ReactElement {
  const readOnly = Boolean(props.subagents?.selected);
  const theme = props.theme ?? activeTuiTheme();
  const handleShellMouseUp = React.useCallback(() => {
    // Local patch (persistent-selection): the text is copied on release as
    // before, but the highlight stays until it is copied again or dismissed.
    props.copyCurrentSelection({ keepSelection: true });
    if (!readOnly) props.editorRef.current?.focus();
  }, [props.copyCurrentSelection, props.editorRef, readOnly]);
  // Local patch (panel-memo): the handler of the sidebar is a prop of the
  // memoized sidebar, so it is the same function while its inputs are.
  const openSubagent = React.useCallback(
    (item: SubagentItem) => {
      props.subagents?.open(item);
      if (props.sidebarLayout.overlay) props.toggleSidebar?.();
    },
    [props.subagents, props.sidebarLayout.overlay, props.toggleSidebar],
  );
  // Local patch (child-sessions-panel): the window switches to a session as /resume of it
  // does. A session that is live in this process is shown as it is, see the patch of the CLI.
  // The handler is a prop of the memoized sidebar, so it is the same function for as long as
  // the view lives; what it needs is read when it runs.
  const switchSource = React.useRef<{
    submitValue: (value: string) => void;
    views: SidebarViewsController | undefined;
  }>({ submitValue: noSubmit, views: undefined });
  switchSource.current = { submitValue: props.submitValue, views: props.subagents };
  const switchToSession = React.useCallback((session: TuiChildSession) => {
    switchSource.current.views?.back();
    switchSource.current.submitValue(`/resume ${session.sessionId}`);
  }, []);
  const actionPanelContentWidth = actionPanelContentWidthForTerminal(
    props.terminalWidth,
    props.sidebarLayout.reservedWidth,
  );
  const mcpStatus = useMcpSidebarStatus(
    props.loginRequired ? undefined : props.options.listMcpServers,
  );
  const transcriptMessages = props.liveModelText
    ? [
        ...props.messages,
        {
          content: props.liveModelText,
          role: "agent" as const,
          streaming: true,
        },
      ]
    : props.messages;

  // 旧的测试入口和嵌入式调用不会传 queuedInputs；默认空队列，避免队列面板在无数据时打断焦点交互。
  // Local patch (panel-memo): the default is one list, see NO_QUEUED_INPUTS.
  const queuedInputs = props.queuedInputs ?? NO_QUEUED_INPUTS;
  const composerSelection = props.selection?.placement === "composer" ? props.selection : undefined;
  const actionSelection = props.selection && !composerSelection ? props.selection : undefined;
  // Local patch (sidebar-fold): the state of the folded lists lives here and
  // not in the sidebar, which the narrow overlay unmounts when it closes.
  const sidebarFold = useSidebarFold();
  // Local patch (terminal-queue-fold): the same for the list of the queue
  // panel. The window of the revealed list follows the height of the terminal.
  const { height: terminalHeight } = useTerminalDimensions();
  const queuedFold = useQueuedInputFold(queuedInputs.length);
  // Local patch (terminal-queue-delete): the confirming state of the delete
  // buttons of the queue panel. The view owns it, as it does for the fold.
  const queuedDelete = useQueuedInputDelete(
    queuedInputs,
    readOnly ? undefined : props.onDeleteQueued,
  );
  // Local patch (status-compact-confirm): the confirming state of the compact
  // button of the status row. The view owns it, as it does for the queue.
  // Local patch (compact-while-running): while a compaction runs the operation
  // is taken away from the confirming state, as the read-only view takes it
  // away: an armed button goes back at once, and the click arms nothing.
  const compactionRunning = isCompactionRunning(props.messages);
  const compactConfirm = useStatusCompactConfirm(
    readOnly || compactionRunning ? undefined : props.onStatusCompactClick,
  );
  // Local patch (terminal-queue-fit): the field of the composer and the panel
  // leave each other their rows. The panel is sized from the rows the field
  // has, the same number the field draws; a field dragged tall has a lower
  // ceiling while a queue is shown, so that the two fit. A panel in addition
  // to them (a suggestion list, a file mention) is cut from the window.
  const queuedButtons = !readOnly && props.onSendQueuedNow !== undefined;
  const queuedReservedRows = queuedInputReservedRows(queuedInputs.length, queuedButtons);
  const composerRows = currentEditorRows(
    props.draft,
    actionPanelContentWidth,
    props.options.initialComposerRows,
    terminalHeight,
    queuedReservedRows,
  );
  const queuedListCapRows = queuedInputListMaxRows(terminalHeight, composerRows);
  const queuedListTrim = useQueuedListTrim(queuedInputs.length > 0);
  const queuedListMaxRows = Math.max(
    QUEUED_INPUT_WINDOW_MIN_ROWS,
    queuedListCapRows - queuedListTrim,
  );
  const sidebar = props.sidebarLayout.visible
    ? h(MemoizedSidebar, {
        subagents: props.subagents,
        onOpenSubagent: openSubagent,
        // Local patch (child-sessions-panel): the session that created the current one.
        onOpenCreator: switchToSession,
        activeTurnId: props.activeTurnId,
        busy: props.busy,
        cacheStats: props.cacheStats,
        contextUsage: props.contextUsage,
        draft: props.draft,
        lastError: props.lastError,
        lastEvent: props.lastEvent,
        messageCount: transcriptMessages.length,
        mcpStatus,
        // Local patch (adddir-command): workspace row add-directory trigger.
        additionalDirectoryCount: props.workingDirectories.length,
        onAddDirClick: readOnly ? undefined : props.onStatusAddDirClick,
        // Local patch (adddir-count-click): the count in the footer lists the folders.
        onListDirsClick: readOnly ? undefined : props.onStatusDirClick,
        mode: props.mode,
        model: props.model,
        modifiedFiles: props.modifiedFiles,
        networkRequests: props.networkRequests,
        onToggleSection: props.toggleSidebarSection,
        sectionExpansion: props.sidebarSections,
        status: props.status,
        statusDetails: props.statusDetails,
        thoughtLevel: props.thoughtLevel,
        todos: props.todos,
        traceId: props.traceId,
        usage: props.usage,
        developerMode: props.options.developerMode,
        version: props.options.version,
        workspaceDirectory: props.options.workspaceDirectory,
        workspaceGitBranch: props.options.workspaceGitBranch,
        copy: props.copy,
        // Local patch (sidebar-fold).
        listExpansion: sidebarFold.listExpansion,
        onToggleList: sidebarFold.onToggleList,
        // Local patch (panel-memo): the theme, see SidebarProps.
        theme,
        // Local patch (sidebar-mouse-resize): the dragged width and its handle.
        width: props.sidebarWidth,
        edge: props.sidebarEdge,
      })
    : null;

  return h(
    AppShell,
    { onMouseUp: handleShellMouseUp, sidebar, sidebarLayout: props.sidebarLayout },
    // Local patch (child-sessions-panel): a session of the section is shown like a subagent,
    // with the way to the session itself.
    readOnly && props.subagents?.sessions.selected
      ? h(SessionView, {
          controller: props.subagents.sessions,
          copy: props.copy,
          contentWidth: actionPanelContentWidth,
          pendingMain: props.approvalQueue.length > 0 || Boolean(props.selection),
          onSwitch: () => switchToSession(props.subagents!.sessions.selected!),
        })
      : null,
    readOnly && props.subagents && !props.subagents.sessions.selected
      ? h(SubagentView, {
          controller: props.subagents,
          copy: props.copy,
          contentWidth: actionPanelContentWidth,
          pendingMain: props.approvalQueue.length > 0 || Boolean(props.selection),
        })
      : null,
    h(
      "box",
      {
        id: "main-conversation-view",
        visible: !readOnly,
        style: { flexDirection: "column", flexGrow: 1, minHeight: 0 },
      },
      h(ContentPane, {
        id: "main-transcript",
        animateEmptyLogo: !props.options.noColor,
        copy: props.copy,
        focused: false,
        messages: transcriptMessages,
        terminalWidth: actionPanelContentWidth,
        theme,
        workflowCardsByToolCallId: props.workflowCardsByToolCallId,
        expandedWorkflowRunIds: props.expandedWorkflowRunIds,
      }),
      props.approvalQueue[0]
        ? h(ApprovalArea, {
            approval: props.approvalQueue[0],
            contentWidth: actionPanelContentWidth,
            copy: props.copy,
            mainSessionId: props.options.getMainSessionId?.(),
            // Local patch (approval-window): the panel leaves the terminal its padding and a
            // transcript, and its title says where the request is in the queue.
            maxRows: approvalPanelMaxRows(terminalHeight),
            // Local patch (approval-scrollbar): the thumb and the wheel of the panel.
            onScrollBody: props.onScrollApprovalBody,
            onTurnBody: props.onTurnApprovalBody,
            queueLength: props.approvalQueue.length,
          })
        : actionSelection
          ? h(SelectionPanel, {
              contentWidth: actionPanelContentWidth,
              copy: props.copy,
              selection: actionSelection,
            })
          : h(MemoizedComposerInputArea, {
              focused: !readOnly,
              busy: props.busy,
              contentWidth: actionPanelContentWidth,
              contextUsage: props.contextUsage,
              copy: props.copy,
              draft: props.draft,
              editorRef: props.editorRef,
              effortOptions: props.effortOptions,
              effortSelection: props.effortSelection,
              fileMention: props.fileMention,
              // Local patch (composer-mouse-resize): the size the host kept and where it is reported.
              initialComposerRows: props.options.initialComposerRows,
              inputCursorToEndVersion: props.inputCursorToEndVersion,
              loginRequired: props.loginRequired,
              mode: props.mode,
              modeOptions: props.modeOptions,
              modeSelection: props.modeSelection,
              model: props.model,
              modelOptions: props.modelOptions,
              modelSelection: props.modelSelection,
              onStatusModelClick: readOnly ? undefined : props.onStatusModelClick,
              onStatusEffortClick: readOnly ? undefined : props.onStatusEffortClick,
              // Local patch (status-compact-confirm): the click goes to the
              // confirming state of the view, and the armed state tells which
              // caption the button draws. Without the operation there is no
              // button, as before.
              // Local patch (compact-while-running): while a compaction runs
              // the button is dim and takes no click, so nothing is armed.
              onStatusCompactClick:
                readOnly || !props.onStatusCompactClick ? undefined : compactConfirm.click,
              compactConfirmArmed: compactConfirm.armed,
              statusCompactUnavailable: compactionRunning,
              // Local patch (terminal-steer-send-now).
              onSendQueuedNow: readOnly ? undefined : props.onSendQueuedNow,
              // Local patch (terminal-queue-delete).
              onDeleteQueued: readOnly ? undefined : props.onDeleteQueued,
              queuedDeleteArmedId: readOnly ? undefined : queuedDelete.armedId,
              onQueuedDeleteClick: readOnly ? undefined : queuedDelete.click,
              // Local patch (terminal-queue-fold).
              queuedListExpanded: queuedFold.expanded,
              queuedListMaxRows,
              onToggleQueuedList: readOnly ? undefined : queuedFold.toggle,
              // Local patch (terminal-queue-fit): the rows of the panel, for the ceiling of the field.
              reservedRows: queuedReservedRows,
              // Local patch (process-memory-indicator).
              processMemory: props.processMemory,
              statusNotice: props.statusNotice,
              onStatusMemoryClick: readOnly ? undefined : props.onStatusMemoryClick,
              // Local patch (account-quota-indicator).
              accountQuota: props.accountQuota,
              onStatusQuotaClick: readOnly ? undefined : props.onStatusQuotaClick,
              onStatusAddDirClick: readOnly ? undefined : props.onStatusAddDirClick,
              onStatusDirClick: readOnly ? undefined : props.onStatusDirClick,
              queuedInputs,
              selection: composerSelection,
              setDraftValue: readOnly ? noDraftChange : props.setDraftValue,
              slashCommands: props.slashCommands,
              slashSelection: props.slashSelection,
              submitValue: readOnly ? noSubmit : props.submitValue,
              thoughtLevel: props.thoughtLevel,
              // Local patch (panel-memo): the theme, see the props of the composer area.
              theme,
              // Local patch (composer-mouse-resize).
              writeLayout: props.options.writeLayout,
              workingDirectories: props.workingDirectories,
              workingDirectory: props.options.workspaceDirectory,
            }),
    ),
  );
}

export function ComposerInputArea(props: {
  focused?: boolean;
  busy: boolean;
  contentWidth: number;
  contextUsage: ContextUsage;
  copy: ReturnType<typeof import("@zcode/i18n").getZCodeCopy>["tui"];
  draft: string;
  editorRef: React.MutableRefObject<PromptInputEditor | null>;
  effortOptions: readonly TuiEffortOption[];
  effortSelection?: EffortCommandSelectionState;
  fileMention?: FileMentionState;
  // Local patch (composer-mouse-resize): the size the field starts from and
  // where the size it is dragged to is reported.
  initialComposerRows?: number;
  inputCursorToEndVersion: number;
  loginRequired: boolean;
  mode: string;
  modeOptions: readonly TuiModeOption[];
  modeSelection?: ModeCommandSelectionState;
  model: string;
  modelOptions: readonly NonNullable<TuiOptions["modelOptions"]>[number][];
  modelSelection?: ModelCommandSelectionState;
  // Local patch (model-effort-status-switcher): click-to-cycle handlers for
  // the model/effort segments in the status row next to the context badge.
  onStatusModelClick?: () => void;
  onStatusEffortClick?: () => void;
  // Local patch (status-compact-button): the compact button rendered after
  // the context badge, the last segment of the status row. Its click is the
  // confirming one of the view (useStatusCompactConfirm), and the armed
  // state tells which caption the button draws.
  onStatusCompactClick?: () => void;
  // Local patch (status-compact-confirm).
  compactConfirmArmed?: boolean;
  // Local patch (compact-while-running): a compaction runs; the button is dim
  // and takes no click.
  statusCompactUnavailable?: boolean;
  // Local patch (terminal-steer-send-now): the "send now" button of a row of the queue panel.
  onSendQueuedNow?: (pendingInputId: string) => void;
  // Local patch (terminal-queue-delete): the delete button of a row of the
  // queue panel: the operation, the input whose button is armed, and the click
  // on any of them, which goes to the confirming state of the view.
  onDeleteQueued?: (pendingInputId: string) => void;
  queuedDeleteArmedId?: string;
  onQueuedDeleteClick?: (pendingInputId: string) => void;
  // Local patch (terminal-queue-fold): whether the list of the queue panel is
  // revealed, the rows it may take while it is, and the click on the row that
  // folds it. The view owns the state, as it does for the lists of the sidebar.
  onToggleQueuedList?: () => void;
  queuedListExpanded?: boolean;
  queuedListMaxRows?: number;
  // Local patch (terminal-queue-fit): the rows the queue panel takes while it
  // is shown; the ceiling of the field leaves them.
  reservedRows?: number;
  // Local patch (process-memory-indicator).
  processMemory?: ProcessMemoryUsage;
  statusNotice?: StatusNotice;
  onStatusMemoryClick?: () => void;
  // Local patch (account-quota-indicator): the account quota shown in the
  // status row and the handler a click on it wakes.
  accountQuota?: AccountQuotaUsage;
  onStatusQuotaClick?: () => void;
  // Local patch (adddir-command): click handlers for the composer folder
  // badge — "➕" opens the native folder picker, the folder name lists the directories.
  onStatusAddDirClick?: () => void;
  onStatusDirClick?: () => void;
  workingDirectories?: readonly string[];
  workingDirectory?: string;
  queuedInputs: QueuedInput[];
  selection?: SelectionState;
  setDraftValue: (value: string) => void;
  slashCommands: readonly NonNullable<TuiOptions["slashCommands"]>[number][];
  slashSelection?: SlashSelectionState;
  submitValue: (value: string) => void;
  thoughtLevel: string;
  // Local patch (panel-memo): the theme the composer area is drawn in, the
  // key that makes MemoizedComposerInputArea draw itself again on a theme
  // switch; its parts read the colors from the active theme, as the sidebar does.
  theme?: TuiThemeTokens;
  // Local patch (composer-mouse-resize).
  writeLayout?: TuiWriteLayout;
}): React.ReactElement {
  return h(
    React.Fragment,
    null,
    props.loginRequired ? h(LoginRequiredPanel, { copy: props.copy }) : null,
    // Local patch (terminal-queue-order): the queue panel comes first, right
    // under the transcript. The lists of suggestions belong to the draft being
    // typed and sit next to the field, the way a completion does; the queue is
    // about inputs already typed, like the transcript above it.
    h(QueuedInputPanel, {
      contentWidth: props.contentWidth,
      copy: props.copy,
      inputs: props.queuedInputs,
      // Local patch (terminal-queue-fold).
      expanded: props.queuedListExpanded,
      listMaxRows: props.queuedListMaxRows,
      onToggleExpansion: props.onToggleQueuedList,
      // Local patch (terminal-steer-send-now): without the handler no button is drawn.
      onSendQueuedNow: props.onSendQueuedNow,
      // Local patch (terminal-queue-delete): without the operation no delete button is drawn.
      onDeleteQueued: props.onDeleteQueued,
      onQueuedDeleteClick: props.onQueuedDeleteClick,
      queuedDeleteArmedId: props.queuedDeleteArmedId,
    }),
    props.fileMention
      ? h(FileMentionPanel, {
          contentWidth: props.contentWidth,
          copy: props.copy,
          state: props.fileMention,
        })
      : null,
    props.selection
      ? h(SelectionPanel, {
          contentWidth: props.contentWidth,
          copy: props.copy,
          selection: props.selection,
        })
      : null,
    props.modelSelection
      ? h(ModelSuggestionPanel, {
          contentWidth: props.contentWidth,
          currentModel: props.model,
          models: props.modelOptions,
          selectedIndex: props.modelSelection.selectedIndex,
        })
      : null,
    props.effortSelection
      ? h(EffortSuggestionPanel, {
          contentWidth: props.contentWidth,
          currentEffort: props.thoughtLevel,
          efforts: props.effortOptions,
          selectedIndex: props.effortSelection.selectedIndex,
        })
      : null,
    props.modeSelection
      ? h(ModeSuggestionPanel, {
          contentWidth: props.contentWidth,
          currentMode: props.mode,
          modes: props.modeOptions,
          selectedIndex: props.modeSelection.selectedIndex,
        })
      : null,
    props.slashSelection
      ? h(SlashSuggestionPanel, {
          contentWidth: props.contentWidth,
          commands: props.slashCommands,
          copy: props.copy,
          selectedIndex: props.slashSelection.selectedIndex,
        })
      : null,
    h(InputPane, {
      busy: props.busy,
      contentWidth: props.contentWidth,
      copy: props.copy,
      editorRef: props.editorRef,
      focused: props.focused ?? true,
      // Local patch (composer-mouse-resize).
      initialComposerRows: props.initialComposerRows,
      mode: props.mode,
      model: props.model,
      onInput: props.setDraftValue,
      onSubmit: props.submitValue,
      // Local patch (adddir-command): composer folder badge data + handlers.
      onStatusAddDirMouseDown: props.onStatusAddDirClick
        ? () => props.onStatusAddDirClick?.()
        : undefined,
      onStatusDirMouseDown: props.onStatusDirClick ? () => props.onStatusDirClick?.() : undefined,
      // Local patch (terminal-queue-fit).
      reservedRows: props.reservedRows,
      resetCursorToEndVersion: props.inputCursorToEndVersion,
      thoughtLevel: props.thoughtLevel,
      value: props.draft,
      workingDirectories: props.workingDirectories,
      workingDirectory: props.workingDirectory,
      // Local patch (composer-mouse-resize).
      writeLayout: props.writeLayout,
    }),
    h(InputActiveStatus, {
      active: props.busy,
      contentWidth: props.contentWidth,
      contextUsage: props.contextUsage,
      copy: props.copy,
      model: props.model,
      thoughtLevel: props.thoughtLevel,
      onStatusModelMouseDown: props.onStatusModelClick
        ? () => props.onStatusModelClick?.()
        : undefined,
      onStatusEffortMouseDown: props.onStatusEffortClick
        ? () => props.onStatusEffortClick?.()
        : undefined,
      // Local patch (status-compact-confirm): the click goes to the confirming
      // state of the view, which tells the row whether the button is armed.
      onStatusCompactMouseDown: props.onStatusCompactClick,
      statusCompactArmed: props.compactConfirmArmed,
      // Local patch (compact-while-running).
      statusCompactUnavailable: props.statusCompactUnavailable,
      // Local patch (process-memory-indicator).
      notice: props.statusNotice,
      processMemory: props.processMemory,
      onStatusMemoryMouseDown: props.onStatusMemoryClick
        ? () => props.onStatusMemoryClick?.()
        : undefined,
      // Local patch (account-quota-indicator).
      accountQuota: props.accountQuota,
      onStatusQuotaMouseDown: props.onStatusQuotaClick
        ? () => props.onStatusQuotaClick?.()
        : undefined,
    }),
  );
}

// Local patch (panel-memo): the sidebar and the composer area as the view
// renders them. React draws a memoized component again only when one of its
// props changed, so they are drawn for their own data now and not because a
// landing of stream text drew the view: before, every landing drew both, and
// the composer area with its status row is the larger part of what a landing
// of text still cost once the rows of the transcript stopped drawing.
// That holds only as long as every prop keeps its object while its value is
// the same, which is what the app does for the functions it hands down (the
// submit function, the setter of the draft, the click handlers of the status
// row, the subagent controller) and this view does for its own (the handler
// of the sidebar, the empty queue, the read-only no-ops). The theme is a prop
// of both, so a theme switch draws them again.
export const MemoizedSidebar = React.memo(Sidebar);
export const MemoizedComposerInputArea = React.memo(ComposerInputArea);
