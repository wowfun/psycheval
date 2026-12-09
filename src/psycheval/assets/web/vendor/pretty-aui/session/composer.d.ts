export type SessionKey = string;
export type SessionErrorCode = "INVALID_CONFIGURATION" | "PROTOCOL_VIOLATION" | "PROTOCOL_VERSION_MISMATCH" | "INITIALIZE_REJECTED" | "CAPABILITY_REQUIRED" | "AUTH_REQUIRED" | "SESSION_REJECTED" | "SESSION_LIMIT_REACHED" | "SESSION_NOT_FOUND" | "SESSION_BUSY" | "SESSION_CANCELLING" | "SESSION_WEDGED" | "TURN_INTERRUPTED" | "CONNECTION_CLOSED" | "RECONNECT_BLOCKED" | "STALE_INTERACTION" | "COMPOSER_LOCKED" | "IMAGE_BUDGET_EXCEEDED" | "INVALID_ATTACHMENT" | "CONTROLLER_DESTROYED";
export interface SessionErrorOptions {
    readonly cause?: unknown;
    readonly phase?: string;
    readonly protocol?: 1 | 2;
    readonly retryable?: boolean;
    readonly accepted?: boolean;
    readonly completionUnknown?: boolean;
}
export declare class SessionError extends Error {
    readonly code: SessionErrorCode;
    readonly phase?: string;
    readonly protocol?: 1 | 2;
    readonly retryable: boolean;
    readonly accepted: boolean;
    readonly completionUnknown: boolean;
    constructor(code: SessionErrorCode, message: string, options?: SessionErrorOptions);
}
export declare const DEFAULT_MAX_SINGLE_IMAGE_BYTES = 8388608;
export declare const DEFAULT_MAX_ATTACHMENTS_PER_DRAFT = 8;
export declare const DEFAULT_MAX_SENT_IMAGE_PREVIEWS = 32;
export interface ComposerAttachmentInput {
    readonly id?: string;
    readonly name: string;
    readonly mimeType: string;
    readonly byteLength: number;
    readonly dataBase64?: string;
    readonly previewUrl?: string;
    readonly revokePreview?: () => void;
}
export interface ComposerAttachment {
    readonly id: string;
    readonly name: string;
    readonly mimeType: string;
    readonly byteLength: number;
    readonly dataBase64?: string;
    readonly previewUrl?: string;
}
export interface RecoverableSubmission {
    readonly text: string;
    readonly attachments: readonly ComposerAttachment[];
    readonly errorCode: SessionErrorCode;
    readonly errorMessage: string;
}
export interface ComposerDraftSnapshot {
    readonly sessionKey: SessionKey;
    readonly text: string;
    readonly attachments: readonly ComposerAttachment[];
    readonly draftEpoch: number;
    readonly editRevision: number;
    readonly locked: boolean;
    readonly pendingActionCount: number;
    readonly recoverableSubmission: RecoverableSubmission | null;
}
export type ComposerActionFn = (context: {
    readonly sessionKey: SessionKey;
    readonly signal: AbortSignal;
}) => Promise<string | null | undefined>;
export interface ComposerManagerOptions {
    maxSingleImageBytes?: number;
    maxAttachmentsPerDraft?: number;
    maxSentImagePreviews?: number;
    isSessionAlive?: (sessionKey: SessionKey) => boolean;
    onDraftChanged?: (sessionKey: SessionKey) => void;
    onSentImageEvicted?: (sessionKey: SessionKey, itemId: string, attachmentId: string) => void;
    onDiagnostic?: (diag: {
        readonly code: "COMPOSER_ACTION_STALE";
        readonly sessionKey: SessionKey;
    }) => void;
}
export interface ComposerManager {
    readonly maxSingleImageBytes: number;
    readonly maxAttachmentsPerDraft: number;
    readonly maxSentImagePreviews: number;
    ensureSession(sessionKey: SessionKey): void;
    getSnapshot(sessionKey: SessionKey): ComposerDraftSnapshot;
    setText(sessionKey: SessionKey, nextText: string): void;
    canAcceptAttachment(sessionKey: SessionKey, meta: {
        readonly mimeType: string;
        readonly byteLength: number;
    }): {
        readonly ok: true;
    } | {
        readonly ok: false;
        readonly code: SessionErrorCode;
        readonly message: string;
    };
    addAttachment(sessionKey: SessionKey, input: ComposerAttachmentInput): ComposerAttachment;
    removeAttachment(sessionKey: SessionKey, attachmentId: string): boolean;
    restoreRecoverable(sessionKey: SessionKey): boolean;
    discardRecoverable(sessionKey: SessionKey): void;
    runAction(sessionKey: SessionKey, action: ComposerActionFn): Promise<boolean>;
    beginSend(sessionKey: SessionKey): {
        text: string;
        attachments: ComposerAttachment[];
        draftEpoch: number;
    };
    abortSend(sessionKey: SessionKey, failure?: {
        definitelyNotDelivered: boolean;
        moveToRecoverable?: boolean;
        errorCode: SessionErrorCode;
        errorMessage: string;
    }): void;
    commitSend(sessionKey: SessionKey, sentMessageItemId: string): ComposerAttachment[];
    resetDraft(sessionKey: SessionKey): void;
    deleteSession(sessionKey: SessionKey): void;
    releaseSentImagesForItem(sessionKey: SessionKey, itemId: string): void;
    destroy(): void;
}
export declare function createComposerManager(options?: ComposerManagerOptions): ComposerManager;
export declare const ComposerManager: {
    new (options?: ComposerManagerOptions): ComposerManager;
};
