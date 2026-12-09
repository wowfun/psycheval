import type { SessionKey } from "./composer.js";
import { type InteractionResolution, type UserInputQuestionItem } from "./interaction.js";
import { type FrameScheduler } from "./scheduler.js";
import type { AttachedViewHandle, PendingInteractionInput, PlanEntryItem, SessionNoticeInput, SessionPhase, SessionSnapshot, ViewScope } from "./store.js";
import type { SessionToolUpdateInput, ToolStatus } from "./tools.js";
export type CardSessionSnapshot = Pick<SessionSnapshot, "sessionKey" | "phase" | "items" | "notices" | "pendingInteractions">;
export interface CardViewSink {
    onHydrate(session: CardSessionSnapshot | null): void;
    onFlush(batch: {
        readonly session: CardSessionSnapshot | null;
    }): void;
}
export interface CardViewStore {
    attachView(params: {
        scope: ViewScope;
        sink: CardViewSink;
        scheduler?: FrameScheduler;
    }): AttachedViewHandle;
    respondInteraction(params: {
        sessionKey: SessionKey;
        interactionId: string;
        expectedTurnId?: string;
        resolution: InteractionResolution;
    }): void;
}
export interface HarnessStoreSink {
    beginTurn(params: {
        sessionKey: SessionKey;
        turnId?: string;
        userText?: string;
    }): {
        turnId: string;
        userMessageId: string | null;
    };
    appendMessageDelta(params: {
        sessionKey: SessionKey;
        role: "assistant" | "thought";
        delta: string;
        turnId?: string;
    }): string;
    replaceTurnAssistantText(params: {
        sessionKey: SessionKey;
        turnId: string;
        text: string;
        streaming?: boolean;
    }): string;
    upsertToolCall(sessionKey: SessionKey, update: SessionToolUpdateInput): string;
    updatePlan(sessionKey: SessionKey, entries: readonly PlanEntryItem[], turnId?: string): string;
    addNotice(sessionKey: SessionKey, notice: SessionNoticeInput): string;
    recordGap(sessionKey: SessionKey, omittedEvents: number): void;
    settleTurn(params: {
        sessionKey: SessionKey;
        turnId: string;
        status: "completed" | "cancelled" | "failed";
        stopReason?: string;
        diagnostic?: string;
    }): void;
    setSessionPhase(sessionKey: SessionKey, phase: SessionPhase): void;
    registerInteraction(params: {
        sessionKey: SessionKey;
        interaction: PendingInteractionInput;
    }): {
        readonly accepted: boolean;
        readonly interactionId: string;
        readonly resolution: Promise<InteractionResolution>;
    };
    revokeInteraction(interactionId: string, wireCancelResolution?: InteractionResolution, sessionKey?: SessionKey): boolean;
    clearSessionTranscript?(sessionKey: SessionKey): void;
}
export interface CardStore extends CardViewStore, HarnessStoreSink {
    readonly sessionKey: SessionKey;
    getSessionSnapshot(): CardSessionSnapshot;
    clearSessionTranscript(sessionKey?: SessionKey): void;
    destroy(): void;
}
export interface CreateCardStoreOptions {
    sessionKey?: SessionKey;
    maxItems?: number;
    maxItemChars?: number;
    maxNotices?: number;
    onInteractionResolved?: (interactionId: string, resolution: InteractionResolution) => void;
}
export declare function createCardStore(options?: CreateCardStoreOptions): CardStore;
export interface HarnessTurnRecord {
    readonly turnId: string;
    readonly turnNumber: number;
    readonly origin: "parent" | "worker" | "user_resume";
    readonly promptText: string;
    readonly permissionTier?: string;
    readonly model?: string;
    readonly effort?: string;
    readonly startedAt: number;
    readonly completedAt?: number;
    readonly stopReason?: string;
    readonly diagnostic?: string;
    readonly autoDeniedCount?: number;
    readonly outputPreview?: string;
    readonly outputText?: string;
    readonly outputTotalChars?: number;
    readonly outputTruncated?: boolean;
}
export type HarnessEventPayload = {
    readonly type: "turn_started";
    readonly turnId: string;
    readonly origin?: "parent" | "worker" | "user_resume";
    readonly promptPreview?: string;
} | {
    readonly type: "steer_injected";
    readonly turnId: string;
    readonly origin: "parent" | "ui";
    readonly messagePreview: string;
} | {
    readonly type: "text_delta";
    readonly text: string;
} | {
    readonly type: "thought_delta";
    readonly text: string;
} | {
    readonly type: "status_note";
    readonly text: string;
    readonly tone?: "info" | "warn";
} | {
    readonly type: "tool_call";
    readonly toolCallId: string;
    readonly title: string;
    readonly kind?: string;
    readonly status: ToolStatus;
    readonly locations?: readonly string[];
    readonly outputDelta?: string;
    readonly outputSnapshot?: string;
} | {
    readonly type: "plan_updated";
    readonly entries: readonly {
        readonly content: string;
        readonly status: string;
    }[];
} | {
    readonly type: "action_required";
    readonly requestId: string;
    readonly kind: "permission" | "user_input" | "elicitation";
    readonly title: string;
} | {
    readonly type: "action_resolved";
    readonly requestId: string;
    readonly outcome: string;
} | {
    readonly type: "action_revoked";
    readonly requestId: string;
    readonly reason: string;
} | {
    readonly type: "gap";
    readonly omittedEvents: number;
    readonly beforeSeq: number;
} | {
    readonly type: "turn_completed";
    readonly turnId: string;
    readonly stopReason: string;
    readonly finalText: string;
    readonly diagnostic?: string;
};
export interface HarnessSessionEvent {
    readonly seq: number;
    readonly timestamp: number;
    readonly turnId?: string;
    readonly payload: HarnessEventPayload;
}
export interface HarnessPendingRequest {
    readonly requestId: string;
    readonly sessionId: string;
    readonly turnId?: string;
    readonly kind: "permission" | "user_input" | "elicitation";
    readonly title: string;
    readonly requiresExplicitSelection?: boolean;
    readonly locations?: readonly string[];
    readonly detailsPreview?: string;
    readonly questions?: readonly UserInputQuestionItem[];
    readonly options?: readonly {
        readonly optionId: string;
        readonly label: string;
        readonly kind: string;
    }[];
    readonly requestedSchema?: Readonly<Record<string, unknown>>;
}
export interface HarnessTranscriptPage {
    readonly status: "live" | "retained" | "expired";
    readonly session?: {
        readonly sessionId: string;
        readonly state?: string;
        readonly title?: string;
        readonly cwd?: string;
        readonly activeTurnId?: string;
    };
    readonly cursor: number;
    readonly gapBeforeSeq?: number;
    readonly events: readonly HarnessSessionEvent[];
    readonly turns: readonly HarnessTurnRecord[];
    readonly totalTurns?: number;
    readonly turnsHasMore?: boolean;
    readonly turnsVersion?: string;
    readonly turnsOmitted?: boolean;
    readonly pendingRequests: readonly HarnessPendingRequest[];
}
export type HarnessAdapterScope = {
    readonly kind: "full";
} | {
    readonly kind: "card";
    readonly pinnedTurnId: string;
};
export interface HarnessTranscriptAdapterOptions {
    sessionId: string;
    viewToken?: string;
    scope?: HarnessAdapterScope;
    store?: HarnessStoreSink;
    sessionKey?: SessionKey;
    /** Hydrate `outputPreview` as assistant text when full `outputText` is omitted. Defaults to `true`; set `false` when the host renders previews and offset-0 load buttons from `adapter.getSnapshot().turns`. */
    hydrateOutputPreview?: boolean;
    onActionRequired?: (request: HarnessPendingRequest) => void;
}
export interface ApplyTranscriptPageResult {
    readonly status: "live" | "retained" | "expired";
    readonly resetTriggered: boolean;
    readonly needsReloadFromZero: boolean;
    readonly shouldContinuePolling: boolean;
    readonly nextAfterSeq: number;
    readonly knownTurnsVersion: string | undefined;
    readonly appliedEventsCount: number;
}
export interface AppendTurnOutputSliceParams {
    readonly turnId: string;
    readonly offset: number;
    readonly slice: string;
    readonly totalChars?: number;
    readonly truncated?: boolean;
}
export interface HarnessAdapterSnapshot {
    readonly sessionId: string;
    readonly viewToken?: string;
    readonly scope: HarnessAdapterScope;
    readonly status: "live" | "retained" | "expired";
    readonly cursor: number;
    readonly knownTurnsVersion?: string;
    readonly turns: readonly HarnessTurnRecord[];
    readonly pendingRequests: readonly HarnessPendingRequest[];
    readonly gapBeforeSeq: number;
}
export interface HarnessTranscriptAdapter {
    getSnapshot(): HarnessAdapterSnapshot;
    getNextPollParams(): {
        readonly sessionId: string;
        readonly afterSeq: number;
        readonly knownTurnsVersion?: string;
    };
    setSession(nextSessionId: string, nextScope?: HarnessAdapterScope): void;
    applyTranscriptPage(page: HarnessTranscriptPage, requestedAfterSeq?: number): ApplyTranscriptPageResult;
    appendTurnOutputSlice(params: AppendTurnOutputSliceParams): {
        readonly applied: boolean;
        readonly currentLength: number;
        readonly nextOffset: number;
    };
}
export declare function createHarnessTranscriptAdapter(options: HarnessTranscriptAdapterOptions): HarnessTranscriptAdapter;
