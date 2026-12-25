import type { Html } from "effect/ui/html";

export function initials(name: string) {
  // Words that begin with a letter or a digit: not an emoji, half of which is no character.
  const letters = name
    .split(/\s+/u)
    .flatMap((word) => /^[\p{L}\p{N}]/u.exec(word) ?? []);

  const first = letters[0] ?? /[\p{L}\p{N}]/u.exec(name)?.[0] ?? "?";
  const last = letters.length > 1 ? letters.at(-1) : "";

  return `${first}${last}`.toUpperCase();
}

/** A person's photo, or their initials on the warm "me" gradient. */
export const Avatar = <M>(
  h: Html.H<M>,
  options: {
    readonly name: string;
    readonly src: string | null;
    readonly size?: "sm" | "md" | "lg";
    /** The photo's text where it is the subject (a profile), else it is decorative. */
    readonly alt?: string;
  }
) =>
  options.src === null
    ? h.span
        .class("avatar", "me-face", `avatar-${options.size ?? "md"}`)
        .attr("aria-hidden", "true")
        .children(initials(options.name))
    : h.img
        .class("avatar", `avatar-${options.size ?? "md"}`)
        .attrs({ src: options.src, alt: options.alt ?? "" });
