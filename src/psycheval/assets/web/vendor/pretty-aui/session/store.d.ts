import { SessionError, type ComposerActionFn, type ComposerAttachment, type ComposerDraftSnapshot, type ComposerManager, type SessionKey } from "./composer.js";
import { type InteractionResolution, type PendingInteraction } from "./interaction.js";
import { DEFAULT_MAX_NOTICES_PER_SESSION } from "./notices.js";
import { type FrameScheduler } from "./scheduler.js";
import { type SessionToolItem, type SessionToolUpdateInput } from "./tools.js";
export { DEFAULT_MAX_NOTICES_PER_SESSION };
export declare const DEFAULT_MAX_SESSIONS = 16;
export declare const DEFAULT_MAX_ITEMS_PER_SESSION = 1000;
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
    readonly options?: readonly {
        readonly id: string;
        readonly name: string;
        readonly description?: string;
    }[];
}
export interface SessionCommandDescriptor {
    readonly name: string;
    readonly description?: string;
    readonly inputHint?: string;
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
    readonly text: string;
    readonly contentRevision: number;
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
    readonly turns: readonly TurnRecordSnapshot[];
    readonly composer: ComposerDraftSnapshot;
}
export interface SessionSummarySnapshot {
    readonly sessionKey: SessionKey;
    readonly remoteSessionId: string;
    readonly title?: string;
    readonly phase: SessionPhase;
    readonly pendingInteractionCount: number;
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
export declare const DirtyMask: {
    readonly NONE: 0;
    readonly TEXT: number;
    readonly STATUS: number;
    readonly META: number;
    readonly CHROME: number;
    readonly STRUCTURE: number;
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
    readonly dirtyItems: ReadonlyMap<string, number>;
    readonly sessionDirtyMask: number;
}
export interface SessionViewSink {
    onHydrate(session: SessionSnapshot | null, store: StoreSnapshot, mutationSeq: number): void;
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
export interface ConversationStoreOptions {
    maxSessions?: number;
    maxItemsPerSession?: number;
    maxNoticesPerSession?: number;
    maxCollectionItems?: number;
    maxPendingInteractions?: number;
    maxItemChars?: number;
    maxToolOutputChars?: number;
    maxToolLifetimeChars?: number;
    maxSingleImageBytes?: number;
    maxAttachmentsPerDraft?: number;
    maxSentImagePreviews?: number;
}
export interface SessionStore {
    readonly isDestroyed: boolean;
    readonly mutationSeq: number;
    getSnapshot(): StoreSnapshot;
    getSessionSummaries(): readonly SessionSummarySnapshot[];
    getSessionSnapshot(sessionKey: SessionKey): SessionSnapshot | null;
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
    setCancellingFence(sessionKey: SessionKey, count: number): void;
    setConfigOptions(sessionKey: SessionKey, options: readonly SessionConfigOption[]): void;
    setCommands(sessionKey: SessionKey, commands: readonly SessionCommandDescriptor[]): void;
    beginTurn(params: {
        sessionKey: SessionKey;
        turnId?: string;
        userText?: string;
        attachments?: readonly ComposerAttachment[];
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
    }): string;
    replaceTurnAssistantText(params: {
        sessionKey: SessionKey;
        turnId: string;
        text: string;
        streaming?: boolean;
    }): string;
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
        nextSessionPhase?: SessionPhase;
    }): void;
    registerInteraction(params: {
        sessionKey: SessionKey;
        interaction: PendingInteractionInput;
    }): {
        readonly accepted: boolean;
        readonly interactionId: string;
        readonly resolution: Promise<InteractionResolution>;
    };
    respondInteraction(params: {
        sessionKey: SessionKey;
        interactionId: string;
        expectedTurnId?: string;
        resolution: InteractionResolution;
    }): void;
    completeElicitationById(elicitationId: string): boolean;
    revokeInteraction(interactionId: string, wireCancelResolution?: InteractionResolution, sessionKey?: SessionKey): boolean;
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
export declare function createSessionStore(options?: ConversationStoreOptions): SessionStore;
export declare function createConversationStore(options?: ConversationStoreOptions): ConversationStore;
