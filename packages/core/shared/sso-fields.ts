/**
 * The fields single sign-on apps are made of, checked the same way wherever
 * an app comes from: the admin API, the deployment's declarations, or a
 * backup being restored.
 */
import { z } from "zod";

import {
  ENTITY_ID_ERROR,
  isAllowedOidcClientRedirectUri,
  isAllowedOidcRedirectUri,
  isSamlEntityId,
  isValidXmlCharacters,
  normalizeAllowedOidcOrigin,
  OIDC_REDIRECT_URI_ERROR,
  ORIGIN_ERROR,
  REDIRECT_URI_ERROR,
  SERVER_CALLBACK_URL_ERROR,
  XML_CHARACTERS_ERROR,
} from "./sso-checks.ts";

export {
  isAllowedOidcClientRedirectUri,
  isAllowedOidcRedirectUri,
  isSamlEntityId,
  isValidXmlCharacters,
  normalizeAllowedOidcOrigin,
  usesAppScheme,
  XML_CHARACTERS_ERROR,
} from "./sso-checks.ts";

/** A web address an app receives people at: HTTPS (or HTTP on loopback), no fragment. */
export const redirectUriSchema = z
  .url()
  .max(2048)
  .refine(isAllowedOidcRedirectUri, REDIRECT_URI_ERROR);

/** Where an OIDC app sends people back: a web address, or its own scheme. */
export const oidcRedirectUriSchema = z
  .string()
  .max(2048)
  .refine(isAllowedOidcClientRedirectUri, OIDC_REDIRECT_URI_ERROR);

/** An origin an app's browser code calls from, normalized to scheme and host. */
export const originSchema = z
  .url()
  .max(2048)
  .transform((value, context) => {
    const origin = normalizeAllowedOidcOrigin(value);

    if (!origin) {
      context.addIssue({
        code: "custom",
        message: ORIGIN_ERROR,
      });

      return z.NEVER;
    }

    return origin;
  });

/** Called by the Worker, never by a browser, so only public HTTPS is useful. */
export const serverCallbackUrlSchema = z
  .url()
  .max(2048)
  .refine((value) => {
    const url = new URL(value);

    return (
      url.protocol === "https:" && !url.username && !url.password && !url.hash
    );
  }, SERVER_CALLBACK_URL_ERROR);

export const samlEntityIdSchema = z
  .string()
  .trim()
  .min(1)
  .refine(isSamlEntityId, ENTITY_ID_ERROR);

/** Where a SAML app takes its assertions. */
export const acsUrlSchema = redirectUriSchema.refine(
  isValidXmlCharacters,
  XML_CHARACTERS_ERROR
);

/** An attribute name in SAML assertions. */
export const samlAttributeNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine(isValidXmlCharacters, XML_CHARACTERS_ERROR);
