import { type Destroyable } from "./dom-base.js";
export interface ScrollbarCompensationOptions {
    scrollContainer: HTMLElement;
    target?: HTMLElement;
    property?: string;
}
export interface ScrollbarCompensationHandle extends Destroyable {
    measure(): number;
}
export declare function computeScrollbarWidth(el: HTMLElement): number;
export declare function measureScrollbarCompensation(options: ScrollbarCompensationOptions): ScrollbarCompensationHandle;
export interface ScrollLockOptions {
    scrollContainer: HTMLElement;
    target?: HTMLElement;
    property?: string;
}
export declare function lockScrollContainer(options: ScrollLockOptions): Destroyable;
