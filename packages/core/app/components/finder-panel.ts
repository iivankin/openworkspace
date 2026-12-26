import { SessionUser } from "@open-workspace/core/shared/api";
import { Context, Effect, Layer, Option, Schema } from "effect";
import type { HttpClient } from "effect/http";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { Autocomplete, Dialog } from "effect/ui/kit";
import { History, Search, X } from "lucide";

import { avatarPath } from "../../shared/avatar.ts";
import { GetAdminState } from "../admin/admin-queries.ts";
import type {
  FinderContext,
  FinderScope,
  FinderSource,
} from "../modules/contract.ts";
import { clientModules } from "../modules/registry.ts";
import { AppRoute } from "../routes.ts";
import { CoreClient } from "../services/core-client.ts";
import { ShellRoute } from "../shell-routes.ts";
import { keepLoaded } from "../ui/keep-loaded.ts";
import { Avatar } from "./avatar.ts";
import { RECENT_PREFIX } from "./finder-history.ts";

import "../styles/finder.css";
import { Icon } from "./icon.ts";

/** A Lucide icon node, `[tag, attributes][]`, as `Icon` draws it. */
const IconNodeSchema = Schema.mutable(
  Schema.Array(
    Schema.mutable(
      Schema.Tuple([
        Schema.String,
        Schema.Record(
          Schema.String,
          Schema.UndefinedOr(Schema.Union([Schema.String, Schema.Number]))
        ),
      ])
    )
  )
);

/** A finder row as the finder keeps it (`FinderResult`, plus the group it came from). */
const Result = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  detail: Schema.optionalKey(Schema.String),
  href: Schema.String,
  avatar: Schema.optionalKey(
    Schema.Struct({ name: Schema.String, src: Schema.NullOr(Schema.String) })
  ),
  icon: Schema.optionalKey(IconNodeSchema),
});

type Result = typeof Result.Type;

const Scope = Schema.Literals(["all", "mail", "people", "files"]);

type Scope = typeof Scope.Type;

const scopeLabels: Record<Scope, string> = {
  all: "Everything",
  mail: "Mail",
  people: "People",
  files: "Files",
};

/** "mail and people", in the style the app writes lists. */
const listFormat = new Intl.ListFormat("en-GB", { type: "conjunction" });

/** The modules' sources (`ClientModule.finderSources`). */
const sources: readonly FinderSource[] = clientModules.flatMap(
  (module) => module.finderSources ?? []
);

/** Who can open a person (Administration → People), where a result about one leads. */
const canReadPeople = (user: SessionUser) =>
  user.role === "admin" || user.permissions.includes("manage_people");

/** A module's source failed; its group says so and the others still show. */
export class FinderSourceFailed extends Schema.TaggedError<FinderSourceFailed>()(
  "FinderSourceFailed",
  {}
) {}

/** One module source's results for the text. */
export class SearchSource extends Query.Service<SearchSource>()(
  "finder/SearchSource",
  {
    args: {
      source: Schema.String,
      text: Schema.String,
      user: SessionUser,
      path: Schema.String,
      search: Schema.String,
    },
    success: Schema.Array(Result),
    error: FinderSourceFailed,
    staleTime: "30 seconds",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const context = yield* Effect.context<HttpClient.HttpClient>();

      return ({ source, text, ...where }) => {
        const found = sources.find((candidate) => candidate.id === source);

        if (found === undefined) return Effect.succeed([]);

        return found.search(text, where).pipe(
          Effect.map((results) =>
            results.map((result) => result satisfies Result)
          ),
          Effect.provide(context),
          Effect.mapError(() => new FinderSourceFailed())
        );
      };
    })
  );
}

/** Results picked from the finder, newest first: its "Recent" group, per user. */
export class FinderHistory extends Context.Service<
  FinderHistory,
  {
    readonly read: (userId: string) => Effect.Effect<readonly Result[]>;
    readonly remember: (userId: string, result: Result) => Effect.Effect<void>;
  }
>()("finder/FinderHistory") {
  static readonly layerBrowser = Layer.sync(FinderHistory)(() => {
    const decode = Schema.decodeUnknownOption(
      Schema.fromJsonString(Schema.Array(Result))
    );

    // Storage blocked (private mode, a policy) throws: Recent is just empty.
    const read = (userId: string) =>
      Effect.try(() => localStorage.getItem(RECENT_PREFIX + userId)).pipe(
        Effect.orElseSucceed(() => null),
        Effect.map((json) => Option.getOrElse(decode(json ?? "[]"), () => []))
      );

    return {
      read,
      remember: (userId, result) =>
        Effect.flatMap(read(userId), (recent) =>
          Effect.sync(() => {
            const next = [
              result,
              ...recent.filter((item) => item.href !== result.href),
            ].slice(0, 6);

            try {
              localStorage.setItem(
                RECENT_PREFIX + userId,
                JSON.stringify(next)
              );
            } catch {
              // Storage full or blocked: Recent just doesn't grow.
            }
          })
        ),
    };
  });
}

const RecentTag = Query.Tag("finder/recent");

export class GetRecentPicks extends Query.Service<GetRecentPicks>()(
  "finder/GetRecentPicks",
  {
    args: { userId: Schema.String },
    success: Schema.Array(Result),
    staleTime: "Infinity",
    tags: [RecentTag],
  }
) {
  static readonly layer = this.toLayer(
    FinderHistory.useSync(
      (history) =>
        ({ userId }) =>
          history.read(userId)
    )
  );
}

/** Puts a picked result at the top of Recent. */
export class RememberPick extends Command.Service<RememberPick>()(
  "finder/RememberPick",
  {
    args: { userId: Schema.String, result: Result },
    invalidates: () => [RecentTag],
  }
) {
  static readonly layer = this.toLayer(
    FinderHistory.useSync(
      (history) =>
        ({ userId, result }) =>
          history.remember(userId, result)
    )
  );
}

export const FinderMessage = UiSchema.TaggedEnum({
  Opened: {},
  /** Closed with `text` in the field: it stays on screen while the finder fades out. */
  Closed: { text: Schema.String },
  FadedOut: {},
  UpdatedQuery: { text: Schema.String },
  ClickedClear: {},
  PickedScope: { scope: Scope },
  /** Enter on the highlighted row: the finder navigates. */
  PickedResult: { result: Result, remember: Schema.Boolean },
  /** A plain click on a row's link: the Router follows it, the finder closes. */
  FollowedResult: { result: Result, remember: Schema.Boolean },
  ClickedOpenSearch: {},
  RequestedCloseFinderDialog: {},
  /** The field gained or lost focus: a touch on it then focuses it itself. */
  FocusedField: { focused: Schema.Boolean },
  /** A finger on the field while it isn't focused (the keyboard is down). */
  TouchedField: {},
});

export const FinderEvents = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  /** The text changed: it is the URL's (`?find=`). */
  ChangedText: { text: Schema.String },
});

/** A row on screen; a source's "Show all" row isn't kept in Recent. */
type Row = { readonly result: Result; readonly remember: boolean };

type Group = {
  readonly id: string;
  readonly label: string;
  readonly rows: readonly Row[];
  readonly failed?: boolean;
};

const SearchInput = Html.ref("FinderInput", "input");

/*
 * The field is focused without scrolling the page: on a phone it sits at the
 * bottom, and iOS would otherwise scroll the whole page up to keep it clear
 * of the keyboard, then the field and results jump back above it.
 */
const focusField = HtmlCommand.focus(SearchInput, () => Component.noop, {
  preventScroll: true,
});

/** Opened by typing, the field starts with that letter: the next goes after it. */
const caretAtEnd = (text: string) =>
  HtmlCommand.select(SearchInput, () => Component.noop, {
    start: text.length,
  });

const matches = (text: string, ...fields: readonly string[]) => {
  const needle = text.toLowerCase();

  return fields.some((field) => field.toLowerCase().includes(needle));
};

/** What the finder on screen searches for: closed, the text it fades out with; null once it is gone. */
const shownText = (
  props: { readonly open: boolean; readonly text: string },
  model: { readonly leaving: string | null }
) => (props.open ? props.text : model.leaving);

export const FinderPanelNoDeps = Html.component({
  name: "FinderPanel",
  props: Schema.Struct({
    open: Schema.Boolean,
    /** What is searched for: the URL's `?find=`. */
    text: Schema.String,
    user: SessionUser,
    /** Where the app is, for sources that search the open place (mail's folder). */
    path: Schema.String,
    search: Schema.String,
    /** The current tab's icon: on a phone, the circle that closes the finder shows it. */
    tabIcon: Schema.NullOr(IconNodeSchema),
  }),
  model: Schema.Struct({
    scope: Scope,
    fieldFocused: Schema.Boolean,
    /** What was searched for, while the closed finder fades out: its results stay until it is gone. */
    leaving: Schema.NullOr(Schema.String),
    /** Closed by its button, Escape or a press beside it: it fades out. Else (a swipe back, a picked result) it goes at once. */
    fades: Schema.Boolean,
  }),
  message: FinderMessage,
  events: FinderEvents,
  queries: {
    people: {
      query: GetAdminState,
      args: ({ props, model }) =>
        shownText(props, model) !== null && canReadPeople(props.user)
          ? {}
          : undefined,
    },
    recent: {
      query: GetRecentPicks,
      args: ({ props, model }) =>
        shownText(props, model) === null
          ? undefined
          : { userId: props.user.id },
    },
    found: {
      queryMany: SearchSource,
      debounce: "200 millis",
      args: ({ props, model }) => {
        const text = shownText(props, model)?.trim() ?? "";

        if (text === "") return [];

        return sources.flatMap((source) =>
          model.scope === "all" || model.scope === source.scope
            ? [
                {
                  source: source.id,
                  text,
                  user: props.user,
                  path: props.path,
                  search: props.search,
                },
              ]
            : []
        );
      },
    },
  },
  restore: false,
}).make({
  init: () => ({
    scope: "all",
    fieldFocused: false,
    leaving: null,
    fades: false,
  }),
  onPropsChange: (props, previous) =>
    props.open === previous.open
      ? undefined
      : props.open
        ? FinderMessage.Opened()
        : FinderMessage.Closed({ text: previous.text }),
  update: ($, message) => {
    // Following a result leaves the finder's entry behind: Back shows the search again.
    const remembering = (result: Result, remember: boolean) =>
      remember
        ? $.run(
            RememberPick.make({ userId: $.props.user.id, result }).pipe(
              Command.asNoop
            )
          )
        : $.evolve({});

    return FinderMessage.match(message, {
      Opened: () =>
        $.evolve({ scope: "all", leaving: null, fades: false })
          .run(focusField)
          .run(caretAtEnd($.props.text)),
      Closed: ({ text }) => $.evolve({ leaving: text }),
      FadedOut: () => $.evolve({ leaving: null }),
      UpdatedQuery: ({ text }) => $.emit(FinderEvents.ChangedText({ text })),
      ClickedClear: () =>
        $.emit(FinderEvents.ChangedText({ text: "" })).run(focusField),
      PickedScope: ({ scope }) => $.evolve({ scope }).run(focusField),
      PickedResult: ({ result, remember }) =>
        remembering(result, remember).run(
          // The Router's own routes, so a module's query keys stay in the route.
          Option.match(ShellRoute.parse(result.href), {
            onNone: () => Router.Back.make().pipe(Command.asNoop),
            onSome: (route) =>
              Router.push(ShellRoute, route).pipe(Command.asNoop),
          })
        ),
      FollowedResult: ({ result, remember }) => remembering(result, remember),
      ClickedOpenSearch: () => $.emit(FinderEvents.RequestedOpen()),
      RequestedCloseFinderDialog: () =>
        $.evolve({ fades: true }).emit(FinderEvents.RequestedClose()),
      FocusedField: ({ focused }) => $.evolve({ fieldFocused: focused }),
      TouchedField: () => $.run(focusField),
    });
  },
  view: (h, model) => {
    const { user } = h.props;
    const typed = shownText(h.props, model) ?? "";

    const context: FinderContext = {
      user,
      path: h.props.path,
      search: h.props.search,
    };

    const groups = groupsOf(
      { text: typed, scope: model.scope },
      context,
      h.queries
    );

    // What this person can search: people, and what the modules bring.
    const searched = (["mail", "people", "files"] as const).filter(
      (scope: FinderScope) =>
        scope === "people"
          ? canReadPeople(user)
          : sources.some((source) => source.scope === scope)
    );

    const scopes: readonly Scope[] = ["all", ...searched];

    // Each row is an item: its value is its place on screen. Its label is
    // the value too: the finder's text never takes a row's label (mode
    // "none"), and the text a pick asks for names the row that was picked.
    const rows = groups.flatMap((group) =>
      group.rows.map((row, index) => ({
        value: `${group.id}/${index}`,
        group: group.id,
        ...row,
      }))
    );

    const failed = groups.filter((group) => group.failed === true);
    const text = typed.trim();

    const loading =
      text !== "" &&
      ((searchesPeople(model.scope, user) &&
        AsyncResult.isInitial(h.queries.people)) ||
        h.queries.found.some(
          (entry) => AsyncResult.isInitial(entry.result) || entry.result.waiting
        ));

    const lead = (result: Result) =>
      result.avatar === undefined
        ? h.span.class("fr-icon").children(Icon(h, result.icon ?? Search))
        : Avatar(h, {
            name: result.avatar.name,
            src: result.avatar.src,
            size: "sm",
          });

    // An inline autocomplete, as in a command palette: the list is always
    // shown with its first row highlighted, the arrow keys move through it,
    // Enter opens the highlighted row.
    const search = Autocomplete(h, {
      key: "finder",
      props: {
        open: false,
        inline: true,
        value: typed,
        items: rows.map(({ value, group }) => ({
          value,
          label: value,
          group,
        })),
        mode: "none",
        autoHighlight: "always",
        highlightItemOnHover: true,
      },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => undefined,
        // Typing changes the text; Enter on a row asks for its label, its
        // value. Escape is the dialog's: it closes the finder.
        Updated: ({ value, reason }) => {
          if (reason === "input-change") {
            return FinderMessage.UpdatedQuery({ text: value });
          }

          const picked =
            reason === "item-press"
              ? rows.find((row) => row.value === value)
              : undefined;

          return (
            picked &&
            FinderMessage.PickedResult({
              result: picked.result,
              remember: picked.remember,
            })
          );
        },
        Highlighted: () => undefined,
        Settled: () => undefined,
      },
      // `display: contents`: the field, scopes and results stay the box's rows.
      view: (finder) =>
        h.div.style({ display: "contents" }).children(
          h.div.class("fin").children(
            h.span.class("fin-icon").children(Icon(h, Search)),
            finder.input(
              h.input
                .ref(SearchInput)
                .attrs({
                  type: "search",
                  placeholder:
                    `Search ${listFormat.format(searched.map((scope) => scopeLabels[scope].toLowerCase()))}`.trim(),
                  "aria-label": "Search",
                  autocomplete: "off",
                  spellcheck: "false",
                  enterkeyhint: "search",
                })
                .on("focus", FinderMessage.FocusedField({ focused: true }))
                .on("blur", FinderMessage.FocusedField({ focused: false }))
                // A tap on the field with the keyboard down focuses it the same
                // way as opening does; once it is focused, taps move the caret.
                .on(
                  "mousedown",
                  ({ pointerType }) =>
                    pointerType === "touch" && !model.fieldFocused
                      ? FinderMessage.TouchedField()
                      : undefined,
                  { preventDefault: true }
                )
            ),
            typed !== "" &&
              h.button
                .class("fin-clear")
                .attrs({ type: "button", "aria-label": "Clear search" })
                .on("click", FinderMessage.ClickedClear())
                .children(Icon(h, X)),
            h.kbd.class("fin-hint").children("esc")
          ),
          scopes.length > 1 &&
            h.div
              .class("fscope")
              .attrs({ role: "group", "aria-label": "Search in" })
              .children(
                scopes.map((scope) =>
                  h.button
                    .key(scope)
                    .attrs({
                      type: "button",
                      "aria-pressed": scope === model.scope ? "true" : "false",
                    })
                    .on("click", FinderMessage.PickedScope({ scope }))
                    .children(scopeLabels[scope])
                )
              ),
          h.div.class("fresults").children(
            finder.list(h.div.attr("aria-label", "Results")).children(
              finder.groups.map(({ key: group = "", items }) =>
                finder.group({ element: h.div.key(group), group }).children(
                  finder
                    .groupLabel({ element: h.div.class("fgroup"), group })
                    .children(
                      groups.find((item) => item.id === group)?.label ?? ""
                    ),
                  items.map(({ value }) => {
                    const row = rows.find((item) => item.value === value);

                    if (row === undefined) return null;

                    const { result, remember } = row;

                    // Each row holds a real link: middle-click, a new tab
                    // and Copy link work. A plain click is the Router's to
                    // follow; the link's own handler takes it before the
                    // row's pick, which would navigate as well.
                    return finder
                      .item({ element: h.div.class("fr"), value })
                      .children(
                        h.a
                          .class("fr-link")
                          .attrs({ href: result.href, tabindex: "-1" })
                          .on("click", ({ button, ctrl, meta, shift, alt }) =>
                            button === 0 && !ctrl && !meta && !shift && !alt
                              ? FinderMessage.FollowedResult({
                                  result,
                                  remember,
                                })
                              : undefined
                          )
                          .children(
                            lead(result),
                            h.span
                              .class("fr-text")
                              .children(
                                h.b(result.title),
                                result.detail !== undefined &&
                                  h.small(result.detail)
                              )
                          )
                      );
                  })
                )
              )
            ),
            failed.map((group) =>
              h.p
                .key(`failed-${group.id}`)
                .class("fnote")
                .children(
                  `Couldn't search ${group.label.toLowerCase()}. Try again in a moment.`
                )
            ),
            finder
              .empty(h.div.class("fempty"))
              .children(
                !loading &&
                  failed.length === 0 &&
                  (text === ""
                    ? h.span.children(
                        Icon(h, History),
                        "What you open from here shows up under Recent."
                      )
                    : `Nothing matches “${text}”.`)
              )
          )
        ),
    });

    return h.div.class("finder-host").children(
      // On a phone: the round glass button next to the tab bar, which becomes the field.
      !h.props.open &&
        h.button
          .class("finder-circle")
          .attrs({ type: "button", "aria-label": "Search" })
          .on("click", FinderMessage.ClickedOpenSearch())
          .children(Icon(h, Search)),
      Dialog(h, {
        props: { open: h.props.open },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => FinderMessage.RequestedCloseFinderDialog(),
          Settled: ({ open }) => (open ? undefined : FinderMessage.FadedOut()),
        },
        view: (dialog) =>
          h.div.style({ display: "contents" }).children(
            dialog.portal(h.div)?.children(
              dialog.backdrop(
                h.div.class("finder-backdrop", model.fades && "fades")
              ),
              dialog.viewport(h.div.class("finder")).children(
                dialog
                  .popup(
                    h.div
                      .class("fbox", model.fades && "fades")
                      .attr("aria-label", "Search")
                  )
                  .children(
                    search,
                    // On a phone: the tab bar folded to the current tab,
                    // which closes the search.
                    h.button
                      .class("finder-cancel", h.props.tabIcon !== null && "tab")
                      .attrs({ type: "button", "aria-label": "Close search" })
                      .on("click", FinderMessage.RequestedCloseFinderDialog())
                      .children(Icon(h, h.props.tabIcon ?? X))
                  )
              )
            )
          ),
      })
    );
  },
});

/** Whether the text is looked for among people. */
const searchesPeople = (scope: Scope, user: SessionUser) =>
  (scope === "all" || scope === "people") && canReadPeople(user);

/**
 * The groups on screen: Recent (nothing typed), People, then each
 * source's, its "Show all" row first.
 */
function groupsOf(
  model: { readonly text: string; readonly scope: Scope },
  context: FinderContext,
  queries: {
    readonly people: AsyncResult.AsyncResult<
      {
        readonly users: readonly {
          readonly id: string;
          readonly name: string;
          readonly email: string;
          readonly avatarId: string | null;
          readonly status: string;
        }[];
      },
      unknown
    >;
    readonly recent: AsyncResult.AsyncResult<readonly Result[], unknown>;
    readonly found: readonly {
      readonly args: { readonly source: string };
      readonly result: AsyncResult.AsyncResult<readonly Result[], unknown>;
    }[];
  }
) {
  const text = model.text.trim();
  const groups: Group[] = [];
  const kept = (result: Result) => ({ result, remember: true }) satisfies Row;

  if (
    text === "" &&
    model.scope === "all" &&
    AsyncResult.isSuccess(queries.recent) &&
    queries.recent.value.length > 0
  ) {
    groups.push({
      id: "recent",
      label: "Recent",
      rows: queries.recent.value.slice(0, 5).map(kept),
    });
  }

  if (searchesPeople(model.scope, context.user)) {
    // A failed refresh searches the directory it had.
    const directory = keepLoaded(queries.people);
    const failed = AsyncResult.isFailure(directory);

    const people = (
      AsyncResult.isSuccess(directory) ? directory.value.users : []
    )
      .filter(
        (person) =>
          person.status !== "disabled" &&
          (text === "" || matches(text, person.name, person.email))
      )
      .slice(0, text === "" ? 5 : 8)
      .map((person) =>
        kept({
          id: person.id,
          title: person.name,
          detail: person.email,
          href: AppRoute.AdminItem.href({
            params: { section: "people", id: person.id },
          }),
          avatar: {
            name: person.name,
            src:
              person.avatarId === null
                ? null
                : avatarPath(person.id, person.avatarId, 128),
          },
        })
      );

    if (people.length > 0 || failed) {
      groups.push({ id: "people", label: "People", rows: people, failed });
    }
  }

  for (const entry of queries.found) {
    const source = sources.find(
      (candidate) => candidate.id === entry.args.source
    );

    if (source === undefined) continue;

    const all: Row[] = source.showAll
      ? [{ result: source.showAll(text, context), remember: false }]
      : [];

    const found = AsyncResult.isSuccess(entry.result)
      ? entry.result.value.map(kept)
      : [];

    const failed = AsyncResult.isFailure(entry.result);

    if (all.length > 0 || found.length > 0 || failed) {
      groups.push({
        id: source.id,
        label: source.label,
        rows: [...all, ...found],
        failed,
      });
    }
  }

  return groups;
}

export const FinderPanel = FinderPanelNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetAdminState.layer,
      SearchSource.layer,
      GetRecentPicks.layer,
      RememberPick.layer
    ).pipe(Layer.provide([CoreClient.layer, FinderHistory.layerBrowser]))
  )
);
