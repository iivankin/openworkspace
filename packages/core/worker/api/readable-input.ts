import { Layer } from "effect";

import { ReadableInput } from "../../shared/api/readable-input";
import { readableDecodeErrors } from "./validation";

/** `ReadableInput`'s implementation: decode failures become BAD_REQUEST sentences. */
export const ReadableInputLive = Layer.succeed(ReadableInput)(
  ReadableInput.of((httpEffect) => readableDecodeErrors(httpEffect))
);
