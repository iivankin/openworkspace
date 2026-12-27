import * as dns from "@distilled.cloud/cloudflare/dns";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

export type CnameRecordProps = {
  zoneId: string;
  /** The record's full name, e.g. `_mta-sts.example.com`. */
  name: string;
  target: string;
};

/**
 * A CNAME the domain may have already, set up by hand. That one is used as
 * it is and stays when this goes; one this made goes with it. Alchemy's own
 * DNS record can't tell the two apart.
 */
export type CnameRecord = Resource<
  "OpenWorkspace.CnameRecord",
  CnameRecordProps,
  {
    zoneId: string;
    recordId: string;
    /** Whether this created the record, rather than finding it there. */
    created: boolean;
  }
>;

export const CnameRecord = Resource<CnameRecord>("OpenWorkspace.CnameRecord");

export class NameTaken extends Data.TaggedError("NameTaken")<{
  message: string;
}> {}

const cnameRecordProvider = Provider.succeed(CnameRecord, {
  reconcile: Effect.fn(function* ({
    news,
    output,
  }: {
    news: CnameRecordProps;
    output?: CnameRecord["Attributes"];
  }) {
    const { zoneId, name, target } = news;

    const [existing] = Array.from(
      yield* dns.listRecords
        .items({ zoneId, name: { exact: name } })
        .pipe(Stream.runCollect)
    );

    if (!existing) {
      const made = yield* dns.createRecord({
        zoneId,
        name,
        type: "CNAME",
        content: target,
        ttl: 1,
        proxied: false,
      });

      return { zoneId, recordId: String(made.id), created: true };
    }

    if (existing.type !== "CNAME" || existing.content !== target) {
      return yield* new NameTaken({
        message: `${name} already has a ${existing.type} record, "${String(existing.content)}", where the deploy needs a CNAME to ${target}. Delete it, or turn off the feature that needs the CNAME.`,
      });
    }

    return {
      zoneId,
      recordId: String(existing.id),
      created: existing.id === output?.recordId && output?.created === true,
    };
  }),

  delete: ({ output }: { output: CnameRecord["Attributes"] }) =>
    output.created
      ? dns
          .deleteRecord({ zoneId: output.zoneId, dnsRecordId: output.recordId })
          .pipe(
            Effect.catchTag("RecordNotFound", () => Effect.void),
            Effect.asVoid
          )
      : Effect.void,

  read: ({ output }: { output?: CnameRecord["Attributes"] }) =>
    Effect.succeed(output),
  list: () => Effect.succeed([]),
});

/** The provider for `CnameRecord`. */
export const cnameRecordProviders = () => cnameRecordProvider;
