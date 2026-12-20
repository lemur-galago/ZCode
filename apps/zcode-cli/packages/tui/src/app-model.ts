import type {
  AskUserQuestionAnnotation,
  AskUserQuestionInput,
  McpServerStatus,
  ModelUsageSummary,
  PermissionBrokerRequest,
  PermissionBrokerResult,
  TodoItem,
} from "@zcode/contracts";
import type {
  TuiClipboardImage,
  TuiOptions,
  TuiSelection,
  TuiSelectionInput,
  TuiSelectionPending,
} from "./types.js";
// Local patch (approval-window): the window of the body of the panel as it was drawn.
import type { BodyWindow } from "./app-approval-window.js";
import type { ModifiedFileStat } from "./app-modified-files.js";
export type { ModifiedFileStat } from "./app-modified-files.js";

export type Message = {
  content: string;
  id?: string;
  parts?: TranscriptPart[];
  role: "agent" | "system" | "timeline" | "user";
  streamProjected?: boolean;
  streaming?: boolean;
  timeline?: TimelineMessage;
};

export type TranscriptPart = TextTranscriptPart | ThoughtTranscriptPart | ToolTranscriptPart;

export type TimelineMessage = {
  attempt?: number;
  command?: string;
  maxAttempts?: number;
  messageId?: string;
  operationId: string;
  reason?: string;
  status: "started" | "retrying" | "skipped" | "completed" | "failed" | "interrupted";
  trigger?: string;
  type: "context_compaction";
  // Local patch (compact-progress): when the operation began and ended, and
  // the size of the context before and after it. The row draws the seconds
  // it runs and its result from them.
  endedAt?: number;
  postCompactTokenCount?: number;
  preCompactTokenCount?: number;
  startedAt?: number;
};

export type TuiTextFormat = "markdown" | "plain";

export type TextTranscriptPart = {
  format?: TuiTextFormat;
  streamProjected?: boolean;
  text: string;
  type: "text";
};

export type ThoughtTranscriptPart = {
  contentCharCount: number;
  status: "thinking" | "thought";
  streamProjected?: boolean;
  text: string;
  type: "thought";
};

export type ToolTranscriptPart = {
  detailLines: string[];
  error?: string;
  output?: string;
  resultDisplay?: ToolResultDisplay;
  status: "pending" | "running" | "completed" | "failed";
  title?: string;
  toolCallId: string;
  toolName: string;
  type: "tool";
};

export type ToolResultDisplay = {
  diff?: string;
  filePath?: string;
  filetype?: string;
  lines: ToolResultDisplayLine[];
  structuredPatch?: ToolResultDisplayHunk[];
  title?: string;
  truncated?: boolean;
};

export type ToolResultDisplayLine = {
  text: string;
  tone: "addition" | "context" | "deletion" | "meta";
};

export type ToolResultDisplayHunk = {
  lines: string[];
  newLines: number;
  newStart: number;
  oldLines: number;
  oldStart: number;
};

export type DraftImageAttachment = {
  dataUrl: string;
  id: number;
  mediaType: TuiClipboardImage["mediaType"];
  placeholder: string;
  sizeBytes?: number;
  type: "image";
};

export type DraftFileAttachment = {
  id: number;
  path: string;
  placeholder: string;
  type: "file";
};

export type DraftAttachment = DraftFileAttachment | DraftImageAttachment;

export type QueuedInput = {
  id: string;
  text: string;
};

export type ApprovalDecision = "allow_once" | "allow_project" | "deny";

export type QuestionPromptState = {
  annotations: Record<string, AskUserQuestionAnnotation>;
  answers: Record<string, string>;
  // Local patch (approval-window): the first line of the body the panel is to show, and the
  // window it showed last (written by the panel, read by the keys).
  bodyScroll?: number;
  currentQuestionIndex: number;
  editingOther: boolean;
  input: AskUserQuestionInput;
  // Local patch (approval-scrollbar): the row of the option the window kept at its last drawing
  // (written by the panel). The panel keeps the selected option again only when the selection
  // has come to another row, so that scrolling the text moves the window freely meanwhile.
  keptRow?: string;
  multiSelections: Record<string, string[]>;
  otherBuffer: string;
  otherText: Record<string, string>;
  reviewing: boolean;
  selectedOptionIndex: number;
  window?: BodyWindow;
};

export type ApprovalPrompt = {
  // Local patch (approval-window): see QuestionPromptState.
  bodyScroll?: number;
  cleanup: () => void;
  questionState?: QuestionPromptState;
  reject: (error: Error) => void;
  request: PermissionBrokerRequest;
  resolve: (result: PermissionBrokerResult) => void;
  selectedDecision: ApprovalDecision;
  window?: BodyWindow;
};

export type ActiveSelectionPending = TuiSelectionPending & {
  command: string;
  itemId: string;
};

export type ActiveSelectionInput = TuiSelectionInput & {
  command: string;
  itemId: string;
  value: string;
};

export type SelectionState = TuiSelection & {
  filter: string;
  input?: ActiveSelectionInput;
  pending?: ActiveSelectionPending;
  selectedIndex: number;
};

export type SubmitValueOptions = {
  abortStatus?: string;
  preserveSelection?: boolean;
};

export type SlashCommand = NonNullable<TuiOptions["slashCommands"]>[number];

export type SlashSelectionState = {
  selectedIndex: number;
};

export type EffortCommandSelectionState = {
  selectedIndex: number;
};

export type ModelCommandSelectionState = {
  selectedIndex: number;
};

export type ModeCommandSelectionState = {
  selectedIndex: number;
};

export type NetworkRequest = {
  attempt?: number;
  completedAt?: string;
  durationMs?: number;
  error?: string;
  id: string;
  method: string;
  model?: string;
  provider?: string;
  requestId: string;
  source: string;
  startedAt: string;
  status: "pending" | "complete" | "error";
  statusCode?: number;
  updatedAt: string;
  url: string;
};

export type ContextUsage = {
  contextUsed?: number;
  contextWindow?: number;
};

export type CacheStats = {
  cachedMessages?: number;
  cacheReadTokens?: number;
  lastCacheHit?: boolean;
  totalMessages?: number;
};

export type McpSidebarState = {
  error?: string;
  loading: boolean;
  servers: Record<string, McpServerStatus>;
};

export type SidebarState = {
  activeTurnId?: string;
  busy: boolean;
  cacheStats?: CacheStats;
  contextUsage: ContextUsage;
  draft: string;
  lastError?: string;
  lastEvent: string;
  messageCount: number;
  mode: string;
  mcpStatus?: McpSidebarState;
  model: string;
  modifiedFiles: ModifiedFileStat[];
  networkRequests: NetworkRequest[];
  status: string;
  statusDetails: string[];
  thoughtLevel: string;
  todos: TodoItem[];
  traceId?: string;
  usage?: ModelUsageSummary;
  workspaceGitBranch?: string;
  workspaceDirectory?: string;
};

export { palette } from "./theme/index.js";

export const approvalDecisions: ApprovalDecision[] = ["allow_once", "allow_project", "deny"];
