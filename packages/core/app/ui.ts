/**
 * `@open-workspace/core/ui`: what a module's browser code builds on — the
 * ClientModule contract, shared view blocks and primitives, the core API
 * client, icons and avatars.
 */
export type {
  ClientExtensions,
  ClientModule,
  FinderContext,
  FinderResult,
  FinderScope,
  FinderSource,
  HostedProvider,
  HostedProviders,
  HostedShared,
  HostServices,
  HostShared,
  ScreenContext,
  ScreenView,
  SharedContent,
  ShareTarget,
} from "./modules/contract.ts";

export { moduleExtensions } from "./modules/registry.ts";

export { takeSharedContent } from "./share/shared-content.ts";

export { Icon } from "./components/icon.ts";

export { Avatar, initials } from "./components/avatar.ts";

export { Brand } from "./components/brand.ts";

export { TextField, verbatim } from "./ui/text-field.ts";

export { Segmented } from "./ui/segmented.ts";

export { SelectField } from "./ui/select-field.ts";

export { SwitchControl } from "./ui/switch-control.ts";

export { DateTimeField } from "./ui/date-time-field.ts";

export { linkedText } from "./ui/linked-text.ts";

export { ConfirmDialog } from "./ui/confirm-dialog.ts";

export { SectionShell } from "./ui/section-shell.ts";

export type { SectionGroup, SectionLink } from "./ui/section-shell.ts";

export {
  Banner,
  Chip,
  DashedPrompt,
  EmptyState,
  Facts,
  Group,
  LoadFailed,
  LoadingRows,
  PageHeader,
  PanelLoading,
  Row,
} from "./ui/blocks.ts";

export { CodeLoadFailed, lazyFallback } from "./ui/code-load-failed.ts";

export { preloadedLazy } from "./ui/preloaded-lazy.ts";

export { keepLoaded } from "./ui/keep-loaded.ts";

export { FailedLoad } from "./ui/failed-load.ts";

export { RefetchQuery } from "./ui/refetch-query.ts";

export { ActionFailed } from "./ui/action-failed.ts";

export { RefreshFailed } from "./ui/refresh-failed.ts";

export { addToast } from "./ui/toast.ts";

export type { ToastType } from "./ui/toast.ts";

export { CoreClient } from "./services/core-client.ts";

export { D1Bookmark } from "./services/d1-bookmark.ts";

export { ModuleSeeds } from "./services/module-seeds.ts";

export { FormDialog } from "./ui/form-dialog.ts";

export { discardQuestion, GuardedDialog } from "./ui/guarded-dialog.ts";

export { dialogOf, StepDialog, StepSearch } from "./ui/dialog-route.ts";

export { CopyButton } from "./ui/copy-button.ts";

export { Secret } from "./ui/one-time-secret-dialog.ts";

export {
  changeAddress,
  DomainAddress,
  DomainAddressField,
  emptyAddress,
  pickDomain,
  resolveAddress,
  settleAddress,
} from "./ui/domain-address-field.ts";

export { AppRoute } from "./routes.ts";
