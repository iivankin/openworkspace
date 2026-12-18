import { z } from "zod";

import { isValidExternalEmailAddress } from "../../shared/email-address";
import { isValidXmlCharacters } from "../../shared/sso-fields";
import { normalizeEmail } from "../lib/ids";

const XML_CHARACTERS_ERROR =
  "Value contains characters that are not allowed in XML";

export const userNameSchema = z
  .string()
  .trim()
  .min(2)
  .max(80)
  .refine(isValidXmlCharacters, XML_CHARACTERS_ERROR);

export const emailSchema = z
  .string()
  .refine(isValidExternalEmailAddress, "Enter a valid email address")
  .max(254)
  .transform(normalizeEmail);
