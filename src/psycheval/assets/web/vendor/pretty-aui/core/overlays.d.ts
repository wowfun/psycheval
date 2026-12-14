import { type Destroyable } from "./dom-base.js";
import { type FocusTabMode } from "./focus.js";
import { type LayerHandle } from "./layers.js";
import { bindNativeDialog, type DialogBehaviorHandle, type NativeDialogBehaviorOptions, type OverlayCloseReason } from "./native-dialog.js";
import { createPointerCorridor, type LogicalSide, type PlacementAlign, type PointerCorridorHandle, type PointerCorridorOptions } from "./position.js";
export { bindNativeDialog, createPointerCorridor, type DialogBehaviorHandle, type NativeDialogBehaviorOptions, type OverlayCloseReason, type PointerCorridorHandle, type PointerCorridorOptions, };
export interface DialogBehaviorOptions {
    dialog: HTMLElement;
    backdrop?: HTMLElement | null;
    contentHost?: HTMLElement | null;
    template?: HTMLTemplateElement | null;
    movableContent?: HTMLElement | null;
    triggers?: readonly HTMLElement[];
    closeButtons?: readonly HTMLElement[];
    modal?: boolean;
    closeOnEscape?: boolean;
    closeOnBackdrop?: boolean;
    scrollContainer?: HTMLElement | null;
    initialFocus?: HTMLElement | (() => HTMLElement | null) | "none" | null;
    finalFocus?: HTMLElement | (() => HTMLElement | null) | null;
    onOpenChange?: (open: boolean, reason?: OverlayCloseReason) => void;
}
export declare function bindDialogBehavior(options: DialogBehaviorOptions): DialogBehaviorHandle;
export interface PopoverBehaviorOptions {
    trigger: HTMLElement;
    surface: HTMLElement;
    closeButtons?: readonly HTMLElement[];
    side?: LogicalSide;
    align?: PlacementAlign;
    sideOffset?: number;
    collisionPadding?: number;
    observeMutations?: boolean;
    focusMode?: FocusTabMode;
    initialFocus?: HTMLElement | (() => HTMLElement | null) | "none" | null;
    closeOnEscape?: boolean;
    closeOnOutsidePress?: boolean;
    parentLayer?: LayerHandle | null;
    onOpenChange?: (open: boolean, reason?: OverlayCloseReason) => void;
}
export interface PopoverBehaviorHandle extends Destroyable {
    readonly isOpen: boolean;
    readonly layer: LayerHandle | null;
    open(): void;
    close(reason?: OverlayCloseReason): void;
    toggle(): void;
    updatePosition(): void;
}
export declare function bindPopoverBehavior(options: PopoverBehaviorOptions): PopoverBehaviorHandle;
export interface MenuBehaviorOptions {
    trigger: HTMLElement;
    menu: HTMLElement;
    backdrop?: HTMLElement | null;
    itemSelector?: string;
    side?: LogicalSide;
    align?: PlacementAlign;
    sideOffset?: number;
    observeMutations?: boolean;
    closeOnSelect?: boolean;
    sheetOnCoarsePointer?: boolean;
    scrollContainer?: HTMLElement | null;
    onSelect?: (item: HTMLElement) => void;
    onOpenChange?: (open: boolean, reason?: OverlayCloseReason) => void;
}
export interface MenuBehaviorHandle extends Destroyable {
    readonly isOpen: boolean;
    open(focusTarget?: "first" | "last"): void;
    close(reason?: OverlayCloseReason): void;
    toggle(): void;
}
export declare function bindMenuBehavior(options: MenuBehaviorOptions): MenuBehaviorHandle;
export interface DrawerBehaviorOptions {
    drawer: HTMLElement;
    backdrop?: HTMLElement | null;
    triggers?: readonly HTMLElement[];
    closeButtons?: readonly HTMLElement[];
    side?: "inline-start" | "inline-end" | "bottom";
    modal?: boolean;
    closeOnEscape?: boolean;
    closeOnOutsidePress?: boolean;
    scrollContainer?: HTMLElement | null;
    initialFocus?: HTMLElement | (() => HTMLElement | null) | "none" | null;
    onOpenChange?: (open: boolean, reason?: OverlayCloseReason) => void;
}
export interface DrawerBehaviorHandle extends Destroyable {
    readonly isOpen: boolean;
    open(opener?: HTMLElement | null): void;
    close(reason?: OverlayCloseReason): void;
    toggle(opener?: HTMLElement | null): void;
}
export declare function bindDrawerBehavior(options: DrawerBehaviorOptions): DrawerBehaviorHandle;
export interface TabsBehaviorOptions {
    tablist: HTMLElement;
    tabs: readonly HTMLElement[];
    panels: readonly HTMLElement[];
    defaultValue?: string;
    orientation?: "horizontal" | "vertical";
    activationMode?: "automatic" | "manual";
    onValueChange?: (value: string) => void;
}
export interface TabsBehaviorHandle extends Destroyable {
    readonly value: string;
    select(value: string): void;
}
export declare function bindTabsBehavior(options: TabsBehaviorOptions): TabsBehaviorHandle;
export interface DisclosureBehaviorOptions {
    trigger: HTMLElement;
    panel?: HTMLElement | null;
    defaultOpen?: boolean;
    onOpenChange?: (open: boolean) => void;
}
export interface DisclosureBehaviorHandle extends Destroyable {
    readonly isOpen: boolean;
    setOpen(open: boolean): void;
    toggle(): void;
}
export declare function bindDisclosureBehavior(options: DisclosureBehaviorOptions): DisclosureBehaviorHandle;
