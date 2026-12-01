/**
 * @file The one OpenAI-compatible endpoint resolution: the base URL, the
 * optional bearer credential, and whether the endpoint is loopback.
 *
 * Both HTTP paths — eval's adapter and the authoring commands' preparation —
 * resolve through here, so they cannot drift: a loopback base URL
 * (`localhost`, `127.0.0.0/8`, `::1`) makes the key optional, because a local
 * server typically authenticates nobody, while any other host still requires
 * one. The loopback flag also drives the spend estimate's local-endpoint
 * statement, so the wording and the header follow the same decision.
 */
import { lookupSecret } from "../eval/secrets.js";
import type { SecretLookupOptions } from "../eval/secrets.js";
import { OperatorError } from "./error.js";

/** The environment variable the endpoint's base URL comes from. */
export const OPENAI_BASE_URL_VARIABLE = "OPENAI_BASE_URL";

/** The environment variable the bearer credential comes from. */
export const OPENAI_API_KEY_VARIABLE = "OPENAI_API_KEY";

/** The endpoint used when the base-URL variable is unset. */
export const OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";

/**
 * Whether a base URL points at the operator's own machine.
 *
 * Loopback means the loopback hostname or any address in `127.0.0.0/8`, plus
 * `::1`. An unparseable URL is treated as remote: it is not proven local, and
 * only a proven local endpoint may drop the credential requirement.
 */
export function isLoopbackBaseUrl(baseUrl: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(baseUrl).hostname;
  } catch {
    return false;
  }
  const bare = hostname.replace(/^\[|\]$/g, "");
  return bare === "localhost" || bare === "::1" || /^127\.\d+\.\d+\.\d+$/.test(bare);
}

/**
 * The base URL a command prices and calls: an explicit override, then the
 * given environment (the process environment when absent), then the default.
 */
export function openAiBaseUrlFor(env?: NodeJS.ProcessEnv): string {
  return (env ?? process.env)[OPENAI_BASE_URL_VARIABLE] ?? OPENAI_DEFAULT_BASE_URL;
}

/** Whether the endpoint a command's estimate prices points at loopback. */
export function localEndpointLoopback(env?: NodeJS.ProcessEnv): boolean {
  return isLoopbackBaseUrl(openAiBaseUrlFor(env));
}

/** The resolved endpoint an openai-compatible call goes to. */
export interface OpenAiEndpoint {
  /** The base URL, without the trailing `/chat/completions`. */
  readonly baseUrl: string;
  /**
   * The bearer credential, when one was found. Absent on a keyless loopback
   * endpoint — the transport then sends no Authorization header at all.
   */
  readonly apiKey?: string;
  /** Whether the base URL points at loopback. */
  readonly loopback: boolean;
}

/** Configuration for resolving the endpoint; no option accepts a credential. */
export interface ResolveOpenAiEndpointOptions {
  /** An endpoint override; otherwise `OPENAI_BASE_URL` and then the default apply. */
  readonly baseUrl?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly readFileImpl?: SecretLookupOptions["readFileImpl"];
  readonly lookupSecretImpl?: typeof lookupSecret;
}

/**
 * Resolve the endpoint and, when it is not loopback, require the credential.
 * The key is looked up in the environment and then the working directory's
 * gitignored `.env.local`, exactly as before; a loopback base URL with no key
 * resolves to a keyless endpoint instead of refusing.
 */
export function resolveOpenAiEndpoint(options: ResolveOpenAiEndpointOptions = {}): OpenAiEndpoint {
  const env = options.env ?? process.env;
  const baseUrl = options.baseUrl ?? openAiBaseUrlFor(env);
  const loopback = isLoopbackBaseUrl(baseUrl);
  const lookup = options.lookupSecretImpl ?? lookupSecret;
  const secret = lookup(OPENAI_API_KEY_VARIABLE, {
    env,
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.readFileImpl === undefined ? {} : { readFileImpl: options.readFileImpl }),
  });
  if (secret.value === undefined) {
    if (!loopback) {
      throw new OperatorError(
        `the ${OPENAI_API_KEY_VARIABLE} credential is not set — the backend needs one, and secrets ` +
          `never ride flags. The CLI looked in the environment and in the file ${secret.filePath} ` +
          `(fix: export ${OPENAI_API_KEY_VARIABLE}, or put ${OPENAI_API_KEY_VARIABLE}=<key> in that ` +
          `file; a loopback ${OPENAI_BASE_URL_VARIABLE} needs no key)`,
      );
    }
    return { baseUrl, loopback };
  }
  return { baseUrl, apiKey: secret.value, loopback };
}
