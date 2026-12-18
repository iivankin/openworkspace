/** Preload for core's Play tests (`bun run test:play`): core alone, no module installed. */
import { installPlayEnvironment } from "../../testing/play/environment.ts";

installPlayEnvironment();
