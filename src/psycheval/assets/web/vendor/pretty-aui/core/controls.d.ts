import { type Destroyable } from "./dom-base.js";
export type ChoiceMode = "single" | "multi" | "ranked";
export interface ChoiceModelOptions {
    mode: ChoiceMode;
    optionIds: readonly string[];
    initialSelected?: readonly string[];
    allowEmpty?: boolean;
    minSelections?: number;
    maxSelections?: number;
}
export interface ChoiceSnapshot {
    readonly mode: ChoiceMode;
    readonly optionIds: readonly string[];
    readonly selected: readonly string[];
    readonly rankCeiling: number;
}
export interface ChoiceModel extends Destroyable {
    getSnapshot(): ChoiceSnapshot;
    isSelected(id: string): boolean;
    getRank(id: string): number | null;
    toggle(id: string): void;
    select(id: string): void;
    setRank(id: string, rank: number | null): void;
    setOptions(optionIds: readonly string[]): void;
    clear(): void;
    subscribe(listener: (snapshot: ChoiceSnapshot) => void): () => void;
}
export declare function createChoiceModel(options: ChoiceModelOptions): ChoiceModel;
export interface NoticeTimerOptions {
    durationMs: number;
    surface?: HTMLElement | null;
    onDismiss: () => void;
}
export interface NoticeTimerHandle extends Destroyable {
    pause(): void;
    resume(): void;
    reset(): void;
    readonly remainingMs: number;
}
export declare function createNoticeTimer(options: NoticeTimerOptions): NoticeTimerHandle;
export declare function writeClipboard(text: string, doc?: Document): Promise<boolean>;
export type ThemePreference = "light" | "dark" | "system" | "host";
export type ResolvedTheme = "light" | "dark";
export interface ColorSchemeOptions {
    root: HTMLElement;
    theme?: ThemePreference;
    storageKey?: string | null;
    onChange?: (resolved: ResolvedTheme, preference: ThemePreference) => void;
}
export interface ColorSchemeHandle extends Destroyable {
    readonly preference: ThemePreference;
    readonly resolved: ResolvedTheme;
    setTheme(next: ThemePreference): void;
}
export declare function syncColorScheme(options: ColorSchemeOptions): ColorSchemeHandle;
