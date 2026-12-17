import { type TailBuffer } from "./buffer.js";
import { SessionError } from "./errors.js";
import { type ComposerActionFn, type ComposerAttachment, type ComposerDraftSnapshot, type ComposerManager, type ComposerManagerOptions, type SessionKey } from "./composer.js";
import { type InteractionOutcome, type InteractionResolution, type PendingInteraction, type SettledInteractionItem } from "./interaction.js";
import { DEFAULT_MAX_NOTICES_PER_SESSION } from "./notices.js";
import { type FrameScheduler } from "./scheduler.js";
import { type MutableToolRecord, type SessionToolItem, type SessionToolUpdateInput } from "./tools.js";
export { DEFAULT_MAX_NOTICES_PER_SESSION };
export declare const DEFAULT_MAX_SESSIONS = 16;
export declare const DEFAULT_MAX_ITEMS_PER_SESSION = 1000;
export declare const DEFAULT_MAX_CHARS_PER_SESSION = 8388608;
export declare const DEFAULT_MAX_COLLECTION_ITEMS = 256;
export declare const DEFAULT_MAX_PENDING_INTERACTIONS = 16;
export type ConnectionPhase = "disconnected" | "connecting" | "connected" | "reconnecting" | "error" | "destroyed";
export type SessionPhase = "idle" | "running" | "requires_action" | "cancelling" | "expired" | "closed" | "error";
export type ContentBlock = {
    readonly type: "text";
    readonly text: string;
} | {
    readonly type: "image";
    readonly mimeType: string;
    readonly data: string;
    readonly uri?: string;
} | {
    readonly type: "resource_link";
    readonly uri: string;
    readonly name?: string;
    readonly mimeType?: string;
};
export interface SessionConfigOption {
    readonly id: string;
    readonly name: string;
    readonly description?: string;
    readonly category?: string;
    readonly type: "select" | "boolean";
    readonly currentValue: string | boolean;
    readonly readOnly?: boolean;
    readonly options?: readonly {
        readonly id: string;
        readonly name: string;
        readonly description?: string;
    }[];
}
export interface TruncatedTurnOutputInfo {
    readonly turnId: string;
    readonly loadedChars: number;
    readonly nextByteOffset: number;
    readonly totalBytes?: number;
    readonly totalChars?: number;
}
export interface SessionCommandDescriptor {
    readonly name: string;
    readonly description?: string;
    readonly inputHint?: string;
}
export interface SessionTokenUsage {
    readonly scope: "turn" | "session";
    readonly inputTokens?: number;
    readonly outputTokens?: number;
    readonly cachedReadTokens?: number;
    readonly cachedWriteTokens?: number;
    readonly reasoningTokens?: number;
    readonly totalTokens?: number;
}
export interface SessionContextOccupancy {
    readonly usedTokens: number;
    readonly contextWindow: number;
    readonly breakdown?: {
        readonly systemTokens?: number;
        readonly toolsTokens?: number;
        readonly messagesTokens?: number;
    };
}
export interface PlanEntryItem {
    readonly content: string;
    readonly status: string;
    readonly priority?: string;
}
export interface EvictedToolSummary {
    readonly title: string;
    readonly toolKind?: string;
    readonly locations: readonly string[];
}
export interface SessionGapItem {
    readonly kind: "gap";
    readonly id: string;
    readonly omittedItems: number;
    readonly omittedEvents: number;
    readonly evictedTools: readonly EvictedToolSummary[];
}
export interface SessionMessageItem {
    readonly kind: "message";
    readonly id: string;
    readonly role: "user" | "assistant" | "thought";
    readonly turnId?: string;
    readonly segmentId?: string;
    readonly text: string;
    readonly contentRevision: number;
    readonly outputEpoch?: number;
    readonly streamOffset?: number;
    readonly truncated: boolean;
    readonly streaming: boolean;
    readonly attachments?: readonly ComposerAttachment[];
}
export interface SessionPlanItem {
    readonly kind: "plan";
    readonly id: string;
    readonly turnId?: string;
    readonly entries: readonly PlanEntryItem[];
}
export type SessionNoticeKind = "status_note" | "steer_injected" | "action_revoked";
export interface SessionNoticeInput {
    readonly tone: "info" | "warn" | "error";
    readonly text: string;
    readonly turnId?: string;
    readonly afterItemId?: string | null;
    readonly kind?: SessionNoticeKind;
    readonly origin?: "parent" | "ui";
    readonly requestId?: string;
}
export interface SessionNoticeItem extends SessionNoticeInput {
    readonly id: string;
}
export type TranscriptItem = SessionGapItem | SessionMessageItem | SessionToolItem | SessionPlanItem;
export interface TurnRecordSnapshot {
    readonly turnId: string;
    readonly status: "dispatched" | "running" | "completed" | "cancelled" | "failed";
    readonly stopReason?: string;
    readonly diagnostic?: string;
    readonly deliveryUncertain?: boolean;
    readonly closingSegmentId?: string;
    readonly startedAt?: number;
    readonly firstTokenAt?: number;
    readonly completedAt?: number;
    readonly usage?: SessionTokenUsage;
}
export interface SessionSnapshot {
    readonly sessionKey: SessionKey;
    readonly remoteSessionId: string;
    readonly title?: string;
    readonly cwd?: string;
    readonly phase: SessionPhase;
    readonly historyGap: boolean;
    readonly activeTurnId: string | null;
    readonly cancellingFenceCount: number;
    readonly items: readonly TranscriptItem[];
    readonly notices: readonly SessionNoticeItem[];
    readonly configOptions: readonly SessionConfigOption[];
    readonly commands: readonly SessionCommandDescriptor[];
    readonly pendingInteractions: readonly PendingInteraction[];
    readonly settledInteractions: readonly SettledInteractionItem[];
    readonly turns: readonly TurnRecordSnapshot[];
    readonly canSteer?: boolean;
    readonly truncatedTurnOutputs?: Readonly<Record<string, TruncatedTurnOutputInfo>>;
    readonly usage?: SessionTokenUsage;
    readonly contextOccupancy?: SessionContextOccupancy;
    readonly composer: ComposerDraftSnapshot;
}
export interface SessionSummarySnapshot {
    readonly sessionKey: SessionKey;
    readonly remoteSessionId: string;
    readonly title?: string;
    readonly phase: SessionPhase;
    readonly pendingInteractionCount: number;
}
export interface SessionMetaSnapshot {
    readonly sessionKey: SessionKey;
    readonly remoteSessionId: string;
    readonly title?: string;
    readonly cwd?: string;
    readonly phase: SessionPhase;
    readonly activeTurnId: string | null;
    readonly cancellingFenceCount: number;
    readonly configOptions: readonly SessionConfigOption[];
    readonly hasPendingInteractions: boolean;
    readonly hasStreamingMessages: boolean;
}
export interface StoreHeaderSnapshot {
    readonly mutationSeq: number;
    readonly connectionPhase: ConnectionPhase;
    readonly protocolVersion: 1 | 2 | null;
    readonly agentName?: string;
    readonly activeSessionKey: SessionKey | null;
    readonly sessionSummaries: readonly SessionSummarySnapshot[];
}
export interface StoreSnapshot {
    readonly mutationSeq: number;
    readonly connectionPhase: ConnectionPhase;
    readonly protocolVersion: 1 | 2 | null;
    readonly agentName?: string;
    readonly activeSessionKey: SessionKey | null;
    readonly sessions: readonly SessionSnapshot[];
}
export type DiagnosticCode = "COMPOSER_ACTION_STALE" | "INTERACTION_LIMIT" | "CANCEL_ACK_TIMEOUT" | "UNCORRELATED_IDLE_IGNORED" | "STALE_SESSION_STATE" | "COLLECTION_TRUNCATED" | "HISTORY_EVICTED";
export type LifecycleEvent = {
    readonly type: "phase_changed";
    readonly connectionPhase: ConnectionPhase;
    readonly sessionKey?: SessionKey;
    readonly sessionPhase?: SessionPhase;
} | {
    readonly type: "session_selected";
    readonly sessionKey: SessionKey | null;
} | {
    readonly type: "turn_started";
    readonly sessionKey: SessionKey;
    readonly turnId: string;
} | {
    readonly type: "turn_settled";
    readonly sessionKey: SessionKey;
    readonly turnId: string;
    readonly status: "completed" | "cancelled" | "failed";
    readonly stopReason?: string;
} | {
    readonly type: "interaction_added";
    readonly sessionKey: SessionKey;
    readonly interaction: PendingInteraction;
} | {
    readonly type: "interaction_resolved";
    readonly sessionKey: SessionKey;
    readonly interactionId: string;
} | {
    readonly type: "gap_updated";
    readonly sessionKey: SessionKey;
    readonly gap: SessionGapItem;
} | {
    readonly type: "error";
    readonly error: SessionError;
    readonly sessionKey?: SessionKey;
} | {
    readonly type: "diagnostic";
    readonly code: DiagnosticCode;
    readonly sessionKey?: SessionKey;
    readonly sessionId?: string;
    readonly detail?: string;
};
export type ViewScope = {
    readonly kind: "active-session";
} | {
    readonly kind: "session";
    readonly sessionKey: SessionKey;
} | {
    readonly kind: "pinned-turn";
    readonly sessionKey: SessionKey;
    readonly turnId: string;
};
export { defaultFrameScheduler, type FrameScheduler } from "./scheduler.js";
export interface ViewFlushBatch {
    readonly mutationSeq: number;
    readonly session: SessionSnapshot | null;
    readonly activeSessionKey: SessionKey | null;
    readonly sessionSummaries: readonly SessionSummarySnapshot[];
    readonly connectionPhase: ConnectionPhase;
    readonly dirtyItems: ReadonlySet<string>;
    readonly sessionChromeDirty: boolean;
}
export interface SessionViewSink {
    onHydrate(session: SessionSnapshot | null, store: StoreHeaderSnapshot, mutationSeq: number): void;
    onFlush(batch: ViewFlushBatch): void;
}
export interface AttachedViewHandle {
    readonly scope: ViewScope;
    setScope(nextScope: ViewScope): void;
    flushNow(): void;
    detach(): void;
}
export type PendingInteractionInput = PendingInteraction extends infer U ? U extends PendingInteraction ? Omit<U, "id"> & {
    readonly id?: string;
} : never : never;
export interface TurnSubmission {
    readonly sessionKey: SessionKey;
    readonly turnId: string;
    readonly dispatched: Promise<void>;
    readonly settled: Promise<{
        readonly status: "completed" | "cancelled" | "failed";
        readonly stopReason?: string;
    }>;
}
export type OnRespondInteractionHandler = (params: {
    readonly sessionKey: SessionKey;
    readonly interactionId: string;
    readonly interaction: PendingInteraction;
    readonly resolution: InteractionResolution;
}) => void | InteractionResolution | Promise<void | InteractionResolution>;
export interface ExternalInteractionSettlementInput {
    readonly sessionKey?: SessionKey;
    readonly interactionId: string;
    readonly outcome?: InteractionOutcome;
    readonly selectedOption?: {
        readonly id: string;
        readonly name: string;
    };
    readonly resolution?: InteractionResolution;
}
export interface RespondInteractionParams {
    readonly sessionKey: SessionKey;
    readonly interactionId: string;
    readonly expectedTurnId?: string;
    readonly expectedRegistrationId?: string;
    readonly resolution: InteractionResolution;
}
export interface ConversationStoreOptions {
    maxSessions?: number;
    maxItemsPerSession?: number;
    maxCharsPerSession?: number;
    maxNoticesPerSession?: number;
    maxCollectionItems?: number;
    maxPendingInteractions?: number;
    maxItemChars?: number;
    maxToolOutputChars?: number;
    maxToolLifetimeChars?: number;
    maxDraftChars?: number;
    maxSingleImageBytes?: number;
    maxSingleFileBytes?: number;
    allowFiles?: boolean;
    maxAttachmentsPerDraft?: number;
    maxSentImagePreviews?: number;
    maxTransportFrameChars?: number;
    interactionSubmitTimeoutMs?: number;
    onRespondInteraction?: OnRespondInteractionHandler;
}
export interface SessionStore {
    readonly isDestroyed: boolean;
    readonly mutationSeq: number;
    readonly connectionPhase: ConnectionPhase;
    readonly activeSessionKey: SessionKey | null;
    getSnapshot(): StoreSnapshot;
    getHeaderSnapshot(): StoreHeaderSnapshot;
    getSessionSummaries(): readonly SessionSummarySnapshot[];
    getSessionMeta(sessionKey: SessionKey): SessionMetaSnapshot | null;
    getSessionSnapshot(sessionKey: SessionKey, pinnedTurnId?: string): SessionSnapshot | null;
    findSessionKeyByRemoteId(remoteSessionId: string): SessionKey | null;
    onLifecycle(listener: (event: LifecycleEvent) => void): () => void;
    attachView(params: {
        scope: ViewScope;
        sink: SessionViewSink;
        scheduler?: FrameScheduler;
    }): AttachedViewHandle;
    setConnectionState(params: {
        phase: ConnectionPhase;
        protocolVersion?: 1 | 2 | null;
        agentName?: string;
    }): void;
    reserveSessionSlot(): () => void;
    createSession(params: {
        remoteSessionId: string;
        title?: string;
        cwd?: string;
        historyGap?: boolean;
        configOptions?: readonly SessionConfigOption[];
        commands?: readonly SessionCommandDescriptor[];
        select?: boolean;
    }): SessionKey;
    rebindRemoteSessionId(sessionKey: SessionKey, nextRemoteSessionId: string): void;
    removeSession(sessionKey: SessionKey): void;
    selectSession(sessionKey: SessionKey | null): void;
    setSessionPhase(sessionKey: SessionKey, phase: SessionPhase): void;
    setSessionTitle(sessionKey: SessionKey, title: string | undefined): void;
    setSessionCanSteer(sessionKey: SessionKey, canSteer: boolean): void;
    setTruncatedTurnOutput(sessionKey: SessionKey, turnId: string, info: TruncatedTurnOutputInfo | null): void;
    setCancellingFence(sessionKey: SessionKey, count: number): void;
    setConfigOptions(sessionKey: SessionKey, options: readonly SessionConfigOption[]): void;
    setCommands(sessionKey: SessionKey, commands: readonly SessionCommandDescriptor[]): void;
    setSessionTelemetry(sessionKey: SessionKey, telemetry: {
        readonly usage?: SessionTokenUsage;
        readonly contextOccupancy?: SessionContextOccupancy;
    }): void;
    beginTurn(params: {
        sessionKey: SessionKey;
        turnId?: string;
        userText?: string;
        attachments?: readonly ComposerAttachment[];
        startedAt?: number;
    }): {
        turnId: string;
        userMessageId: string | null;
    };
    appendMessageDelta(params: {
        sessionKey: SessionKey;
        role: "user" | "assistant" | "thought";
        delta: string;
        turnId?: string;
        messageId?: string;
        timestampMs?: number;
    }): string;
    upsertMessageSegment(params: {
        sessionKey: SessionKey;
        turnId: string;
        segmentId: string;
        role: "assistant" | "thought";
        mode: "append" | "replace";
        text: string;
        streaming?: boolean;
        isClosing?: boolean;
        timestampMs?: number;
        insertBeforeItemId?: string;
    }): string | null;
    updateTurnMetadata(params: {
        sessionKey: SessionKey;
        turnId: string;
        startedAt?: number;
        completedAt?: number;
        stopReason?: string;
        diagnostic?: string;
        deliveryUncertain?: boolean;
        closingSegmentId?: string;
    }): void;
    replaceTurnUserText(params: {
        sessionKey: SessionKey;
        turnId: string;
        text: string;
    }): string;
    replaceTurnAssistantText(params: {
        sessionKey: SessionKey;
        turnId: string;
        text: string;
        streaming?: boolean;
    }): string;
    appendTurnAssistantSlice?(params: {
        sessionKey: SessionKey;
        turnId: string;
        slice: string;
        streaming?: boolean;
    }): string;
    readTurnAssistantText?(sessionKey: SessionKey, turnId: string): string | undefined;
    readMessageSegmentText?(sessionKey: SessionKey, turnId: string, segmentId: string): string | undefined;
    removeMessageSegment?(sessionKey: SessionKey, turnId: string, segmentId: string): boolean;
    hasRetainedTurn?(sessionKey: SessionKey, turnId: string): boolean;
    replaceMessageText(params: {
        sessionKey: SessionKey;
        role: "user" | "assistant" | "thought";
        text: string;
        messageId?: string;
        turnId?: string;
        streaming?: boolean;
        clearIfEmpty?: boolean;
    }): string | null;
    removeItem(sessionKey: SessionKey, itemId: string): boolean;
    abortTurn(params: {
        sessionKey: SessionKey;
        turnId: string;
        userMessageId?: string | null;
    }): void;
    clearSessionTranscript(sessionKey: SessionKey): void;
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
        deliveryUncertain?: boolean;
        closingSegmentId?: string;
        startedAt?: number;
        completedAt?: number;
        usage?: SessionTokenUsage;
        nextSessionPhase?: SessionPhase;
    }): void;
    registerInteraction(params: {
        sessionKey: SessionKey;
        interaction: PendingInteractionInput;
    }): {
        readonly accepted: boolean;
        readonly interactionId: string;
        readonly registrationId: string;
        readonly resolution: Promise<InteractionResolution>;
    };
    respondInteraction(params: RespondInteractionParams): void;
    pauseInteractionTimer(sessionKey: SessionKey, interactionId: string, nowMs?: number, expectedRegistrationId?: string): boolean;
    resumeInteractionTimer(sessionKey: SessionKey, interactionId: string, nowMs?: number, expectedRegistrationId?: string): boolean;
    holdInteractionTimer(sessionKey: SessionKey, interactionId: string, expectedRegistrationId?: string): boolean;
    getInteractionState?(sessionKey: SessionKey, interactionId: string, registrationId?: string): "pending" | "expired" | "settled" | "missing";
    completeElicitationById(elicitationId: string): boolean;
    settleExternalInteraction(params: ExternalInteractionSettlementInput): boolean;
    revokeInteraction(interactionId: string, wireCancelResolution?: InteractionResolution, sessionKey?: SessionKey): boolean;
    revokeSessionInteractions(sessionKey: SessionKey): number;
    emitDiagnostic(params: {
        code: DiagnosticCode;
        sessionKey?: SessionKey;
        sessionId?: string;
        detail?: string;
    }): void;
    emitError(error: SessionError, sessionKey?: SessionKey): void;
    destroy(): void;
}
export interface ConversationStore extends SessionStore {
    readonly composer: ComposerManager;
    runComposerAction(sessionKey: SessionKey, action: ComposerActionFn): Promise<boolean>;
}
type InternalTranscriptItem = {
    kind: "message";
    id: string;
    role: "user" | "assistant" | "thought";
    turnId: string | undefined;
    segmentId: string | undefined;
    buffer: TailBuffer;
    contentRevision: number;
    streaming: boolean;
    attachments: ComposerAttachment[];
    cachedSnapshot: SessionMessageItem | null;
} | {
    kind: "tool";
    id: string;
    record: MutableToolRecord;
} | {
    kind: "plan";
    id: string;
    turnId: string | undefined;
    entries: PlanEntryItem[];
    cachedSnapshot: SessionPlanItem | null;
};
interface InternalSessionState {
    readonly sessionKey: SessionKey;
    remoteSessionId: string;
    title: string | undefined;
    cwd: string | undefined;
    phase: SessionPhase;
    historyGap: boolean;
    gap: {
        id: string;
        omittedItems: number;
        omittedEvents: number;
        evictedTools: EvictedToolSummary[];
    };
    activeTurnId: string | null;
    cancellingFenceCount: number;
    items: InternalTranscriptItem[];
    totalRetainedItemCount: number;
    retainedChars: number;
    turnItemCounts: Map<string, number>;
    sessionMutationSeq: number;
    pinnedSnapshotCache: Map<string, {
        readonly seq: number;
        readonly snap: SessionSnapshot;
    }>;
    itemById: Map<string, InternalTranscriptItem>;
    segmentsByTurn: Map<string, Map<string, Extract<InternalTranscriptItem, {
        kind: "message";
    }>>>;
    toolsByCallId: Map<string, MutableToolRecord>;
    topLevelToolItemByCallId: Map<string, InternalTranscriptItem>;
    provisionalChildrenByParentCallId: Map<string, Set<string>>;
    registrationOutcomes: Map<string, InteractionOutcome>;
    lastStreamMessageIds: {
        user: string | null;
        assistant: string | null;
        thought: string | null;
    };
    notices: SessionNoticeItem[];
    cachedNoticesArray: readonly SessionNoticeItem[] | null;
    settledInteractions: SettledInteractionItem[];
    cachedSettledInteractions: readonly SettledInteractionItem[] | null;
    cachedPendingInteractions: readonly PendingInteraction[] | null;
    configOptions: readonly SessionConfigOption[];
    commands: readonly SessionCommandDescriptor[];
    turns: Map<string, TurnRecordSnapshot>;
    cachedTurnsArray: readonly TurnRecordSnapshot[] | null;
    canSteer: boolean;
    truncatedTurnOutputs: Map<string, TruncatedTurnOutputInfo>;
    cachedTruncatedRecord: Record<string, TruncatedTurnOutputInfo> | undefined | null;
    cachedItemsArray: readonly TranscriptItem[] | null;
    cachedSnapshot: SessionSnapshot | null;
    usage: SessionTokenUsage | undefined;
    contextOccupancy: SessionContextOccupancy | undefined;
    lastSelectedOrder: number;
}
interface ComposerHook {
    ensureSession(sessionKey: SessionKey): void;
    getSnapshot(sessionKey: SessionKey): ComposerDraftSnapshot;
    deleteSession(sessionKey: SessionKey): void;
    releaseSentImagesForItem(sessionKey: SessionKey, itemId: string): void;
    destroy(): void;
}
export declare function createStoreInternal<THook extends ComposerHook | null>(options: ConversationStoreOptions & {
    singleSessionKey?: SessionKey;
    onMutate?: () => void;
    onInteractionResolved?: (id: string, resolution: InteractionResolution) => void;
}, makeComposer?: (hooks: Pick<ComposerManagerOptions, "isSessionAlive" | "onDraftChanged" | "onSentImageEvicted" | "onDiagnostic">) => THook): {
    store: SessionStore;
    composerHook: THook;
    requireSession(sessionKey: SessionKey): InternalSessionState;
};
