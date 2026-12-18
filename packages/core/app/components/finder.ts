import type { SessionUser } from "@open-workspace/core/shared/api";
import type { Html } from "effect/ui/html";
import type { IconNode } from "lucide";

import { preloadedLazy } from "../ui/preloaded-lazy.ts";

const FinderPanel = preloadedLazy("FinderPanel", () =>
  import("./finder-panel.ts").then((m) => m.FinderPanel)
);

/**
 * One search for everything (people, and what modules add: mail, files).
 * Opened by the rail's search button, "/" or typing a letter anywhere
 * (what was typed starts `text`); on a phone, the round button by the tab
 * bar. Open while the URL has `?find=`, whose value is `text`.
 */
export const Finder = <M>(
  h: Html.H<M>,
  options: {
    readonly open: boolean;
    readonly text: string;
    readonly user: SessionUser;
    /** Where the app is: sources search the place that is open. */
    readonly path: string;
    readonly search: string;
    /** The current tab's icon, for the phone's circle that closes the finder. */
    readonly tabIcon: IconNode | null;
    readonly onOpen: M;
    readonly onClose: M;
    readonly onText: (text: string) => M;
  }
) =>
  FinderPanel(h, {
    props: {
      open: options.open,
      text: options.text,
      user: options.user,
      path: options.path,
      search: options.search,
      tabIcon: options.tabIcon,
    },
    onEmit: {
      RequestedOpen: () => options.onOpen,
      RequestedClose: () => options.onClose,
      ChangedText: ({ text }) => options.onText(text),
    },
    fallback: () => h.span.attr("hidden", ""),
  });
