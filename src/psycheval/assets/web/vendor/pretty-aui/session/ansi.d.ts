export declare const MAX_ANSI_COLUMNS = 4096;
export type AnsiSemanticSlot = "muted" | "danger" | "success" | "warn" | "info" | "done" | "teal" | "primary";
export interface AnsiSpan {
    readonly text: string;
    readonly inverse?: boolean;
    readonly fgSlot?: AnsiSemanticSlot;
    readonly fgColor?: string;
    readonly bgColor?: string;
    readonly bold?: boolean;
    readonly dim?: boolean;
    readonly italic?: boolean;
    readonly underline?: boolean;
    readonly strikethrough?: boolean;
}
export interface AnsiLine {
    readonly id: number;
    readonly spans: readonly AnsiSpan[];
}
export interface AnsiTerminalSnapshot {
    readonly lines: readonly AnsiLine[];
    readonly droppedLines: number;
    readonly revision: number;
}
export interface AnsiTerminalBufferOptions {
    readonly maxLines?: number;
}
export interface AnsiTerminalBuffer {
    readonly maxLines: number;
    readonly lineCount: number;
    readonly droppedLines: number;
    readonly revision: number;
    readonly committedLineCount: number;
    readLines(startIndex: number): readonly AnsiLine[];
    append(delta: string): void;
    replace(text: string): void;
    clear(): void;
    snapshot(): AnsiTerminalSnapshot;
}
export declare function parseAnsiText(text: string): readonly AnsiLine[];
export declare function stripAnsi(text: string): string;
export declare function createAnsiTerminalBuffer(options?: AnsiTerminalBufferOptions): AnsiTerminalBuffer;
