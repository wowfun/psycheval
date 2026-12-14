import type { PendingInteraction } from "./interaction.js";
import type { SessionGapItem, SessionMessageItem, SessionNoticeItem, SessionPhase, SessionPlanItem, TranscriptItem, TurnRecordSnapshot } from "./store.js";
import { type SessionToolItem } from "./tools.js";
export type ToolCategory = "read" | "edit" | "write" | "search" | "terminal" | "web_search" | "web_fetch" | "agent" | "question" | "plan" | "mcp" | "notebook" | "diagnostics" | "other";
export interface ProcessCategoryCount {
    readonly category: ToolCategory;
    readonly count: number;
}
export interface ProcessActivitySummary {
    readonly kind: "thinking" | "tool";
    readonly category?: ToolCategory;
    readonly preparing?: boolean;
    readonly toolTitle?: string;
    readonly subject?: string;
}
export interface ProcessGroup {
    readonly kind: "process-group";
    readonly key: string;
    readonly turnId: string;
    readonly firstItemId: string;
    readonly items: readonly (SessionMessageItem | SessionToolItem | SessionPlanItem)[];
    readonly isStreaming: boolean;
    readonly hasFailure: boolean;
    readonly thoughtCount: number;
    readonly toolCount: number;
    readonly categoryCounts: readonly ProcessCategoryCount[];
    readonly activeActivity: ProcessActivitySummary | null;
    readonly startedAt?: number;
    readonly completedAt?: number;
    readonly durationMs?: number;
}
export type TurnEntry = {
    readonly kind: "user";
    readonly item: SessionMessageItem;
} | {
    readonly kind: "assistant";
    readonly item: SessionMessageItem;
} | ProcessGroup | {
    readonly kind: "plan";
    readonly item: SessionPlanItem;
} | {
    readonly kind: "notice";
    readonly item: SessionNoticeItem;
} | {
    readonly kind: "gap";
    readonly item: SessionGapItem;
};
export declare function isNormalTurnStopReason(stopReason: string | undefined): boolean;
export interface ProjectedTurn {
    readonly turnId: string;
    readonly turnIndex: number;
    readonly entries: readonly TurnEntry[];
    readonly userMessages: readonly SessionMessageItem[];
    readonly assistantMessages: readonly SessionMessageItem[];
    readonly closingAssistantItem?: SessionMessageItem;
    readonly processGroups: readonly ProcessGroup[];
    readonly isStreaming: boolean;
    readonly isNormalCompletion: boolean;
    readonly hasPendingInteraction: boolean;
    readonly deliveryUncertain?: boolean;
    readonly status?: TurnRecordSnapshot["status"];
    readonly stopReason?: string;
    readonly diagnostic?: string;
    readonly startedAt?: number;
    readonly firstTokenAt?: number;
    readonly completedAt?: number;
    readonly durationMs?: number;
}
export interface TurnRailItem {
    readonly turnId: string;
    readonly turnIndex: number;
    readonly label: string;
    readonly preview: string;
    readonly isStreaming: boolean;
    readonly hasFailure: boolean;
    readonly hasPendingInteraction: boolean;
    readonly toolCount: number;
}
export interface SessionViewSource {
    readonly sessionKey: string;
    readonly phase: SessionPhase;
    readonly activeTurnId?: string | null;
    readonly items: readonly TranscriptItem[];
    readonly notices: readonly SessionNoticeItem[];
    readonly pendingInteractions: readonly PendingInteraction[];
    readonly turns?: readonly TurnRecordSnapshot[];
}
export interface SessionTurnProjection {
    readonly sessionKey: string;
    readonly turns: readonly ProjectedTurn[];
    readonly leadingEntries: readonly TurnEntry[];
    readonly railItems: readonly TurnRailItem[];
}
export interface ProcessProjectionCacheEntry {
    readonly turnIndex: number;
    readonly isActiveRunning: boolean;
    readonly hasPendingInteraction: boolean;
    readonly turnMeta: TurnRecordSnapshot | undefined;
    readonly items: readonly TranscriptItem[];
    readonly notices: readonly SessionNoticeItem[];
    readonly projected: ProjectedTurn;
    readonly railItem: TurnRailItem;
}
export interface ProcessProjectionCache {
    /** @internal */
    readonly _byTurn: Map<string, ProcessProjectionCacheEntry>;
    /** @internal */
    _lastInput?: {
        readonly sessionKey: string;
        readonly phase: string;
        readonly activeTurnId: string | null | undefined;
        readonly items: readonly TranscriptItem[];
        readonly notices: readonly SessionNoticeItem[];
        readonly pendingInteractions: readonly PendingInteraction[];
        readonly turns: readonly TurnRecordSnapshot[] | undefined;
        readonly result: SessionTurnProjection;
    };
}
export declare function createProcessProjectionCache(): ProcessProjectionCache;
export declare function classifyToolCategory(tool: SessionToolItem): ToolCategory;
export declare function reasoningDisplayText(raw: string): string;
export declare function extractToolActivitySubject(tool: SessionToolItem): string | undefined;
export declare function projectSessionTurns(source: SessionViewSource, cache?: ProcessProjectionCache): SessionTurnProjection;
