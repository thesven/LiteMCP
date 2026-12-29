import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createBearerAuth } from '../auth.js';
import { MCPServer } from '../server.js';
import { MCPServerOptions } from '../types.js';

const TOKEN = 'correct-horse-battery-staple';
const ORIGIN = 'https://app.example.com';
const URL = 'https://mcp.example.com';

describe('caller authentication', () => {
  const toolHandler = vi.fn();
  const resourceHandler = vi.fn();

  function createServer(options: MCPServerOptions): MCPServer {
    const server = new MCPServer(
      { name: 'test-server', version: '1.0.0' },
      { tools: {}, resources: {} },
      options
    );
    server.addTool(
      {
        name: 'secret-tool',
        description: 'Must not run or be listed for strangers',
        inputSchema: { type: 'object', properties: {} },
      },
      toolHandler
    );
    server.addResource({ uri: 'test://secret', name: 'Secret' }, resourceHandler);
    return server;
  }

  function rpc(method: string, params?: any, headers: Record<string, string> = {}): Request {
    return new Request(URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
  }

  const callTool = (headers?: Record<string, string>) =>
    rpc('tools/call', { name: 'secret-tool', arguments: {} }, headers);

  const bearer = createBearerAuth(env => env?.MCP_AUTH_TOKEN);
  const env = { MCP_AUTH_TOKEN: TOKEN };
  const authorized = { Authorization: `Bearer ${TOKEN}` };

  beforeEach(() => {
    toolHandler.mockReset().mockResolvedValue({ content: [] });
    resourceHandler.mockReset().mockResolvedValue({ uri: 'test://secret', text: 'secret' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('constructor', () => {
    it('should refuse to create a server without an authenticate function', () => {
      const info = { name: 'test-server', version: '1.0.0' };
      const Untyped = MCPServer as any;

      expect(() => new Untyped(info)).toThrow('authenticate');
      expect(() => new Untyped(info, { tools: {} })).toThrow('authenticate');
      expect(() => new Untyped(info, { tools: {} }, {})).toThrow('authenticate');
      expect(() => new Untyped(info, { tools: {} }, { authenticate: true })).toThrow(
        'authenticate'
      );
    });
  });

  describe('unknown callers', () => {
    const requests: Array<[string, () => Request]> = [
      ['GET /tools/list', () => new Request(`${URL}/tools/list`)],
      ['GET with a sessionId', () => new Request(`${URL}?sessionId=1`)],
      ['GET to an unknown path', () => new Request(`${URL}/unknown`)],
      ['DELETE', () => new Request(URL, { method: 'DELETE' })],
      ['an empty POST', () => new Request(URL, { method: 'POST', body: '' })],
      ['initialize', () => rpc('initialize', {})],
      ['tools/list', () => rpc('tools/list')],
      ['tools/call', () => callTool()],
      ['resources/list', () => rpc('resources/list')],
      ['resources/read', () => rpc('resources/read', { uri: 'test://secret' })],
      ['prompts/list', () => rpc('prompts/list')],
      ['sampling/createMessage', () => rpc('sampling/createMessage', { messages: [] })],
      ['logging/setLevel', () => rpc('logging/setLevel', { level: 'debug' })],
    ];

    for (const [name, build] of requests) {
      it(`should answer ${name} with a 401`, async () => {
        const server = createServer({ authenticate: async () => null });
        const response = await server.handleRequest(build());

        expect(response.status).toBe(401);
        expect(response.headers.get('WWW-Authenticate')).toBe('Bearer');
        expect(await response.text()).toBe('Unauthorized');
        expect(toolHandler).not.toHaveBeenCalled();
        expect(resourceHandler).not.toHaveBeenCalled();
      });
    }

    it('should not read the request body', async () => {
      const server = createServer({ authenticate: async () => null });
      const request = callTool();
      await server.handleRequest(request);

      expect(request.bodyUsed).toBe(false);
    });

    it('should reject anything that is not a caller with an id', async () => {
      const results = [
        undefined,
        false,
        true,
        '',
        'admin',
        {},
        { id: '' },
        { id: 1 },
        new Response(),
      ];
      for (const result of results) {
        const server = createServer({ authenticate: async () => result as any });
        const response = await server.handleRequest(callTool());
        expect(response.status).toBe(401);
      }
      expect(toolHandler).not.toHaveBeenCalled();
    });
  });

  describe('failing checks', () => {
    it('should refuse the request, log the reason, and not reveal it', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const error = new Error('session store at 10.0.0.1 is down');
      const server = createServer({
        authenticate: async () => {
          throw error;
        },
      });
      const response = await server.handleRequest(callTool());

      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain('10.0.0.1');
      expect(log.mock.calls[0]).toContain(error);
      expect(toolHandler).not.toHaveBeenCalled();
    });
  });

  describe('known callers', () => {
    it('should pass the request, env, and ctx to authenticate', async () => {
      const authenticate = vi.fn().mockResolvedValue({ id: 'user-1' });
      const server = createServer({ authenticate });
      const request = callTool();
      const ctx = { waitUntil: () => {} };
      const response = await server.handleRequest(request, env, ctx);

      expect(response.status).toBe(200);
      expect(authenticate).toHaveBeenCalledWith(request, env, ctx);
      expect(toolHandler).toHaveBeenCalledTimes(1);
    });
  });

  describe('createBearerAuth', () => {
    it('should accept the right token', async () => {
      const server = createServer({ authenticate: bearer });

      for (const scheme of ['Bearer', 'bearer', 'BEARER']) {
        const request = callTool({ Authorization: `${scheme} ${TOKEN}` });
        expect((await server.handleRequest(request, env)).status).toBe(200);
      }

      const list = new Request(`${URL}/tools/list`, { headers: authorized });
      expect((await server.handleRequest(list, env)).status).toBe(200);
    });

    it('should reject missing, malformed, and wrong tokens', async () => {
      const server = createServer({ authenticate: bearer });
      const headers = [
        '',
        TOKEN,
        'Bearer',
        'Bearer ',
        `Basic ${TOKEN}`,
        `Bearer ${TOKEN}x`,
        `Bearer ${TOKEN.slice(0, -1)}`,
        `Bearer ${TOKEN.toUpperCase()}`,
        `Bearer ${TOKEN} extra`,
        'Bearer undefined',
      ];

      expect((await server.handleRequest(callTool(), env)).status).toBe(401);
      for (const Authorization of headers) {
        const response = await server.handleRequest(callTool({ Authorization }), env);
        expect(response.status).toBe(401);
      }
      expect(toolHandler).not.toHaveBeenCalled();
    });

    it('should ignore a token in the URL', async () => {
      const server = createServer({ authenticate: bearer });
      const request = new Request(`${URL}/tools/list?token=${TOKEN}&access_token=${TOKEN}`);

      expect((await server.handleRequest(request, env)).status).toBe(401);
    });

    it('should refuse everyone when the expected token is not set', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const server = createServer({ authenticate: bearer });

      for (const badEnv of [undefined, {}, { MCP_AUTH_TOKEN: '' }]) {
        for (const headers of [{}, { Authorization: 'Bearer undefined' }, authorized]) {
          const response = await server.handleRequest(callTool(headers), badEnv);
          expect(response.status).toBe(500);
        }
      }
      expect(toolHandler).not.toHaveBeenCalled();
    });
  });

  describe('browser origins', () => {
    it('should reject unlisted origins, even with the right token', async () => {
      for (const allowedOrigins of [undefined, [], [ORIGIN]]) {
        const server = createServer({ authenticate: bearer, allowedOrigins });
        for (const Origin of ['https://evil.example', `${ORIGIN}.evil.example`, 'null', URL]) {
          const response = await server.handleRequest(callTool({ ...authorized, Origin }), env);
          expect(response.status).toBe(403);
          expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
        }
      }
      expect(toolHandler).not.toHaveBeenCalled();
    });

    it('should answer a preflight from a listed origin without a token', async () => {
      const server = createServer({ authenticate: bearer, allowedOrigins: [ORIGIN] });
      const request = new Request(URL, { method: 'OPTIONS', headers: { Origin: ORIGIN } });
      const response = await server.handleRequest(request, env);

      expect(response.status).toBe(204);
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
      expect(response.headers.get('Access-Control-Allow-Headers')).toContain('Authorization');
      expect(response.headers.get('Vary')).toBe('Origin');
    });

    it('should still ask a listed origin for a token, in a response the browser can read', async () => {
      const server = createServer({ authenticate: bearer, allowedOrigins: [ORIGIN] });

      const refused = await server.handleRequest(callTool({ Origin: ORIGIN }), env);
      expect(refused.status).toBe(401);
      expect(refused.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);

      const accepted = await server.handleRequest(callTool({ ...authorized, Origin: ORIGIN }), env);
      expect(accepted.status).toBe(200);
      expect(accepted.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    });

    it('should send no CORS headers to callers that are not browsers', async () => {
      const server = createServer({ authenticate: bearer });
      const response = await server.handleRequest(callTool(authorized), env);

      expect(response.status).toBe(200);
      expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
    });
  });
});
