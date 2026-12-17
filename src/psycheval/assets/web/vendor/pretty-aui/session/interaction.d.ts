export declare const REDACTED_SECRET_PLACEHOLDER = "[REDACTED]";
export interface PermissionOptionItem {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
    readonly description?: string;
    readonly durationLabel?: string;
}
export type PermissionResolution = {
    readonly outcome: "selected";
    readonly optionId: string;
} | {
    readonly outcome: "approved";
    readonly rememberForSession?: boolean;
} | {
    readonly outcome: "denied";
    readonly reason?: string;
} | {
    readonly outcome: "cancelled";
};
export type ElicitationFieldValue = string | number | boolean | readonly string[];
export type ElicitationResolution = {
    readonly action: "accept";
    readonly content?: Readonly<Record<string, ElicitationFieldValue>>;
} | {
    readonly action: "decline";
} | {
    readonly action: "cancel";
};
export type PlanReviewResolution = {
    readonly action: "approve";
    readonly feedback?: string;
} | {
    readonly action: "revise";
    readonly feedback: string;
} | {
    readonly action: "cancel";
};
export interface UserInputQuestionOption {
    readonly label: string;
    readonly description?: string;
}
export interface UserInputQuestionItem {
    readonly id: string;
    readonly header?: string;
    readonly question: string;
    readonly multiSelect?: boolean;
    readonly isSecret?: boolean;
    readonly isOther?: boolean;
    readonly placeholder?: string;
    readonly options?: readonly UserInputQuestionOption[];
}
export type InteractionResolution = {
    readonly type: "permission";
    readonly decision: PermissionResolution;
} | {
    readonly type: "elicitation";
    readonly decision: ElicitationResolution;
} | {
    readonly type: "user_input";
    readonly answers: Readonly<Record<string, ElicitationFieldValue>>;
} | {
    readonly type: "plan_review";
    readonly decision: PlanReviewResolution;
};
export declare const DEFAULT_INTERACTION_SUBMIT_TIMEOUT_MS = 30000;
export interface InteractionTimerFields {
    readonly deadlineAtMs?: number;
    readonly pausedRemainingMs?: number;
    readonly holdIndefinitely?: boolean;
    readonly timeoutPolicy?: "cancel" | "recommended";
}
export interface InteractionSubmissionFields {
    readonly registrationId?: string;
    readonly submitting?: boolean;
    readonly submitError?: string;
}
export type PendingInteraction = ({
    readonly id: string;
    readonly sessionId: string;
    readonly turnId?: string;
    readonly type: "permission";
    readonly title: string;
    readonly description?: string;
    readonly commandPreview?: string;
    readonly locations?: readonly string[];
    readonly requiresExplicitSelection?: boolean;
    readonly options: readonly PermissionOptionItem[];
} & InteractionTimerFields & InteractionSubmissionFields) | ({
    readonly id: string;
    readonly sessionId: string;
    readonly turnId?: string;
    readonly type: "elicitation";
    readonly elicitationId?: string;
    readonly mode: "form" | "url" | "unknown";
    readonly message: string;
    readonly url?: string;
    readonly requestedSchema?: Readonly<Record<string, unknown>>;
} & InteractionTimerFields & InteractionSubmissionFields) | ({
    readonly id: string;
    readonly sessionId: string;
    readonly turnId?: string;
    readonly type: "user_input";
    readonly title: string;
    readonly questions: readonly UserInputQuestionItem[];
} & InteractionTimerFields & InteractionSubmissionFields) | ({
    readonly id: string;
    readonly sessionId: string;
    readonly turnId?: string;
    readonly type: "plan_review";
    readonly title: string;
    readonly summary?: string;
    readonly planMarkdown: string;
    readonly entries?: readonly {
        readonly content: string;
        readonly status: string;
    }[];
} & InteractionTimerFields & InteractionSubmissionFields);
export interface ParsedRecommendedLabel {
    readonly displayLabel: string;
    readonly submitValue: string;
    readonly isRecommended: boolean;
}
export declare function parseRecommendedLabel(rawLabel: string): ParsedRecommendedLabel;
export declare function buildRecommendedUserInputDraft(questions: readonly UserInputQuestionItem[]): Record<string, ElicitationFieldValue>;
export declare function prepareUserInputSubmission(questions: readonly UserInputQuestionItem[], rawAnswers: Readonly<Record<string, ElicitationFieldValue>>): Readonly<Record<string, ElicitationFieldValue>>;
export interface SettledQuestionAnswerRecord {
    readonly questionId: string;
    readonly header?: string;
    readonly question: string;
    readonly redacted: boolean;
    readonly displayValue?: string;
}
export type InteractionOutcome = "selected" | "allowed" | "allowed_for_session" | "denied" | "cancelled" | "expired" | "answered" | "skipped" | "approved_plan" | "requested_changes" | "submitted" | "declined";
export interface SettledInteractionItem {
    readonly id: string;
    readonly interactionId: string;
    readonly registrationId?: string;
    readonly turnId?: string;
    readonly interactionType: PendingInteraction["type"];
    readonly title: string;
    readonly outcome: InteractionOutcome;
    readonly selectedOption?: {
        readonly id: string;
        readonly name: string;
    };
    readonly cancelled: boolean;
    readonly questionAnswers?: readonly SettledQuestionAnswerRecord[];
    readonly feedback?: string;
    readonly settledAt?: number;
}
export declare function summarizeSettledUserInput(questions: readonly UserInputQuestionItem[], answers: Readonly<Record<string, ElicitationFieldValue>>): readonly SettledQuestionAnswerRecord[];
export declare function getInteractionRemainingMs(interaction: PendingInteraction, nowMs?: number): number | null;
export type ElicitationFieldType = "string" | "number" | "integer" | "boolean" | "string_array";
export interface NormalizedFormField {
    readonly id: string;
    readonly type: ElicitationFieldType;
    readonly title: string;
    readonly description?: string;
    readonly required: boolean;
    readonly isSecret?: boolean;
    readonly enumValues?: readonly string[];
    readonly defaultValue?: ElicitationFieldValue;
}
export interface ElicitationFormModel {
    readonly fields: readonly NormalizedFormField[];
    getValues(): Readonly<Record<string, ElicitationFieldValue>>;
    setValue(fieldId: string, rawValue: ElicitationFieldValue): void;
    validate(): {
        readonly valid: boolean;
        readonly missingFields: readonly string[];
        readonly invalidFields: readonly string[];
        readonly content: Readonly<Record<string, ElicitationFieldValue>>;
    };
}
export declare function extractSchemaFields(schema: Readonly<Record<string, unknown>> | undefined): NormalizedFormField[];
export declare function createElicitationFormModel(schema: Readonly<Record<string, unknown>> | undefined): ElicitationFormModel;
export declare function createNeutralInteractionResolution(interaction: PendingInteraction): InteractionResolution;
export declare function createRecommendedTimeoutResolution(interaction: PendingInteraction): InteractionResolution | null;
export declare function createTimeoutInteractionResolution(interaction: PendingInteraction): InteractionResolution;
export declare function findMatchingApprovalOption(options: readonly PermissionOptionItem[], rememberForSession: boolean | undefined): PermissionOptionItem | undefined;
export declare function validatePermissionResolution(interaction: Extract<PendingInteraction, {
    type: "permission";
}>, decision: PermissionResolution): boolean;
