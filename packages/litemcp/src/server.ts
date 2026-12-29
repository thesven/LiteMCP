import { z } from 'zod';
import { 
  MCPTool, 
  MCPToolHandler, 
  JsonRpcRequest, 
  JsonRpcResponse, 
  MCPServerInfo,
  MCPCapabilities,
  MCPInitializeResult,
  MCPResource,
  MCPResourceTemplate,
  MCPResourceHandler,
  MCPPrompt,
  MCPPromptHandler,
  MCPSamplingRequest,
  MCPSamplingHandler,
  MCPLogLevel,
  MCPLogEntry,
  MCPServerOptions
} from './types.js';

const JsonRpcRequestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string(),
  params: z.any().optional()
});

/**
 * Core Model Context Protocol (MCP) server implementation.
 * 
 * Provides a complete MCP server that can handle tools, resources, prompts, and sampling requests.
 * Designed for use in JavaScript runtimes, especially Cloudflare Workers and other edge environments.
 * 
 * @example
 * ```typescript
 * import { MCPServer, createBearerAuth, createTool } from 'litemcp';
 * 
 * const server = new MCPServer({
 *   name: "my-server",
 *   version: "1.0.0"
 * }, {
 *   tools: { listChanged: true },
 *   resources: { subscribe: true }
 * }, {
 *   authenticate: createBearerAuth(env => env.MCP_AUTH_TOKEN)
 * });
 * 
 * // Add tools, resources, prompts...
 * const weatherTool = createTool({...}, async (args) => {...});
 * server.addTool(weatherTool.tool, weatherTool.handler);
 * ```
 */
export class MCPServer {
  /** Registry of available tools */
  private tools: Map<string, MCPTool> = new Map();
  /** Handlers for tool execution */
  private toolHandlers: Map<string, MCPToolHandler> = new Map();
  /** Registry of available resources */
  private resources: Map<string, MCPResource> = new Map();
  /** Handlers for resource reading */
  private resourceHandlers: Map<string, MCPResourceHandler> = new Map();
  /** Registry of resource templates for dynamic resources */
  private resourceTemplates: Map<string, MCPResourceTemplate> = new Map();
  /** Registry of available prompts */
  private prompts: Map<string, MCPPrompt> = new Map();
  /** Handlers for prompt execution */
  private promptHandlers: Map<string, MCPPromptHandler> = new Map();
  /** Optional handler for LLM sampling requests */
  private samplingHandler: MCPSamplingHandler | null = null;
  /** Server identification information */
  private serverInfo: MCPServerInfo;
  /** Server capabilities advertisement */
  private capabilities: MCPCapabilities;
  /** Current logging level */
  private logLevel: MCPLogLevel = 'info';
  /** Caller check and allowed browser origins */
  private options: MCPServerOptions;

  /**
   * Creates a new MCP server instance.
   * 
   * @param serverInfo - Basic information about this server (name, version)
   * @param capabilities - Capabilities this server supports (tools, resources, prompts, etc.)
   * @param options - How to identify callers, and which browser origins may call this server
   * @throws If `options.authenticate` is not a function
   */
  constructor(
    serverInfo: MCPServerInfo,
    capabilities: MCPCapabilities = { tools: {} },
    options: MCPServerOptions
  ) {
    if (typeof options?.authenticate !== 'function') {
      throw new Error(
        'MCPServer needs an authenticate function, or anyone with the URL could use it'
      );
    }
    this.serverInfo = serverInfo;
    this.capabilities = capabilities;
    this.options = options;
  }

  /**
   * Registers a tool with this MCP server.
   * 
   * @template T - Type of the tool's input arguments
   * @template R - Type of the tool's return value
   * @param tool - The tool definition including name, description, and input schema
   * @param handler - Function to handle tool execution requests
   * 
   * @example
   * ```typescript
   * const weatherTool = {
   *   name: "get_weather",
   *   description: "Get current weather",
   *   inputSchema: {
   *     type: "object",
   *     properties: { location: { type: "string" } },
   *     required: ["location"]
   *   }
   * };
   * 
   * server.addTool(weatherTool, async (args) => {
   *   return await fetchWeather(args.location);
   * });
   * ```
   */
  addTool<T = any, R = any>(tool: MCPTool, handler: MCPToolHandler<T, R>): void {
    this.tools.set(tool.name, tool);
    this.toolHandlers.set(tool.name, handler);
  }

  /**
   * Registers a resource with this MCP server.
   * 
   * @param resource - The resource definition including URI, name, and metadata
   * @param handler - Function to handle resource read requests
   * 
   * @example
   * ```typescript
   * const configResource = {
   *   uri: "file:///config.json",
   *   name: "Configuration",
   *   mimeType: "application/json"
   * };
   * 
   * server.addResource(configResource, async (uri) => {
   *   const content = await readConfigFile();
   *   return { uri, text: JSON.stringify(content), mimeType: "application/json" };
   * });
   * ```
   */
  addResource(resource: MCPResource, handler: MCPResourceHandler): void {
    this.resources.set(resource.uri, resource);
    this.resourceHandlers.set(resource.uri, handler);
  }

  /**
   * Registers a resource template for dynamic resource generation.
   * 
   * @param template - The resource template with URI pattern and metadata
   * @param handler - Function to handle resource read requests for this template
   * 
   * @example
   * ```typescript
   * const logTemplate = {
   *   uriTemplate: "logs://{date}/{level}",
   *   name: "Log Files",
   *   mimeType: "text/plain"
   * };
   * 
   * server.addResourceTemplate(logTemplate, async (uri) => {
   *   const { date, level } = parseLogUri(uri);
   *   const content = await readLogFile(date, level);
   *   return { uri, text: content, mimeType: "text/plain" };
   * });
   * ```
   */
  addResourceTemplate(template: MCPResourceTemplate, handler: MCPResourceHandler): void {
    this.resourceTemplates.set(template.uriTemplate, template);
    this.resourceHandlers.set(template.uriTemplate, handler);
  }

  /**
   * Registers a prompt template with this MCP server.
   * 
   * @param prompt - The prompt definition including name, description, and arguments
   * @param handler - Function to handle prompt execution requests
   * 
   * @example
   * ```typescript
   * const codeReviewPrompt = {
   *   name: "code-review",
   *   description: "Review code for issues",
   *   arguments: [
   *     { name: "language", required: true },
   *     { name: "code", required: true }
   *   ]
   * };
   * 
   * server.addPrompt(codeReviewPrompt, async (args) => {
   *   return {
   *     messages: [{
   *       role: 'user',
   *       content: {
   *         type: 'text',
   *         text: `Review this ${args.language} code: ${args.code}`
   *       }
   *     }]
   *   };
   * });
   * ```
   */
  addPrompt(prompt: MCPPrompt, handler: MCPPromptHandler): void {
    this.prompts.set(prompt.name, prompt);
    this.promptHandlers.set(prompt.name, handler);
  }

  /**
   * Sets the handler for LLM sampling requests.
   * Allows this server to delegate complex reasoning tasks to AI models.
   * 
   * @param handler - Function to handle sampling/completion requests
   * 
   * @example
   * ```typescript
   * server.setSamplingHandler(async (request) => {
   *   const response = await openai.chat.completions.create({
   *     model: "gpt-4",
   *     messages: request.messages,
   *     temperature: request.temperature
   *   });
   *   
   *   return {
   *     role: 'assistant',
   *     content: { type: 'text', text: response.choices[0].message.content },
   *     model: response.model
   *   };
   * });
   * ```
   */
  setSamplingHandler(handler: MCPSamplingHandler): void {
    this.samplingHandler = handler;
  }

  /**
   * Sets the logging level for this server.
   * 
   * @param level - The minimum log level to process
   * 
   * @example
   * ```typescript
   * server.setLogLevel('debug'); // Show all logs including debug
   * server.setLogLevel('error'); // Only show error and above
   * ```
   */
  setLogLevel(level: MCPLogLevel): void {
    this.logLevel = level;
  }

  /**
   * Main entry point for handling HTTP requests to this MCP server.
   * Rejects unlisted browser origins and unidentified callers, then processes the
   * JSON-RPC request. Includes CORS support and error handling.
   * 
   * @param request - The incoming HTTP request
   * @param env - Runtime bindings and secrets, passed to `authenticate`
   * @param ctx - Runtime execution context, passed to `authenticate`
   * @returns Promise that resolves to an HTTP response
   * 
   * @example
   * ```typescript
   * // In a Cloudflare Worker or similar environment:
   * export default {
   *   async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
   *     return server.handleRequest(request, env, ctx);
   *   }
   * };
   * ```
   */
  async handleRequest(request: Request, env?: any, ctx?: any): Promise<Response> {
    // Browsers send Origin. Reject any origin that isn't on the list.
    const origin = request.headers.get('Origin');
    if (origin !== null && !this.options.allowedOrigins?.includes(origin)) {
      return new Response('Forbidden', { status: 403 });
    }

    // A CORS preflight never carries credentials, so answer it before the caller check
    if (request.method === 'OPTIONS') {
      return this.withCorsHeaders(new Response(null, { status: 204 }), origin);
    }

    // Identify the caller before reading the body or touching any handler
    const refusal = await this.refuseUnknownCaller(request, env, ctx);
    return this.withCorsHeaders(refusal ?? (await this.dispatch(request)), origin);
  }

  /** Returns the response that turns the caller away, or null when the caller is known. */
  private async refuseUnknownCaller(
    request: Request,
    env: any,
    ctx: any
  ): Promise<Response | null> {
    try {
      const caller = await this.options.authenticate(request, env, ctx);
      if (typeof caller?.id === 'string' && caller.id !== '') {
        return null;
      }
    } catch (error) {
      // Log the reason for the operator. The caller only learns that the check failed.
      // eslint-disable-next-line no-console
      console.error('MCP authentication check failed:', error);
      return new Response('Authentication check failed', { status: 500 });
    }

    return new Response('Unauthorized', {
      status: 401,
      headers: { 'WWW-Authenticate': 'Bearer' },
    });
  }

  private async dispatch(request: Request): Promise<Response> {
    // Handle GET requests for SSE and testing
    if (request.method === 'GET') {
      return this.handleGetRequest(request);
    }

    // Handle JSON-RPC POST requests
    if (request.method === 'POST') {
      return this.handleJsonRpcRequest(request);
    }

    return new Response('Method not allowed', { status: 405 });
  }

  private withCorsHeaders(response: Response, origin: string | null): Response {
    if (origin !== null) {
      response.headers.set('Access-Control-Allow-Origin', origin);
      response.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      response.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      response.headers.set('Vary', 'Origin');
    }
    return response;
  }

  private handleGetRequest(request: Request): Response {
    const url = new URL(request.url);
    
    // Handle tools/list endpoint for testing
    if (url.pathname === '/tools/list') {
      return new Response(JSON.stringify({
        tools: Array.from(this.tools.values())
      }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
        },
      });
    }
    
    // Handle SSE requests
    if (url.searchParams.has('sessionId')) {
      return this.createSSEResponse();
    }
    
    return new Response('Not found', { status: 404 });
  }

  private createSSEResponse(): Response {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"type":"connected"}\n\n'));
      },
      cancel() {
        // Clean up when stream is cancelled
      }
    });

    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      },
    });
  }

  private async handleJsonRpcRequest(request: Request): Promise<Response> {
    try {
      const body = await request.text();
      if (!body.trim()) {
        throw new Error('Empty request body');
      }

      const jsonRpcRequest = JsonRpcRequestSchema.parse(JSON.parse(body));
      const result = await this.processJsonRpcMethod(jsonRpcRequest);

      if (result === null) {
        return new Response(null, { status: 204 });
      }

      const response: JsonRpcResponse = {
        jsonrpc: '2.0',
        id: jsonRpcRequest.id ?? null,
        result
      };

      return new Response(JSON.stringify(response), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
        },
      });

    } catch (error) {
      return this.createErrorResponse(error, null);
    }
  }

  private async processJsonRpcMethod(request: JsonRpcRequest): Promise<any> {
    switch (request.method) {
      case 'initialize':
        return this.handleInitialize(request.params);
      
      case 'notifications/initialized':
        return null; // No response needed for notifications
      
      case 'tools/list':
        return {
          tools: Array.from(this.tools.values())
        };
      
      case 'tools/call':
        return this.handleToolCall(request.params);
      
      case 'resources/list':
        return this.handleResourcesList();
      
      case 'resources/templates/list':
        return this.handleResourceTemplatesList();
      
      case 'resources/read':
        return this.handleResourceRead(request.params);
      
      case 'prompts/list':
        return this.handlePromptsList();
      
      case 'prompts/get':
        return this.handlePromptGet(request.params);
      
      case 'sampling/createMessage':
        return this.handleSampling(request.params);
      
      case 'logging/setLevel':
        return this.handleSetLogLevel(request.params);
      
      default:
        throw new Error(`Unknown method: ${request.method}`);
    }
  }

  private handleInitialize(params?: any): MCPInitializeResult {
    return {
      protocolVersion: '2024-11-05',
      capabilities: this.capabilities,
      serverInfo: this.serverInfo
    };
  }

  private async handleToolCall(params: any): Promise<any> {
    const { name, arguments: args } = params;
    
    const handler = this.toolHandlers.get(name);
    if (!handler) {
      throw new Error(`Unknown tool: ${name}`);
    }
    
    return await handler(args || {});
  }

  private handleResourcesList(): any {
    return {
      resources: Array.from(this.resources.values())
    };
  }

  private handleResourceTemplatesList(): any {
    return {
      resourceTemplates: Array.from(this.resourceTemplates.values())
    };
  }

  private async handleResourceRead(params: any): Promise<any> {
    const { uri } = params;
    
    if (!uri) {
      throw new Error('URI is required for resource read');
    }

    // Try direct resource first
    let handler = this.resourceHandlers.get(uri);
    
    // If not found, try to match against templates
    if (!handler) {
      for (const [template, templateHandler] of this.resourceHandlers.entries()) {
        if (this.matchesTemplate(uri, template)) {
          handler = templateHandler;
          break;
        }
      }
    }
    
    if (!handler) {
      throw new Error(`Resource not found: ${uri}`);
    }
    
    const content = await handler(uri);
    return { contents: [content] };
  }

  private handlePromptsList(): any {
    return {
      prompts: Array.from(this.prompts.values())
    };
  }

  private async handlePromptGet(params: any): Promise<any> {
    const { name, arguments: args } = params;
    
    const prompt = this.prompts.get(name);
    if (!prompt) {
      throw new Error(`Unknown prompt: ${name}`);
    }
    
    const handler = this.promptHandlers.get(name);
    if (!handler) {
      throw new Error(`No handler for prompt: ${name}`);
    }
    
    // Validate required arguments
    if (prompt.arguments) {
      for (const arg of prompt.arguments) {
        if (arg.required && !args?.[arg.name]) {
          throw new Error(`Required argument missing: ${arg.name}`);
        }
      }
    }
    
    return await handler(args || {});
  }

  private async handleSampling(params: MCPSamplingRequest): Promise<any> {
    if (!this.samplingHandler) {
      throw new Error('Sampling handler not configured');
    }
    
    // Validate required fields
    if (!params.messages || !Array.isArray(params.messages) || params.messages.length === 0) {
      throw new Error('Messages array is required and cannot be empty');
    }

    // Call the registered sampling handler
    const response = await this.samplingHandler(params);
    return response;
  }

  private handleSetLogLevel(params: any): any {
    const { level } = params;
    
    if (!level) {
      throw new Error('Log level is required');
    }
    
    this.setLogLevel(level);
    return {};
  }

  private matchesTemplate(uri: string, template: string): boolean {
    // Simple template matching - convert {variable} to regex
    const regexPattern = template.replace(/\{[^}]+\}/g, '([^/]+)');
    const regex = new RegExp(`^${regexPattern}$`);
    return regex.test(uri);
  }

  private createErrorResponse(error: any, id: any): Response {
    const errorResponse: JsonRpcResponse = {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32603,
        message: error instanceof Error ? error.message : 'Internal error'
      }
    };

    return new Response(JSON.stringify(errorResponse), {
      status: 500,
      headers: {
        'Content-Type': 'application/json',
      },
    });
  }
}