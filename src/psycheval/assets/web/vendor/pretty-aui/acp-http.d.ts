
import { type AcpConnector } from "./acp/transport.js";
export interface StreamableHttpConnectorOptions {
    readonly headers?: Readonly<Record<string, string>>;
    readonly cookies?: "include" | "omit";
    readonly fetch?: typeof globalThis.fetch;
    readonly maxMessageBytes?: number;
}
/**
 * Isolated Streamable HTTP ACP connector (`@pretty-aui/acp/http`).
 * Enforces manual same-origin redirect verification (<= 5 redirects, rejecting browser
 * `opaqueredirect` and cross-origin `Location` headers) so authorization headers never cross origins.
 */
export declare function createStreamableHttpConnector(url: string, options?: StreamableHttpConnectorOptions): AcpConnector;
