import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import {
  AccessCard,
  AccessHeading,
  AccessLoading,
  AccessUnavailable,
} from "../access/access-card.ts";
import { Icon } from "../components/icon.ts";
import type {
  SharedContent as SharedContentType,
  ShareTarget,
} from "../modules/contract.ts";
import { clientModules } from "../modules/registry.ts";
import {
  GetSharedContent,
  SharedContentStore,
  shareAccepted,
} from "./shared-content.ts";

export const ShareMessage = UiSchema.TaggedEnum({
  PickedTarget: { id: Schema.String },
  LoadedSharedContent: { targets: Schema.Number },
  /** A fresh id for what the target makes of it (a draft), minted outside `update`. */
  MintedShareId: { targetId: Schema.String, id: Schema.String },
});

/** A fresh id for the target's `href`. */
const MintShareId = Command.make(
  "share/MintShareId",
  { args: { targetId: Schema.String } },
  ({ targetId }) =>
    Effect.sync(() =>
      ShareMessage.MintedShareId({
        targetId,
        id: crypto.randomUUID().replaceAll("-", ""),
      })
    )
);

/** The modules' share targets that take what was shared. */
const targetsFor = (shared: SharedContentType) =>
  clientModules
    .flatMap((module) => module.shareTargets ?? [])
    .filter((target) => shareAccepted(target.accepts, shared));

/** A line on what was shared: its files, else its title, text or link. */
function summary(shared: SharedContentType) {
  const [only] = shared.files;

  if (shared.files.length === 1 && only !== undefined) return only.name;

  if (shared.files.length > 1) return `${shared.files.length} files`;

  return shared.title ?? shared.text ?? shared.url ?? "";
}

/**
 * Goes to the target's screen in place of /share, so Back skips it, keeping
 * the target's search; an address outside the app's routes is a full page
 * load. The content stays in the cache until that screen takes it.
 */
export class HandOver extends Command.Service<HandOver>()("share/HandOver", {
  args: { href: Schema.String },
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Router.Router,
      (router) =>
        ({ href }) =>
          router.navigate(href, { replace: true }).pipe(Effect.asVoid)
    )
  );
}

export const SharePageNoDeps = Html.component({
  name: "SharePage",
  props: Schema.Struct({ logoUrl: Schema.NullOr(Schema.String) }),
  model: Schema.Struct({ handingOver: Schema.NullOr(Schema.String) }),
  message: ShareMessage,
  queries: {
    shared: {
      query: GetSharedContent,
      args: () => ({}),
      // The only target takes it at once.
      onChange: (result) =>
        AsyncResult.isSuccess(result) && result.value !== null
          ? ShareMessage.LoadedSharedContent({
              targets: targetsFor(result.value).length,
            })
          : undefined,
    },
  },
  restore: false,
}).make({
  init: () => ({ handingOver: null }),
  update: ($, message) => {
    const shared = AsyncResult.isSuccess($.queries.shared)
      ? $.queries.shared.value
      : null;

    const handOver = (target: ShareTarget | undefined) =>
      shared === null || target === undefined || $.model.handingOver !== null
        ? $.model
        : $.evolve({ handingOver: target.id }).run(
            MintShareId.make({ targetId: target.id })
          );

    return ShareMessage.match(message, {
      PickedTarget: ({ id }) =>
        handOver(
          shared === null
            ? undefined
            : targetsFor(shared).find((t) => t.id === id)
        ),
      LoadedSharedContent: ({ targets }) =>
        targets === 1 && shared !== null
          ? handOver(targetsFor(shared)[0])
          : $.model,
      MintedShareId: ({ targetId, id }) => {
        const target =
          shared === null
            ? undefined
            : targetsFor(shared).find((t) => t.id === targetId);

        return shared === null || target === undefined
          ? $.model
          : $.run(HandOver.make({ href: target.href(shared, { id }) }));
      },
    });
  },
  head: () => [Head.title("Share")],
  view: (h, model) => {
    const body = AsyncResult.match(h.queries.shared, {
      onInitial: () => [AccessLoading(h)],
      onFailure: () =>
        AccessUnavailable(h, {
          title: "Nothing to share",
          detail: "Share from another app to bring it here.",
          action: "Go to your workspace",
        }),
      onSuccess: ({ value: shared }) => {
        if (shared === null) {
          return AccessUnavailable(h, {
            title: "Nothing to share",
            detail: "Share from another app to bring it here.",
            action: "Go to your workspace",
          });
        }

        const targets = targetsFor(shared);

        if (targets.length === 0) {
          return AccessUnavailable(h, {
            title: "Nothing here takes this",
            detail: "None of your workspace's apps can take what was shared.",
            action: "Go to your workspace",
          });
        }

        if (targets.length === 1) return [AccessLoading(h)];

        return [
          AccessHeading(h, "Share to", summary(shared)),
          h.ul
            .class("share-targets")
            .attr("aria-label", "Share targets")
            .children(
              targets.map((target) =>
                h.li.key(target.id).children(
                  h.button
                    .class("btn btn-quiet btn-wide share-target")
                    .disabled(model.handingOver !== null)
                    .on("click", ShareMessage.PickedTarget({ id: target.id }))
                    .children(Icon(h, target.icon), target.label)
                )
              )
            ),
        ];
      },
    });

    return AccessCard(h, { logoUrl: h.props.logoUrl, body });
  },
});

export const SharePage = SharePageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetSharedContent.layer.pipe(
        Layer.provide(SharedContentStore.layerBrowser)
      ),
      HandOver.layer
    )
  )
);
