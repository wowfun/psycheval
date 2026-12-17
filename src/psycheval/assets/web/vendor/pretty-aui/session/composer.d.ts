import { type SessionErrorCode } from "./errors.js";
export { SessionError, type SessionErrorCode, type SessionErrorOptions, } from "./errors.js";
export type SessionKey = string;
export declare const DEFAULT_MAX_DRAFT_CHARS = 262144;
export declare const DEFAULT_MAX_SINGLE_IMAGE_BYTES = 8388608;
export declare const DEFAULT_MAX_SINGLE_FILE_BYTES = 33554432;
export declare const DEFAULT_MAX_ATTACHMENTS_PER_DRAFT = 8;
export declare const DEFAULT_MAX_SENT_IMAGE_PREVIEWS = 32;
export declare const MAX_QUEUED_PROMPTS = 5;
export declare const MAX_PROMPT_HISTORY = 50;
export declare const MAX_IMAGE_DIMENSION_PX = 8000;
export declare const MAX_IMAGE_PIXELS = 16000000;
export type ComposerAttachmentKind = "image" | "file";
export declare function isAllowedImageMimeType(mimeType: string): boolean;
export declare function inferImageMimeFromFilename(fileName: string): string | null;
export interface ParsedImageHeader {
    readonly mimeType: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
    readonly width: number;
    readonly height: number;
}
export declare function parseImageHeaderDimensions(bytes: Uint8Array): ParsedImageHeader | null;
export interface ValidateImageAttachmentParams {
    readonly mimeType: string;
    readonly byteLength: number;
    readonly headerBytes?: Uint8Array;
    readonly base64Length?: number;
    readonly existingDraftBase64Chars?: number;
    readonly draftTextChars?: number;
    readonly maxSingleImageBytes?: number;
    readonly maxTransportFrameChars?: number;
}
export type ImageValidationResult = {
    readonly ok: true;
    readonly normalizedMimeType: string;
    readonly width?: number;
    readonly height?: number;
} | {
    readonly ok: false;
    readonly code: SessionErrorCode;
    readonly message: string;
};
export declare function validateImageAttachment(params: ValidateImageAttachmentParams): ImageValidationResult;
export interface ComposerTriggerMatch {
    readonly kind: "slash" | "reference";
    readonly query: string;
    readonly replaceStart: number;
    readonly replaceEnd: number;
    readonly quoted?: boolean;
}
export declare function scanComposerTrigger(text: string, caretOffset: number): ComposerTriggerMatch | null;
export interface ComposerTriggerReplacementOptions {
    readonly appendSpace?: boolean;
}
export declare function applyComposerTriggerReplacement(text: string, trigger: Pick<ComposerTriggerMatch, "replaceStart" | "replaceEnd">, replacement: string, options?: ComposerTriggerReplacementOptions): {
    readonly text: string;
    readonly caretOffset: number;
};
export declare function formatComposerReferenceToken(relativePath: string, options?: {
    readonly drilldown?: boolean;
}): string;
export interface GroupedConfigModelChoice {
    readonly id: string;
    readonly name: string;
    readonly shortName: string;
    readonly description?: string;
}
export interface ConfigModelProviderGroup {
    readonly provider: string;
    readonly items: readonly GroupedConfigModelChoice[];
}
export declare function isSearchableModelCatalog(count: number): boolean;
export declare function groupSessionConfigModels(choices: readonly {
    readonly id: string;
    readonly name: string;
    readonly description?: string;
}[]): {
    readonly searchable: boolean;
    readonly groups: readonly ConfigModelProviderGroup[];
};
export interface ComposerAttachmentInput {
    readonly id?: string;
    readonly kind?: ComposerAttachmentKind;
    readonly name: string;
    readonly mimeType: string;
    readonly byteLength: number;
    readonly headerBytes?: Uint8Array;
    readonly dataBase64?: string;
    readonly previewUrl?: string;
    readonly width?: number;
    readonly height?: number;
    readonly revokePreview?: () => void;
}
export interface ComposerAttachment {
    readonly id: string;
    readonly kind?: ComposerAttachmentKind;
    readonly name: string;
    readonly mimeType: string;
    readonly byteLength: number;
    readonly dataBase64?: string;
    readonly previewUrl?: string;
    readonly width?: number;
    readonly height?: number;
}
export interface QueuedPromptItem {
    readonly id: string;
    readonly text: string;
    readonly attachments: readonly ComposerAttachment[];
    readonly mode: "queue" | "steer";
    readonly createdAt: number;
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
    readonly maxDraftChars: number;
    readonly attachments: readonly ComposerAttachment[];
    readonly queuedPrompts: readonly QueuedPromptItem[];
    readonly pendingConfigIds: readonly string[];
    readonly optimisticConfigValues: Readonly<Record<string, string | boolean>>;
    readonly draftEpoch: number;
    readonly locked: boolean;
    readonly recoverableSubmission: RecoverableSubmission | null;
}
export type ComposerSnapshot = ComposerDraftSnapshot;
export type ComposerActionFn = (context: {
    readonly sessionKey: SessionKey;
    readonly signal: AbortSignal;
}) => Promise<string | null | undefined>;
export interface ComposerManagerOptions {
    maxDraftChars?: number;
    maxSingleImageBytes?: number;
    maxSingleFileBytes?: number;
    allowFiles?: boolean;
    maxAttachmentsPerDraft?: number;
    maxSentImagePreviews?: number;
    maxTransportFrameChars?: number;
    isSessionAlive?: (sessionKey: SessionKey) => boolean;
    onDraftChanged?: (sessionKey: SessionKey) => void;
    onSentImageEvicted?: (sessionKey: SessionKey, itemId: string, attachmentId: string) => void;
    onDiagnostic?: (diag: {
        readonly code: "COMPOSER_ACTION_STALE";
        readonly sessionKey: SessionKey;
    }) => void;
}
export type CreateComposerManagerOptions = ComposerManagerOptions;
export interface ComposerManager {
    readonly maxDraftChars: number;
    readonly maxSingleImageBytes: number;
    readonly maxSingleFileBytes: number;
    readonly allowFiles: boolean;
    readonly maxAttachmentsPerDraft: number;
    readonly maxSentImagePreviews: number;
    readonly maxTransportFrameChars: number | undefined;
    setMaxTransportFrameChars(chars: number | undefined): void;
    ensureSession(sessionKey: SessionKey): void;
    getSnapshot(sessionKey: SessionKey): ComposerDraftSnapshot;
    setText(sessionKey: SessionKey, nextText: string): void;
    recallHistory(sessionKey: SessionKey, direction: "previous" | "next"): string | null;
    canAcceptAttachment(sessionKey: SessionKey, meta: {
        readonly kind?: ComposerAttachmentKind;
        readonly mimeType: string;
        readonly byteLength: number;
        readonly headerBytes?: Uint8Array;
        readonly base64Length?: number;
    }): {
        readonly ok: true;
    } | {
        readonly ok: false;
        readonly code: SessionErrorCode;
        readonly message: string;
    };
    addAttachment(sessionKey: SessionKey, input: ComposerAttachmentInput): ComposerAttachment;
    removeAttachment(sessionKey: SessionKey, attachmentId: string): boolean;
    enqueueDraft(sessionKey: SessionKey, mode?: "queue" | "steer"): QueuedPromptItem;
    restoreQueuedPrompt(sessionKey: SessionKey, queueId: string): boolean;
    dequeueNextPrompt(sessionKey: SessionKey): QueuedPromptItem | null;
    removeQueuedPrompt(sessionKey: SessionKey, queueId: string): boolean;
    beginConfigOptionRequest(sessionKey: SessionKey, optionId: string, optimisticValue: string | boolean): number;
    settleConfigOptionRequest(sessionKey: SessionKey, optionId: string, requestSeq: number): boolean;
    restoreRecoverable(sessionKey: SessionKey): boolean;
    discardRecoverable(sessionKey: SessionKey): void;
    runAction(sessionKey: SessionKey, action: ComposerActionFn): Promise<boolean>;
    beginSend(sessionKey: SessionKey, options?: {
        readonly hideWhileLocked?: boolean;
    }): {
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
