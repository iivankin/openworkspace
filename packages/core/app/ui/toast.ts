/** How core's toasts look: `type` is the toast's `data-type`, for its icon and color. */
export type ToastType = "success" | "error" | "warning";

/**
 * Shows a toast: `$.send(ToastProvider, addToast("avatar", "Photo updated"))`.
 * A repeat with the same `id` replaces the one on screen instead of stacking.
 * `description` is a second line under the title.
 */
export const addToast = (
  id: string,
  title: string,
  type: ToastType = "success",
  description?: string
) =>
  ({
    _tag: "RequestedAdd",
    toast: { id, title, type, ...(description && { description }) },
  }) as const;
