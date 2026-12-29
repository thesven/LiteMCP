import { MCPAuthenticate } from './types.js';

/**
 * Creates an `authenticate` function that accepts one shared bearer token.
 *
 * Suits a private server whose clients can all send an `Authorization` header. Everyone who
 * holds the token is the same caller, so use OAuth when other people will connect.
 *
 * If the expected token is missing or empty, the returned function throws, and `MCPServer`
 * answers every request with a 500 instead of letting it through.
 *
 * Needs the Web Crypto API as a global: Cloudflare Workers, Node.js 20+, Deno, Bun.
 *
 * @param getToken - Returns the expected token. Receives the `env` passed to `handleRequest`.
 * @returns Function for the `authenticate` option of `MCPServer`
 *
 * @example
 * ```typescript
 * const server = new MCPServer(
 *   { name: "my-server", version: "1.0.0" },
 *   { tools: {} },
 *   { authenticate: createBearerAuth(env => env.MCP_AUTH_TOKEN) }
 * );
 * ```
 */
export function createBearerAuth(getToken: (env: any) => string | undefined): MCPAuthenticate {
  return async (request, env) => {
    const expected = getToken(env);
    if (!expected) {
      throw new Error('The expected bearer token is not set');
    }

    const header = request.headers.get('Authorization') ?? '';
    const given = /^Bearer +(\S+)$/i.exec(header)?.[1];
    if (!given || !(await tokensMatch(given, expected))) {
      return null;
    }

    return { id: 'bearer-token' };
  };
}

/**
 * Compares two tokens without revealing, through timing, how much of the secret matched.
 * Hashing first gives both sides the same length, so the secret's length stays hidden too.
 */
async function tokensMatch(given: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(given)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  const left = new Uint8Array(a);
  const right = new Uint8Array(b);

  let difference = 0;
  for (let i = 0; i < left.length; i++) {
    difference |= left[i] ^ right[i];
  }
  return difference === 0;
}
