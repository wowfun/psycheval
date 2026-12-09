import { type TailBuffer } from "./buffer.js";
export type ToolStatus = "pending" | "in_progress" | "completed" | "failed";
export type ToolPresentation = {
    readonly kind: "diff";
    readonly path: string;
    readonly oldText?: string;
    readonly newText: string;
} | {
    readonly kind: "terminal";
    readonly command?: string;
    readonly exitCode?: number | null;
} | {
    readonly kind: "read";
    readonly path: string;
    readonly startLine?: number;
    readonly endLine?: number;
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
    readonly turnId?: string;
    readonly title?: string;
    readonly toolKind?: string;
    readonly status?: ToolStatus;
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
    readonly turnId?: string;
    readonly title: string;
    readonly toolKind?: string;
    readonly status: ToolStatus;
    readonly locations: readonly string[];
    readonly inputText?: string;
    readonly outputMode: "append" | "replace";
    readonly outputText: string;
    readonly copyText: string;
    readonly outputTruncated: boolean;
    readonly outputLifetimeCapped: boolean;
    readonly presentation: ToolPresentation;
    readonly supplementary: readonly SupplementaryBlock[];
}
export interface MutableToolRecord {
    readonly id: string;
    readonly toolCallId: string;
    readonly turnId: string | undefined;
    readonly title: string;
    readonly toolKind: string | undefined;
    readonly status: ToolStatus;
    readonly locations: readonly string[];
    readonly outputBuffer: TailBuffer;
    applyUpdate(patch: SessionToolUpdateInput): void;
    snapshot(): SessionToolItem;
}
export declare function createMutableToolRecord(id: string, input: SessionToolUpdateInput, windowChars?: number, lifetimeChars?: number): MutableToolRecord;
export declare const MutableToolRecord: {
    new (id: string, input: SessionToolUpdateInput, windowChars?: number, lifetimeChars?: number): MutableToolRecord;
};
