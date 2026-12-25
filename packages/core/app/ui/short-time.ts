/**
 * A time typed without its colon: "3pm", "8 AM", "15", "930", "1530",
 * "9.15" and "330p". Null for anything else, and for what has a colon, which the time
 * field reads itself.
 */
export function parseShortTime(text: string) {
  const typed = /^(\d{1,2})(?:\.?(\d{2}))?\s*(?:([ap])\.?(?:m\.?)?)?$/iu.exec(
    text.trim()
  );

  if (!typed) return null;
  const [, hours, minutes = "00", half] = typed;
  let hour = Number(hours);

  if (half !== undefined) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half.toLowerCase() === "p" ? 12 : 0);
  }

  return hour > 23 || Number(minutes) > 59
    ? null
    : `${String(hour).padStart(2, "0")}:${minutes}`;
}
