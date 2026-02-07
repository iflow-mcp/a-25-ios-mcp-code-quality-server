#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { orchestrateTask, TaskType } from "./core/taskOrchestrator.js";
import { formatTestResultResponse } from "./core/formatTestResultResponse.js";
import { validateTestFixOptions, validateLintFixOptions, validateLintOptions, TestFixOptions, LintFixOptions, LintOptions } from "./core/taskOptions.js";
import { discoverAvailableTests, validateTestNames, formatTestList } from "./core/testDiscovery.js";
import type { TaskResult } from "./core/taskOrchestrator.js";
import { env } from "./config/environment.js";
import { logger } from "./utils/logger.js";
import { McpError, McpErrorCode, handleAsyncError } from "./utils/errorHandling.js";

async function startStdioServer(): Promise<void> {
  logger.info("MCP stdio server starting", {
    version: env.MCP_SERVER_VERSION
  });

  const server = new McpServer({
    name: env.MCP_SERVER_NAME,
    version: env.MCP_SERVER_VERSION
  });

  // Register MCP test tool
  server.registerTool(
    "test",
    {
      title: "Run iOS tests",
      description: "Run iOS tests and report failures with comprehensive error handling. Supports running specific tests and optional target parameter.",
      inputSchema: {
        xcodeproj: z.string().optional(),
        xcworkspace: z.string().optional(),
        scheme: z.string().optional(),
        destination: z.string().optional(),
        tests: z.array(z.string()).optional().describe("Optional array of specific test names to run (e.g., ['MyTestClass/testMethod', 'AnotherTest'])"),
        target: z.string().optional().describe("Optional target parameter for test execution context")
      }
    },
    async (input) => {
      return handleAsyncError(async () => {
        const options = input as TestFixOptions;
        const validation = validateTestFixOptions(options);

        if (!validation.valid) {
          throw new McpError(
            McpErrorCode.VALIDATION_ERROR,
            validation.error || "Validation failed",
            { options }
          );
        }

        // Validate test names if provided
        if (options.tests && options.tests.length > 0) {
          console.log(`[MCP] Validating ${options.tests.length} test names...`);
          const testValidation = await validateTestNames(options.tests, options);
          
          if (testValidation.invalid.length > 0) {
            let errorMessage = `Invalid test names: ${testValidation.invalid.join(", ")}`;
            
            for (const [invalidTest, suggestions] of Object.entries(testValidation.suggestions)) {
              if (suggestions.length > 0) {
                errorMessage += `\n\nDid you mean one of these for '${invalidTest}'?\n${suggestions.join("\n")}`;
              }
            }
            
            throw new McpError(
              McpErrorCode.VALIDATION_ERROR,
              errorMessage,
              { invalidTests: testValidation.invalid, suggestions: testValidation.suggestions }
            );
          }
          
          console.log(`[MCP] Validated ${testValidation.valid.length} test names successfully`);
        }

        logger.taskStart("test", options);
        const startTime = Date.now();

        const result = await orchestrateTask(TaskType.TestFix, options) as TaskResult<string>;

        const duration = Date.now() - startTime;
        logger.taskComplete("test", result.success, duration);

        return formatTestResultResponse(options, validation, result);
      }, "Test execution failed");
    }
  );

  // Register MCP lint tool
  server.registerTool(
    "lint",
    {
      title: "Run SwiftLint",
      description: "Run SwiftLint and report issues with comprehensive analysis",
      inputSchema: {
        xcodeproj: z.string().optional(),
        xcworkspace: z.string().optional(),
        path: z.string().describe("Path to analyze (required)")
      }
    },
    async (input) => {
      return handleAsyncError(async () => {
        const options = input as LintOptions;
        const validation = validateLintOptions(options);

        if (!validation.valid) {
          throw new McpError(
            McpErrorCode.VALIDATION_ERROR,
            validation.error || "Validation failed",
            { options }
          );
        }

        logger.taskStart("lint", options);
        const startTime = Date.now();

        const result = await orchestrateTask(TaskType.Lint, options);

        const duration = Date.now() - startTime;
        logger.taskComplete("lint", result.success, duration);

        return { content: [{ type: "text", text: JSON.stringify(result) }] };
      }, "Lint execution failed");
    }
  );

  // Register MCP list-tests tool
  server.registerTool(
    "list-tests",
    {
      title: "List available iOS tests",
      description: "Discover and list all available tests in the iOS project",
      inputSchema: {
        xcodeproj: z.string().optional(),
        xcworkspace: z.string().optional(), 
        scheme: z.string().optional(),
        destination: z.string().optional()
      }
    },
    async (input) => {
      return handleAsyncError(async () => {
        const options = input as TestFixOptions;
        
        if (!options.xcodeproj && !options.xcworkspace) {
          throw new McpError(
            McpErrorCode.VALIDATION_ERROR,
            "Either xcodeproj or xcworkspace must be provided",
            { options }
          );
        }
        
        logger.taskStart("list-tests", options);
        const startTime = Date.now();
        
        const discoveryResult = await discoverAvailableTests(options);
        
        const duration = Date.now() - startTime;
        logger.taskComplete("list-tests", discoveryResult.success, duration);
        
        if (!discoveryResult.success) {
          throw new McpError(
            McpErrorCode.INTERNAL_ERROR,
            `Test discovery failed: ${discoveryResult.error}`,
            { error: discoveryResult.error }
          );
        }
        
        const formattedList = formatTestList(discoveryResult.tests);
        
        return {
          content: [{
            type: "text",
            text: formattedList
          }]
        };
      }, "Test discovery failed");
    }
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
  logger.info("MCP stdio server connected");
}

startStdioServer().catch(error => {
  logger.error('Failed to start stdio server:', error);
  console.error('❌ Startup failed:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});