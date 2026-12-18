// Unit tests parse HTML with jsdom's DOMParser (the browser's in the app).
import { JSDOM } from "jsdom";

import { setHtmlParser } from "../parse/html.ts";

const { window } = new JSDOM("<!doctype html><html><body></body></html>");

setHtmlParser(new window.DOMParser());

export { window };
