import type { SessionUser } from "@open-workspace/core/shared/api";

import type { AccessLink } from "../../shared/api/groups/admin-people.ts";
import {
  created,
  demoDirectory,
  noWebhooks,
  stateOf,
  upToDate,
} from "../../testing/play/admin.ts";
import type { FakeApi } from "../../testing/play/fake-api.ts";
import { demoApi } from "./demo.fixture.ts";

export {
  demoDirectory,
  demoTeams,
  demoUsers,
  noWebhooks,
  stateOf,
  team,
  upToDate,
} from "../../testing/play/admin.ts";

export type { Directory } from "../../testing/play/admin.ts";

/**
 * The demo API for administration, signed in as `viewer`: the directory
 * (people, teams), its writes, and no newer release.
 */
export function adminApi(viewer: SessionUser, directory = demoDirectory()) {
  let links = 0;

  const accessLink = (userId: string) => {
    const person = directory.users.find((user) => user.id === userId);

    const kind: AccessLink["kind"] =
      person?.status === "invited" ? "invitation" : "recovery";

    links++;

    return {
      ok: true as const,
      accessLink: {
        kind,
        url: `http://workspace.test/${kind === "invitation" ? "invite" : "recover"}/token${links}`,
        expiresAt: "2026-12-17T10:00:00.000Z",
        userId,
      },
    };
  };

  const notFound = {
    ok: false as const,
    error: { code: "NOT_FOUND" as const, message: "User not found" },
  };

  const api: FakeApi = demoApi(viewer, {
    adminPeople: {
      state: () => stateOf(directory, api.user ?? viewer),
      userSessions: () => ({ ok: true, sessions: [] }),
      userAppPasswords: () => ({ ok: true, passwords: [] }),
      invite: ({ payload }) => {
        if (directory.users.some((user) => user.email === payload.email)) {
          return {
            ok: false,
            error: {
              code: "CONFLICT",
              message: "Someone already uses this address",
            },
          };
        }

        const id = `usr_invited_${directory.users.length}`;

        directory.users.push({
          id,
          name: payload.name,
          avatarId: null,
          role: "member",
          status: "invited",
          permissions: [],
          createdAt: created,
          email: payload.email,
        });

        return accessLink(id);
      },
      createAccessLink: ({ params }) => accessLink(params.id),
      updateUser: ({ params, payload }) => {
        const index = directory.users.findIndex(
          (user) => user.id === params.id
        );

        const person = directory.users[index];

        if (!person) return notFound;

        const role = payload.role ?? person.role;

        directory.users[index] = {
          ...person,
          name: payload.name ?? person.name,
          status: payload.status ?? person.status,
          role,
          permissions:
            role === "admin" ? [] : (payload.permissions ?? person.permissions),
        };

        return { ok: true };
      },
      deleteUser: ({ params }) => {
        directory.users = directory.users.filter(
          (user) => user.id !== params.id
        );
        directory.teams = directory.teams.map((item) => ({
          ...item,
          members: item.members.filter((member) => member.userId !== params.id),
        }));

        return { ok: true, userId: params.id };
      },
    },
    adminTeams: {
      changePersonTeams: ({ params, payload }) => {
        directory.teams = directory.teams.map((item) => {
          const others = item.members.filter(
            (member) => member.userId !== params.userId
          );

          if (payload.add.includes(item.id)) {
            return {
              ...item,
              members: [...others, { userId: params.userId, permissions: [] }],
            };
          }

          return payload.remove.includes(item.id)
            ? { ...item, members: others }
            : item;
        });

        return { ok: true };
      },
      updateTeam: ({ params, payload }) => {
        const index = directory.teams.findIndex(
          (item) => item.id === params.id
        );

        const current = directory.teams[index];

        if (!current) return notFound;

        const removed = payload.members?.removed ?? [];
        const added = payload.members?.added ?? [];
        const everyone = payload.everyone ?? current.everyone;

        directory.teams[index] = {
          ...current,
          name: payload.name ?? current.name,
          slug: payload.slug ?? current.slug,
          description:
            payload.description === undefined
              ? current.description
              : payload.description,
          everyone,
          // A team for everyone keeps no member rows.
          members: everyone
            ? []
            : [
                ...current.members.filter(
                  (member) =>
                    !removed.includes(member.userId) &&
                    !added.some((item) => item.userId === member.userId)
                ),
                ...added.map((member) => ({
                  userId: member.userId,
                  permissions: member.permissions ?? [],
                })),
              ],
        };

        return { ok: true };
      },
    },
    adminWorkspace: { updates: () => upToDate },
    adminWebhooks: { list: () => noWebhooks },
  });

  return { api, directory };
}
