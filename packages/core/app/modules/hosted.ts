import type { Layer } from "effect";
import { Component } from "effect/ui";

import type { HostedShared, HostServices } from "./contract.ts";
import { clientModules } from "./registry.ts";

/**
 * The installed modules' hosted Layers and providers, in install order: the
 * Layers give the providers their services.
 *
 * SAFETY: providers and Layers alike go into the list `Component.provide`
 * hosts; typed as Layers, it skips the per-provider checks, which a list
 * only known once the app is built can't pass (`hostModules` says what it
 * provides instead).
 */
const hosted = clientModules.flatMap((module) => [
  ...(module.layers ?? []),
  ...(module.providers ?? []),
]) as readonly Layer.Layer<never, never, HostServices>[];

/**
 * Hosts the modules' providers and Layers (`ClientModule.providers`,
 * `layers`) on `component`, the app's root: built once, and kept while it
 * runs.
 */
export const hostModules = <C extends Component.Mountable.Any>(component: C) =>
  // SAFETY: each module declares the providers it lists in `HostedProviders`,
  // which is all the screens' `HostedShared` names: hosting them provides it.
  (hosted.length === 0
    ? component
    : Component.provide(component, hosted)) as Component.Mountable<
    Component.Props<C>,
    Component.Events<C>,
    Exclude<Component.Requirements<C>, HostedShared>,
    Component.Slots<C>
  >;
