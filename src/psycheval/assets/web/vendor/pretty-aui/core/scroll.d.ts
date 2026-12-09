import { type Destroyable } from "./dom.js";
export interface StreamScrollerOptions {
    viewport: HTMLElement;
    content?: HTMLElement | null;
    thresholdPx?: number;
    initialPinned?: boolean;
    onPinChange?: (pinned: boolean) => void;
}
export interface StreamScrollerHandle extends Destroyable {
    isPinned(): boolean;
    pinToBottom(behavior?: ScrollBehavior): void;
    notifyContentGrew(): void;
}
export declare function createStreamScroller(options: StreamScrollerOptions): StreamScrollerHandle;
export interface AutoHideScrollbarOptions {
    container: HTMLElement;
    idleMs?: number;
}
export declare function trackAutoHideScrollbars(options: AutoHideScrollbarOptions): Destroyable & {
    reveal(): void;
};
