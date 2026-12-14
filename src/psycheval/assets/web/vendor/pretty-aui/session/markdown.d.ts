export declare const MAX_INLINE_OPEN_UNITS = 2048;
export type MarkdownTableAlign = "left" | "center" | "right" | null;
export type MarkdownInlineToken = {
    readonly type: "file-link";
    readonly label: string;
    readonly uri: string;
} | {
    readonly type: "text";
    readonly text: string;
} | {
    readonly type: "code";
    readonly text: string;
} | {
    readonly type: "math-inline";
    readonly tex: string;
    readonly display?: boolean;
} | {
    readonly type: "strong";
    readonly children: readonly MarkdownInlineToken[];
} | {
    readonly type: "em";
    readonly children: readonly MarkdownInlineToken[];
} | {
    readonly type: "del";
    readonly children: readonly MarkdownInlineToken[];
} | {
    readonly type: "link";
    readonly label: string;
    readonly href: string;
} | {
    readonly type: "wikilink";
    readonly target: string;
    readonly display: string | null;
} | {
    readonly type: "br";
};
export type MarkdownBlock = {
    readonly id: string;
    readonly type: "heading";
    readonly level: 1 | 2 | 3 | 4 | 5 | 6;
    readonly inlines: readonly MarkdownInlineToken[];
} | {
    readonly id: string;
    readonly type: "paragraph";
    readonly inlines: readonly MarkdownInlineToken[];
} | {
    readonly id: string;
    readonly type: "code";
    readonly language: string;
    readonly code: string;
    readonly closed: boolean;
} | {
    readonly id: string;
    readonly type: "math-block";
    readonly tex: string;
    readonly closed: boolean;
} | {
    readonly id: string;
    readonly type: "blockquote";
    readonly inlines: readonly MarkdownInlineToken[];
} | {
    readonly id: string;
    readonly type: "list";
    readonly ordered: boolean;
    readonly start: number;
    readonly items: readonly {
        readonly inlines: readonly MarkdownInlineToken[];
    }[];
} | {
    readonly id: string;
    readonly type: "table";
    readonly alignments: readonly MarkdownTableAlign[];
    readonly headers: readonly (readonly MarkdownInlineToken[])[];
    readonly rows: readonly (readonly (readonly MarkdownInlineToken[])[])[];
    readonly pendingRow?: readonly (readonly MarkdownInlineToken[])[];
} | {
    readonly id: string;
    readonly type: "hr";
};
export type MarkdownPatch = {
    readonly op: "upsert-block";
    readonly block: MarkdownBlock;
} | {
    readonly op: "append-code";
    readonly blockId: string;
    readonly textDelta: string;
} | {
    readonly op: "append-table-row";
    readonly blockId: string;
    readonly cells: readonly (readonly MarkdownInlineToken[])[];
} | {
    readonly op: "set-table-pending-row";
    readonly blockId: string;
    readonly cells: readonly (readonly MarkdownInlineToken[])[] | null;
} | {
    readonly op: "commit-block";
    readonly blockId: string;
    readonly block: MarkdownBlock;
};
export interface StreamingMarkdownOptions {
    enableWikilinks?: boolean;
    enableFileLinks?: boolean;
    enableMath?: boolean;
    isWorkspacePath?: (candidate: string) => boolean;
    idPrefix?: string;
}
export interface InlineMarkdownOptions {
    readonly enableWikilinks?: boolean;
    readonly enableFileLinks?: boolean;
    readonly enableMath?: boolean;
    readonly isWorkspacePath?: (candidate: string) => boolean;
}
export declare function tokenizeInlineMarkdown(text: string, options?: InlineMarkdownOptions): readonly MarkdownInlineToken[];
export interface StreamingMarkdownBuffer {
    readonly committedBlocks: readonly MarkdownBlock[];
    append(delta: string): MarkdownPatch[];
    finish(): MarkdownPatch[];
    getBlocksSnapshot(): readonly MarkdownBlock[];
    reset(): void;
}
export declare function createStreamingMarkdownBuffer(options?: StreamingMarkdownOptions): StreamingMarkdownBuffer;
export declare const StreamingMarkdownBuffer: {
    new (options?: StreamingMarkdownOptions): StreamingMarkdownBuffer;
};
