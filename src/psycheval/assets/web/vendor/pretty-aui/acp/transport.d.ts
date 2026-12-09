
export declare const DEFAULT_MAX_MESSAGE_BYTES = 2097152;
export type AcpProtocolVersion = 1 | 2;
export type AcpProtocolPolicy = "auto" | AcpProtocolVersion;
export interface AcpWireStream {
    readonly readable: ReadableStream<unknown>;
    readonly writable: WritableStream<unknown>;
}
export interface AcpConnectorOpenContext {
    readonly protocol: AcpProtocolVersion;
    readonly attempt: number;
    readonly signal: AbortSignal;
}
export interface AcpConnector {
    readonly maxMessageBytes: number;
    open(context: AcpConnectorOpenContext): Promise<AcpWireStream> | AcpWireStream;
}
export interface WebSocketLike {
    readonly readyState: number;
    binaryType?: string;
    send(data: string): void;
    close(code?: number, reason?: string): void;
    addEventListener(type: string, listener: (event: unknown) => void, options?: {
        once?: boolean;
    }): void;
    removeEventListener(type: string, listener: (event: unknown) => void): void;
}
export type WebSocketConstructorLike = new (url: string, protocols?: string | string[]) => WebSocketLike;
export interface WebSocketConnectorOptions {
    readonly protocols?: readonly string[];
    readonly maxMessageBytes?: number;
    readonly WebSocket?: WebSocketConstructorLike;
}
export declare function resolveMaxMessageBytes(value: number | undefined): number;
/**
 * Direct raw-frame WebSocket ACP connector:
 * - Rejects binary frames on text JSON-RPC connections.
 * - Enforces `O(1)` frame length admission (`data.length <= maxMessageBytes`) before `JSON.parse`.
 * - Serializes outbound messages once (`JSON.stringify`), checks `json.length <= maxMessageBytes` in `O(1)`, and sends directly over `ws.send`.
 */
export declare function createWebSocketConnector(url: string, options?: WebSocketConnectorOptions): AcpConnector;
