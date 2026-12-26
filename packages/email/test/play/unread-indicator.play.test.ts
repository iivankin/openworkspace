/** The unread count on the tab: its title and its icon. */
import { expect, test } from "bun:test";

import { playApp } from "@open-workspace/core/testing/play/app";
import type { AppPlay } from "@open-workspace/core/testing/play/app";
import { sam } from "@open-workspace/core/testing/play/demo";
import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { WatchRead } from "../../app/mail/reader-mounts.ts";
import { FakeMail, mailApi, personal } from "./mail.fixture.ts";

const { role } = HtmlLocator;
const { inside } = Locator;

const row = (subject: string) =>
  inside(
    role("region", { name: "Conversation list" }),
    role("button", { name: new RegExp(`^Open ${subject}`, "u") })
  );

/** The page's icon, as index.html has it. */
function installFavicon() {
  const link = document.createElement("link");
  link.id = "app-favicon";
  link.rel = "icon";
  link.href = "/api/workspace-logo/icon/64";
  document.head.append(link);

  return link;
}

const iconOf = (link: HTMLLinkElement) => new URL(link.href).pathname;

test("the tab counts unread mail in every mailbox until it is read", () => {
  const mail = new FakeMail();
  const api = mailApi(sam, mail.fakes());
  const favicon = installFavicon();

  return playApp({ url: `/mail/${personal}`, api }, (play: AppPlay) =>
    Effect.gen(function* () {
      const title = () => play.root.head().title;

      // Three in Sam's Inbox and one in Support's.
      yield* play.expect(row("Venue shortlist for the offsite")).toExist();
      expect(title()).toBe("(4) Inbox · OpenWorkspace");
      expect(iconOf(favicon)).toBe("/icons/app-icon-unread.svg");

      // Read, it leaves the count.
      yield* play.click(row("Venue shortlist for the offsite"));
      yield* play.mounted(
        WatchRead({ id: "msg_conv_demo_offsite" }),
        "msg_conv_demo_offsite"
      );
      yield* play.expect(row("Venue shortlist for the offsite")).toExist();
      expect(title()).toBe(
        "(3) Venue shortlist for the offsite · OpenWorkspace"
      );
    })
  ).finally(() => favicon.remove());
});
