import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, type SessionEvent } from "@zcode/contracts";
import { applySessionEventToState } from "../src/app-events.js";

// Local patch (terminal-title): the runtime reports every change of the title
// of the session - the first input, the generated title, a rename - as an
// event. The tab of the terminal follows it, so the handler of the title is
// one of the handlers of the events.

type Handlers = Parameters<typeof applySessionEventToState>[1];

test("the title of the session reaches its handler with the title events only", () => {
  const titles: string[] = [];
  const handlers: Handlers = {
    assistantMessageIdsByToolCallId: new Map<string, string>(),
    setActiveTurnId: () => {},
    setCacheStats: () => {},
    setContextUsage: () => {},
    setLastError: () => {},
    setLiveModelText: () => {},
    setMessages: () => {},
    setModel: () => {},
    setNetworkRequests: () => {},
    setSessionTitle: (title) => {
      titles.push(title);
    },
    setStatus: () => {},
    setTodos: () => {},
    setUsage: () => {},
    toolNamesById: new Map<string, string>(),
  };

  applySessionEventToState(
    sessionEvent(SessionEventType.SessionTitleUpdated, {
      previousTitle: "",
      source: "first_input",
      title: "Fix the title of the tab",
    }),
    handlers,
  );
  applySessionEventToState(
    sessionEvent(SessionEventType.SessionTitleUpdated, {
      previousTitle: "Fix the title of the tab",
      source: "generated",
      title: "The title of the tab in the IDE",
    }),
    handlers,
  );
  // An event without a title says nothing about it.
  applySessionEventToState(
    sessionEvent(SessionEventType.SessionTitleUpdated, { source: "generated" }),
    handlers,
  );
  applySessionEventToState(sessionEvent(SessionEventType.TurnStarted, {}), handlers);

  assert.deepEqual(titles, ["Fix the title of the tab", "The title of the tab in the IDE"]);
});

test("a host without the handler of the title takes the title events the same way", () => {
  const statuses: string[] = [];
  const handlers: Handlers = {
    assistantMessageIdsByToolCallId: new Map<string, string>(),
    setActiveTurnId: () => {},
    setCacheStats: () => {},
    setContextUsage: () => {},
    setLastError: () => {},
    setLiveModelText: () => {},
    setMessages: () => {},
    setModel: () => {},
    setNetworkRequests: () => {},
    setStatus: (status) => {
      statuses.push(status);
    },
    setTodos: () => {},
    setUsage: () => {},
    toolNamesById: new Map<string, string>(),
  };

  assert.doesNotThrow(() =>
    applySessionEventToState(
      sessionEvent(SessionEventType.SessionTitleUpdated, { source: "custom", title: "Renamed" }),
      handlers,
    ),
  );
  // The title event is not a turn event: the status stays as it was.
  assert.deepEqual(statuses, []);
});

function sessionEvent(type: SessionEventType, payload: unknown): SessionEvent {
  return {
    id: "event-1",
    payload,
    sequenceNumber: 1,
    sessionId: "session-1",
    timestamp: new Date(0),
    traceId: "trace-1",
    type,
  } as SessionEvent;
}
