export declare const DEFAULT_MAX_ITEM_CHARS = 262144;
export declare const DEFAULT_MAX_TOOL_OUTPUT_CHARS = 262144;
export declare const DEFAULT_MAX_TOOL_LIFETIME_CHARS = 1048576;
export declare function sliceSurrogatePrefix(text: string, maxChars: number): string;
export declare function sliceSurrogateTail(text: string, maxChars: number): {
    text: string;
    truncated: boolean;
};
export interface TailBufferOptions {
    maxRetainedChars?: number;
    maxLifetimeChars?: number;
}
export interface TailBuffer {
    readonly maxRetainedChars: number;
    readonly maxLifetimeChars: number | null;
    readonly length: number;
    readonly lifetimeChars: number;
    readonly droppedChars: number;
    readonly epoch: number;
    readonly streamOffset: number;
    readonly truncated: boolean;
    readonly lifetimeCapped: boolean;
    append(delta: string): number;
    replace(nextText: string): void;
    trimToChars(targetMaxChars: number): number;
    clear(): void;
    toString(): string;
}
export declare function createTailBuffer(options?: TailBufferOptions): TailBuffer;
export declare const TailBuffer: {
    new (options?: TailBufferOptions): TailBuffer;
};
