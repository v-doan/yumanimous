import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { GooglePlacesClient } from './google.js';
import { createPlacesServer } from './server.js';

/**
 * Entry point for Claude Desktop / Claude Code (stdio transport). Reads
 * GOOGLE_PLACES_API_KEY from the environment. Here the tools take an `area`, since
 * there's no session location; every call is billed to that key.
 *
 * stdout carries the MCP protocol, so every log line goes to stderr.
 */
const log = (message: string) => console.error(message);

const apiKey = process.env.GOOGLE_PLACES_API_KEY || undefined;
if (!apiKey) log('[mcp-places] GOOGLE_PLACES_API_KEY not set: every search will fail.');

const server = createPlacesServer({
  client: apiKey ? new GooglePlacesClient({ apiKey }) : null,
  log,
});
await server.connect(new StdioServerTransport());
log('[mcp-places] ready on stdio');
