
import { type SessionKey } from "../session/composer.js";
import { type ContentBlock, type ConversationStore, type ConversationStoreOptions, type TurnSubmission } from "../session/store.js";
import { type AcpConnector, type AcpProtocolPolicy, type AcpProtocolVersion } from "./transport.js";
export declare const DEFAULT_CANCEL_ACK_TIMEOUT_MS = 15000;
export interface AcpClientInfo {
    readonly name: string;
    readonly version: string;
    readonly title?: string;
}
export type AcpMcpServer = {
    readonly type: "stdio";
    readonly name: string;
    readonly command: string;
    readonly args?: readonly string[];
    readonly env?: readonly {
        readonly name: string;
        readonly value: string;
    }[];
} | {
    readonly type: "http" | "sse";
    readonly name: string;
    readonly url: string;
    readonly headers?: readonly {
        readonly name: string;
        readonly value: string;
    }[];
};
export interface AcpSessionOptions {
    readonly cwd: string;
    readonly additionalDirectories?: readonly string[];
    readonly mcpServers?: readonly AcpMcpServer[];
}
export interface AcpSessionSummary {
    readonly sessionId: string;
    readonly title?: string;
    readonly updatedAt?: string;
    readonly cwd?: string;
}
export interface AcpSessionListPage {
    readonly sessions: readonly AcpSessionSummary[];
    readonly nextCursor?: string;
}
export interface AcpAuthMethod {
    readonly id: string;
    readonly name: string;
    readonly description?: string;
    readonly type: string;
}
export interface AcpPromptCapabilities {
    readonly image: boolean;
    readonly audio: boolean;
    readonly embeddedContext: boolean;
}
export interface AcpCapabilities {
    readonly listSessions: boolean;
    readonly loadSession: boolean;
    readonly resumeSession: boolean;
    readonly closeSession: boolean;
    readonly deleteSession: boolean;
}
export interface AcpHostHooks {
    readonly terminalAuth?: (method: AcpAuthMethod) => Promise<void>;
}
export interface AcpControllerOptions {
    readonly connector: AcpConnector;
    readonly store?: ConversationStore;
    readonly limits?: ConversationStoreOptions;
    readonly protocol?: AcpProtocolPolicy;
    readonly clientInfo?: AcpClientInfo;
    readonly defaultSession?: AcpSessionOptions;
    readonly newSessionMode?: string;
    readonly modelPreference?: string;
    readonly allowAuthentication?: boolean;
    readonly cancelAckTimeoutMs?: number;
    readonly host?: AcpHostHooks;
}
export type AcpEmbeddedResourceContents = {
    readonly uri: string;
    readonly mimeType?: string;
    readonly text: string;
} | {
    readonly uri: string;
    readonly mimeType?: string;
    readonly blob: string;
};
export interface AcpEmbeddedResourceBlock {
    readonly type: "resource";
    readonly resource: AcpEmbeddedResourceContents;
}
export type AcpContentBlock = ContentBlock | AcpEmbeddedResourceBlock;
export interface AcpController {
    readonly store: ConversationStore;
    readonly protocolVersion: AcpProtocolVersion | null;
    readonly authMethods: readonly AcpAuthMethod[];
    readonly capabilities: AcpCapabilities;
    readonly promptCapabilities: AcpPromptCapabilities;
    connect(): Promise<void>;
    reconnect(options?: {
        readonly preserveSessions?: boolean;
    }): Promise<void>;
    newSession(options?: AcpSessionOptions, select?: boolean): Promise<SessionKey>;
    openSession(remoteSessionId: string, options?: AcpSessionOptions & {
        readonly history?: "all" | "none";
        readonly select?: boolean;
    }): Promise<SessionKey>;
    closeSession(sessionKey: SessionKey): Promise<void>;
    deleteSession(remoteSessionId: string): Promise<void>;
    listSessions(cwd?: string, cursor?: string): Promise<AcpSessionListPage>;
    selectSession(sessionKey: SessionKey): void;
    /**
     * Unblocks a wedged `cancelling` or errored session without `reconnect()` and
     * without disturbing concurrent background sessions.
     */
    resetSession(sessionKey: SessionKey, options?: AcpSessionOptions): Promise<SessionKey>;
    send(sessionKey: SessionKey, explicitBlocks?: readonly AcpContentBlock[]): TurnSubmission;
    interrupt(sessionKey: SessionKey, turnId?: string): Promise<void>;
    setConfigOption(sessionKey: SessionKey, configId: string, value: string | boolean): Promise<void>;
    authenticate(methodId: string): Promise<void>;
    logout(): Promise<void>;
    destroy(): Promise<void>;
}
export declare function createAcpController(options: AcpControllerOptions): AcpController;
