import type { Html } from "effect/ui/html";

export function initials(name: string) {
  const words = name.trim().split(/\s+/u).filter(Boolean);

  const first = words[0];
  const last = words.at(-1);

  const letters =
    words.length > 1 && first !== undefined && last !== undefined
      ? [first[0], last[0]]
      : [name.trim()[0] ?? "?"];

  return letters.join("").toUpperCase();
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
