import type { Html } from "effect/ui/html";

/** The product mark: cobalt tile, open square, amber light. */
const MARK =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%23355cd4'/%3E%3Cpath d='M38 14H22a8 8 0 0 0-8 8v20a8 8 0 0 0 8 8h20a8 8 0 0 0 8-8V30' fill='none' stroke='%23fff' stroke-width='6' stroke-linecap='round'/%3E%3Ccircle cx='48' cy='16' r='6' fill='%23ffb547'/%3E%3C/svg%3E";

/** The workspace's own logo when an administrator uploaded one, otherwise the product mark. */
export const Brand = <M>(
  h: Html.H<M>,
  options: { readonly logoUrl: string | null; readonly size: number }
) =>
  h.img.class("brand-mark").attrs({
    src: options.logoUrl ?? MARK,
    width: String(options.size),
    height: String(options.size),
    // The workspace's logo stands for it; the product mark is decoration.
    alt: options.logoUrl === null ? "" : "Workspace logo",
  });
