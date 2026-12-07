/* oxlint-disable oxc/no-barrel-file -- the package's public UI entry point */
/// <reference types="vite/client" />
/// <reference path="../worker/workers-runtime.d.ts" />
/// <reference path="../worker/bindings.d.ts" />
/// <reference path="./client-modules.d.ts" />
/**
 * `@open-workspace/core/ui`: what a module's part of the browser app builds
 * on. Its `ClientModule` contract, the workspace's UI components (shadcn on
 * Base UI, styled by core's theme), the panels settings and admin sections
 * are made of, the app switcher, the signed-in person, and the API client.
 * Browser code only; Worker code imports `@open-workspace/core/module`.
 */

// The contract.
export type {
  ClientExtensions,
  ClientModule,
  SectionScreen,
  SharedContent,
  ShareTarget,
} from "./modules";

export { moduleExtensions } from "./modules";

export type { AdminTeam, AdminUser } from "./admin/types";

// UI components.
export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "./components/ui/alert-dialog";

export {
  Avatar,
  AvatarImage,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarBadge,
} from "./components/ui/avatar";

export { Badge, badgeVariants } from "./components/ui/badge";

export { Button, buttonVariants } from "./components/ui/button";

export { Calendar } from "./components/ui/calendar";

export { Checkbox } from "./components/ui/checkbox";

export {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxStatus,
  ComboboxValue,
} from "./components/ui/combobox";

export { DateTimePicker } from "./components/ui/date-time-picker";

export {
  DelayedFallback,
  PlaceholderFrame,
} from "./components/ui/delayed-fallback";

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPopup,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
} from "./components/ui/dialog";

export {
  DropdownMenu,
  DropdownMenuPortal,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
} from "./components/ui/dropdown-menu";

export {
  Field,
  FieldLabel,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLegend,
  FieldSeparator,
  FieldSet,
  FieldContent,
  FieldTitle,
} from "./components/ui/field";

export { Input } from "./components/ui/input";

export {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupInput,
  InputGroupTextarea,
} from "./components/ui/input-group";

export { Label } from "./components/ui/label";

export {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "./components/ui/popover";

export {
  RadioCard,
  RadioGroup,
  RadioGroupItem,
} from "./components/ui/radio-group";

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "./components/ui/select";

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
} from "./components/ui/sheet";

export { Skeleton } from "./components/ui/skeleton";

export { StaleContent } from "./components/ui/stale-content";

export { Switch } from "./components/ui/switch";

export {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
  tabsListVariants,
} from "./components/ui/tabs";

export { Textarea } from "./components/ui/textarea";

export { Toggle, toggleVariants } from "./components/ui/toggle";

export { ToggleGroup, ToggleGroupItem } from "./components/ui/toggle-group";

export {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
  TooltipProvider,
} from "./components/ui/tooltip";

export { cn, initials } from "./lib/utils";

// The app's shell: settings and admin panels, the app bar's pieces.
export {
  AdminListEmpty,
  adminListClass,
  AdminPanelBody,
  adminPanelClass,
  AdminPanelFooter,
  AdminPanelHeader,
} from "./admin/admin-panel";

export { AdminQueryError } from "./admin/admin-query-error";

export { AppSwitcher } from "./components/app-switcher";

export { AppearanceMenuRow } from "./components/appearance-menu-row";

export { useWorkspaceBrand, WorkspaceLogo } from "./components/workspace-logo";

// An address field on the workspace's domains, as invitations take one.
export {
  DomainAddressInput,
  useDomainAddress,
  type DomainAddress,
} from "./components/domain-address-input";

// The session and hooks.
export { useAuth } from "./auth/auth-context";

export { useNotificationClicks } from "./pwa/register-service-worker";

export { type ConfirmOptions, useConfirm } from "./hooks/use-confirm";

export { useDebouncedValue } from "./hooks/use-debounced-value";

export { useDelayedPending } from "./hooks/use-delayed-pending";

export {
  type IntentPrefetch,
  usePrefetchOnIntent,
} from "./hooks/use-prefetch-on-intent";

export { useActiveInView, useEdgeFade } from "./hooks/use-scroll-edges";

export { preloadable } from "./lib/preloadable";

export { type FocusTarget, restoreFocus } from "./lib/restore-focus";

export { prefetchScreen } from "./screens";

// The API: core's typed client, and the fetch and helpers a module's own
// client (`hc<typeof itsRoutes>(origin, { fetch: apiFetch })`) uses.
export {
  api,
  ApiError,
  apiFetch,
  noteD1Bookmark,
  queryErrorBlocksContent,
  responseJson,
  type SuccessfulResponse,
} from "./lib/api";
