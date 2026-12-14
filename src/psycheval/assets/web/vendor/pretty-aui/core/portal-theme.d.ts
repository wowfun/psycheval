import { type Destroyable } from "./dom-base.js";
export type EffectiveTheme = "light" | "dark";
export declare function resolveEffectiveTheme(node: Node | null | undefined, ignoreResolvedOn?: Element): EffectiveTheme;
export declare function syncPortalTheme(sourceEl: HTMLElement, portalEl: HTMLElement): Destroyable;
