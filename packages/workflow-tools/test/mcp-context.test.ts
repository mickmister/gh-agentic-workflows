import { createWorkflowMcpHandler } from '../src/mcp.ts';
import { qualifyMcpContext } from './mcp-context-driver.ts';

qualifyMcpContext(createWorkflowMcpHandler);
