export interface PermissionOptionItem {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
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
export interface UserInputQuestionItem {
    readonly id: string;
    readonly header?: string;
    readonly question: string;
    readonly isSecret?: boolean;
    readonly isOther?: boolean;
    readonly options?: readonly {
        readonly label: string;
        readonly description?: string;
    }[];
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
};
export type PendingInteraction = {
    readonly id: string;
    readonly sessionId: string;
    readonly turnId?: string;
    readonly type: "permission";
    readonly title: string;
    readonly description?: string;
    readonly locations?: readonly string[];
    readonly requiresExplicitSelection?: boolean;
    readonly options: readonly PermissionOptionItem[];
} | {
    readonly id: string;
    readonly sessionId: string;
    readonly turnId?: string;
    readonly type: "elicitation";
    readonly elicitationId?: string;
    readonly mode: "form" | "url" | "unknown";
    readonly message: string;
    readonly url?: string;
    readonly requestedSchema?: Readonly<Record<string, unknown>>;
} | {
    readonly id: string;
    readonly sessionId: string;
    readonly turnId?: string;
    readonly type: "user_input";
    readonly title: string;
    readonly questions: readonly UserInputQuestionItem[];
};
export type ElicitationFieldType = "string" | "number" | "integer" | "boolean" | "string_array";
export interface NormalizedFormField {
    readonly id: string;
    readonly type: ElicitationFieldType;
    readonly title: string;
    readonly description?: string;
    readonly required: boolean;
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
export declare function findMatchingApprovalOption(options: readonly PermissionOptionItem[], rememberForSession: boolean | undefined): PermissionOptionItem | undefined;
export declare function validatePermissionResolution(interaction: Extract<PendingInteraction, {
    type: "permission";
}>, decision: PermissionResolution): boolean;
