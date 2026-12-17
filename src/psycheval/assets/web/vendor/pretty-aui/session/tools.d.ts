import { type TailBuffer } from "./buffer.js";
export declare const MAX_TOOL_DEPTH = 8;
export type ToolStatus = "preparing" | "pending" | "in_progress" | "completed" | "failed" | "stopped" | "auto_denied";
export declare function normalizeToolStatus(raw: string | undefined): {
    readonly status: ToolStatus;
    readonly rawStatus?: string;
};
export declare function isToolStatusActive(status: ToolStatus): boolean;
export interface ToolSearchMatch {
    readonly line?: number;
    readonly column?: number;
    readonly preview: string;
}
export interface ToolSearchFileGroup {
    readonly path: string;
    readonly matches: readonly ToolSearchMatch[];
}
export interface ToolWebCitation {
    readonly title: string;
    readonly url: string;
    readonly snippet?: string;
}
export interface ToolQuestionSummaryItem {
    readonly id?: string;
    readonly header?: string;
    readonly question: string;
    readonly answerSummary?: string;
    readonly redacted?: boolean;
}
export type ToolPresentation = {
    readonly kind: "diff";
    readonly path: string;
    readonly oldText?: string;
    readonly newText: string;
    readonly addedLines?: number;
    readonly removedLines?: number;
} | {
    readonly kind: "terminal";
    readonly command?: string;
    readonly cwd?: string;
    readonly exitCode?: number | null;
    readonly signal?: string;
    readonly background?: boolean;
} | {
    readonly kind: "read";
    readonly path: string;
    readonly startLine?: number;
    readonly endLine?: number;
    readonly totalLines?: number;
} | {
    readonly kind: "search";
    readonly query: string;
    readonly glob?: string;
    readonly totalMatches?: number;
    readonly fileGroups?: readonly ToolSearchFileGroup[];
} | {
    readonly kind: "web";
    readonly mode: "search" | "fetch";
    readonly queryOrUrl: string;
    readonly citations?: readonly ToolWebCitation[];
} | {
    readonly kind: "code";
    readonly language?: string;
    readonly code: string;
} | {
    readonly kind: "question";
    readonly questions: readonly ToolQuestionSummaryItem[];
} | {
    readonly kind: "io";
    readonly inputJson?: string;
    readonly outputJson?: string;
} | {
    readonly kind: "generic";
};
export type SupplementaryBlock = {
    readonly kind: "text";
    readonly text: string;
} | {
    readonly kind: "link";
    readonly title: string;
    readonly uri: string;
} | {
    readonly kind: "location";
    readonly path: string;
    readonly line?: number;
};
export interface SessionToolUpdateInput {
    readonly toolCallId: string;
    readonly parentCallId?: string;
    readonly turnId?: string;
    readonly title?: string;
    readonly toolKind?: string;
    readonly status?: ToolStatus;
    readonly rawStatus?: string;
    readonly startedAt?: number;
    readonly completedAt?: number;
    readonly locations?: readonly string[];
    readonly inputText?: string;
    readonly outputMode?: "append" | "replace";
    readonly outputText?: string;
    readonly presentation?: ToolPresentation;
    readonly supplementary?: readonly SupplementaryBlock[];
}
export interface SessionToolItem {
    readonly kind: "tool";
    readonly id: string;
    readonly toolCallId: string;
    readonly parentCallId?: string;
    readonly turnId?: string;
    readonly title: string;
    readonly toolKind?: string;
    readonly status: ToolStatus;
    readonly rawStatus?: string;
    readonly startedAt?: number;
    readonly completedAt?: number;
    readonly locations: readonly string[];
    readonly inputText?: string;
    readonly outputMode: "append" | "replace";
    readonly outputText: string;
    readonly outputEpoch?: number;
    readonly outputStartOffset?: number;
    readonly outputOffset?: number;
    readonly copyText: string;
    readonly outputTruncated: boolean;
    readonly outputLifetimeCapped: boolean;
    readonly presentation: ToolPresentation;
    readonly supplementary: readonly SupplementaryBlock[];
    readonly subCalls: readonly SessionToolItem[];
}
export type ToolUpdateInput = SessionToolUpdateInput;
export type ToolCallSnapshot = SessionToolItem;
export interface MutableToolRecord {
    readonly id: string;
    readonly toolCallId: string;
    readonly parentCallId: string | undefined;
    readonly turnId: string | undefined;
    readonly title: string;
    readonly toolKind: string | undefined;
    readonly status: ToolStatus;
    readonly rawStatus: string | undefined;
    readonly startedAt: number | undefined;
    readonly completedAt: number | undefined;
    readonly locations: readonly string[];
    readonly outputBuffer: TailBuffer;
    readonly ownRetainedChars: number;
    readonly subCalls: readonly MutableToolRecord[];
    parentRecord: MutableToolRecord | null;
    applyUpdate(patch: SessionToolUpdateInput): void;
    attachSubCall(child: MutableToolRecord): boolean;
    detachSubCall(childCallId: string): boolean;
    invalidateSnapshot(): void;
    snapshot(): SessionToolItem;
}
export declare function createMutableToolRecord(id: string, input: SessionToolUpdateInput, windowChars?: number, lifetimeChars?: number): MutableToolRecord;
export declare const MutableToolRecord: {
    new (id: string, input: SessionToolUpdateInput, windowChars?: number, lifetimeChars?: number): MutableToolRecord;
};
