import { Hono } from 'hono';
import { cors } from 'hono/cors';

const app = new Hono().basePath('/token-budget-allocator');

app.use('*', cors());

// ─── LLM Models Database ────────────────────────────────────

const MODELS = {
  'gpt-4-turbo': { name: 'GPT-4 Turbo', inputCost: 0.03, outputCost: 0.06, maxTokens: 128000, category: 'premium' },
  'gpt-4': { name: 'GPT-4', inputCost: 0.03, outputCost: 0.06, maxTokens: 8192, category: 'premium' },
  'claude-3-opus': { name: 'Claude 3 Opus', inputCost: 0.015, outputCost: 0.075, maxTokens: 200000, category: 'premium' },
  'claude-3-sonnet': { name: 'Claude 3 Sonnet', inputCost: 0.003, outputCost: 0.015, maxTokens: 200000, category: 'mid' },
  'claude-3-haiku': { name: 'Claude 3 Haiku', inputCost: 0.00025, outputCost: 0.00125, maxTokens: 200000, category: 'fast' },
  'gpt-3.5-turbo': { name: 'GPT-3.5 Turbo', inputCost: 0.0005, outputCost: 0.0015, maxTokens: 16384, category: 'fast' },
  'llama-2-70b': { name: 'Llama 2 70B', inputCost: 0.001, outputCost: 0.002, maxTokens: 4096, category: 'mid' },
};

// ─── Helper Functions ───────────────────────────────────────

function validateBudget(budget) {
  if (!budget || budget <= 0) throw new Error('Budget must be greater than 0');
  return budget;
}

function validateModels(modelIds) {
  if (!Array.isArray(modelIds) || modelIds.length === 0) {
    throw new Error('Must provide at least one model ID');
  }
  const available = modelIds.filter(id => MODELS[id]);
  if (available.length === 0) {
    throw new Error(`No valid models found. Available: ${Object.keys(MODELS).join(', ')}`);
  }
  return available;
}

function calculateBudgetAllocation(totalBudget, modelIds, outputTokens = 1000) {
  const models = modelIds.map(id => ({ id, ...MODELS[id] }));
  const inputTokens = totalBudget / (outputTokens / 1000); // Rough estimate

  // 비용별 할당 비율 계산 (저렴한 모델에 더 많이 할당)
  const costs = models.map(m => m.inputCost + (m.outputCost * 0.5));
  const minCost = Math.min(...costs);
  const inverseWeights = costs.map(c => (minCost / c) ** 2);
  const totalWeight = inverseWeights.reduce((a, b) => a + b, 0);

  return models.map((model, i) => {
    const weight = inverseWeights[i] / totalWeight;
    const allocatedBudget = totalBudget * weight;
    const estimatedInputTokens = Math.floor(
      allocatedBudget / (model.inputCost + (model.outputCost * 0.5))
    );
    const estimatedCost = (estimatedInputTokens * model.inputCost) / 1000 +
                          (outputTokens * model.outputCost) / 1000;

    return {
      modelId: model.id,
      modelName: model.name,
      allocatedBudget: parseFloat(allocatedBudget.toFixed(2)),
      estimatedInputTokens: Math.min(estimatedInputTokens, model.maxTokens),
      estimatedOutputTokens: outputTokens,
      estimatedTotalCost: parseFloat(estimatedCost.toFixed(4)),
      category: model.category,
    };
  });
}

function selectOptimalModels(useCase, budget, count = 3) {
  const categoryWeights = {
    code: { premium: 0.4, mid: 0.35, fast: 0.25 },
    reasoning: { premium: 0.5, mid: 0.3, fast: 0.2 },
    content: { premium: 0.2, mid: 0.5, fast: 0.3 },
    default: { premium: 0.33, mid: 0.33, fast: 0.34 },
  };

  const weights = categoryWeights[useCase] || categoryWeights.default;
  const modelList = Object.entries(MODELS).map(([id, data]) => ({
    id,
    ...data,
    score: weights[data.category] || 0.33,
  }));

  const sorted = modelList.sort((a, b) => b.score - a.score);
  const selected = sorted.slice(0, count);

  return {
    useCase,
    recommendedModels: selected.map(m => ({
      modelId: m.id,
      modelName: m.name,
      reason: `${m.category.toUpperCase()} tier - Cost: $${m.inputCost}/1K tokens`,
      score: parseFloat((m.score * 100).toFixed(1)),
    })),
    allocation: calculateBudgetAllocation(budget, selected.map(m => m.id)),
  };
}

function optimizeCosts(modelIds, expectedInputTokens, expectedOutputTokens) {
  const models = validateModels(modelIds).map(id => ({ id, ...MODELS[id] }));

  const costAnalysis = models.map(model => {
    const inputCost = (expectedInputTokens * model.inputCost) / 1000;
    const outputCost = (expectedOutputTokens * model.outputCost) / 1000;
    const totalCost = inputCost + outputCost;
    const costPerToken = totalCost / (expectedInputTokens + expectedOutputTokens);

    return {
      modelId: model.id,
      modelName: model.name,
      inputTokens: expectedInputTokens,
      outputTokens: expectedOutputTokens,
      inputCost: parseFloat(inputCost.toFixed(6)),
      outputCost: parseFloat(outputCost.toFixed(6)),
      totalCost: parseFloat(totalCost.toFixed(6)),
      costPerToken: parseFloat(costPerToken.toFixed(8)),
      costRank: 0,
    };
  }).sort((a, b) => a.totalCost - b.totalCost);

  costAnalysis.forEach((item, i) => { item.costRank = i + 1; });

  const cheapest = costAnalysis[0];
  const most = costAnalysis[costAnalysis.length - 1];
  const savings = most.totalCost - cheapest.totalCost;

  return {
    timestamp: new Date().toISOString(),
    analysis: costAnalysis,
    optimization: {
      cheapestModel: cheapest.modelId,
      potentialSavings: parseFloat(savings.toFixed(6)),
      savingsPercentage: parseFloat(((savings / most.totalCost) * 100).toFixed(1)),
      recommendation: `Use ${cheapest.modelName} instead of ${most.modelName} to save $${savings.toFixed(6)}`,
    },
  };
}

// ─── Info / Health ──────────────────────────────────────────

app.get('/', (c) => {
  return c.json({
    name: 'token-budget-allocator API',
    version: '1.0.0',
    display_name: 'Multi-LLM Token Budget Allocator',
    description: 'Automatically allocate token budgets across multiple LLMs to minimize costs while maintaining performance',
    tier: 'A',
    price_usd: 9.99,
    endpoints: {
      health: 'GET /token-budget-allocator/health',
      info: 'GET /token-budget-allocator',
      budgetCalculator: {
        get: 'GET /token-budget-allocator/api/v1/budget_calculator?budget=100&models=gpt-4,claude-3-opus',
        post: 'POST /token-budget-allocator/api/v1/budget_calculator',
      },
      modelSelector: {
        get: 'GET /token-budget-allocator/api/v1/model_selector?useCase=code&budget=50',
        post: 'POST /token-budget-allocator/api/v1/model_selector',
      },
      costOptimizer: {
        get: 'GET /token-budget-allocator/api/v1/cost_optimizer?models=gpt-4,claude-3-opus&inputTokens=1000&outputTokens=500',
        post: 'POST /token-budget-allocator/api/v1/cost_optimizer',
      },
      mcp: 'POST /token-budget-allocator/mcp (JSON-RPC 2.0)',
    },
    availableModels: Object.keys(MODELS),
    useCases: ['code', 'reasoning', 'content', 'default'],
  });
});

app.get('/health', (c) => {
  return c.json({
    status: 'ok',
    service: 'token-budget-allocator-worker',
    version: '1.0.0',
    timestamp: new Date().toISOString(),
  });
});

// ─── API v1 Routes ──────────────────────────────────────────

// Budget Calculator
app.get('/api/v1/budget_calculator', (c) => {
  try {
    const budget = parseFloat(c.req.query('budget'));
    const modelsParam = c.req.query('models');
    const outputTokens = parseInt(c.req.query('outputTokens')) || 1000;

    validateBudget(budget);
    if (!modelsParam) throw new Error('Missing "models" query parameter (comma-separated)');

    const modelIds = modelsParam.split(',').map(m => m.trim());
    const allocation = calculateBudgetAllocation(budget, modelIds, outputTokens);

    return c.json({
      request: { totalBudget: budget, models: modelIds, outputTokens },
      allocation,
      totalAllocated: parseFloat(allocation.reduce((sum, m) => sum + m.allocatedBudget, 0).toFixed(2)),
    });
  } catch (err) {
    return c.json({ error: err.message }, 400);
  }
});

app.post('/api/v1/budget_calculator', async (c) => {
  try {
    const body = await c.req.json();
    const { budget, models, outputTokens = 1000 } = body;

    validateBudget(budget);
    if (!models) throw new Error('Missing "models" field');

    const allocation = calculateBudgetAllocation(budget, models, outputTokens);

    return c.json({
      request: { totalBudget: budget, models, outputTokens },
      allocation,
      totalAllocated: parseFloat(allocation.reduce((sum, m) => sum + m.allocatedBudget, 0).toFixed(2)),
    });
  } catch (err) {
    return c.json({ error: err.message }, 400);
  }
});

// Model Selector
app.get('/api/v1/model_selector', (c) => {
  try {
    const useCase = c.req.query('useCase') || 'default';
    const budget = parseFloat(c.req.query('budget')) || 50;
    const count = parseInt(c.req.query('count')) || 3;

    validateBudget(budget);
    const result = selectOptimalModels(useCase, budget, count);

    return c.json(result);
  } catch (err) {
    return c.json({ error: err.message }, 400);
  }
});

app.post('/api/v1/model_selector', async (c) => {
  try {
    const body = await c.req.json();
    const { useCase = 'default', budget = 50, count = 3 } = body;

    validateBudget(budget);
    const result = selectOptimalModels(useCase, budget, count);

    return c.json(result);
  } catch (err) {
    return c.json({ error: err.message }, 400);
  }
});

// Cost Optimizer
app.get('/api/v1/cost_optimizer', (c) => {
  try {
    const modelsParam = c.req.query('models');
    const inputTokens = parseInt(c.req.query('inputTokens')) || 1000;
    const outputTokens = parseInt(c.req.query('outputTokens')) || 500;

    if (!modelsParam) throw new Error('Missing "models" query parameter (comma-separated)');

    const modelIds = modelsParam.split(',').map(m => m.trim());
    const result = optimizeCosts(modelIds, inputTokens, outputTokens);

    return c.json(result);
  } catch (err) {
    return c.json({ error: err.message }, 400);
  }
});

app.post('/api/v1/cost_optimizer', async (c) => {
  try {
    const body = await c.req.json();
    const { models, inputTokens = 1000, outputTokens = 500 } = body;

    if (!models) throw new Error('Missing "models" field');

    const result = optimizeCosts(models, inputTokens, outputTokens);

    return c.json(result);
  } catch (err) {
    return c.json({ error: err.message }, 400);
  }
});

// ─── MCP Endpoint (JSON-RPC 2.0) ───────────────────────────

const MCP_SERVER_INFO = {
  name: 'token-budget-allocator-api',
  version: '1.0.0',
};

const MCP_TOOLS = [
  {
    name: 'budget_calculator',
    description: 'Calculate optimal token budget allocation across multiple LLM models to minimize costs while maintaining performance',
    inputSchema: {
      type: 'object',
      properties: {
        totalBudget: { type: 'number', description: 'Total budget in USD' },
        models: { type: 'array', items: { type: 'string' }, description: 'List of model IDs to allocate budget to' },
        outputTokens: { type: 'number', description: 'Expected output tokens per request (default: 1000)' },
      },
      required: ['totalBudget', 'models'],
    },
  },
  {
    name: 'model_selector',
    description: 'Recommend optimal LLM models based on use case and budget constraints',
    inputSchema: {
      type: 'object',
      properties: {
        useCase: { type: 'string', enum: ['code', 'reasoning', 'content', 'default'], description: 'Use case type' },
        budget: { type: 'number', description: 'Budget in USD' },
        count: { type: 'number', description: 'Number of models to recommend (default: 3)' },
      },
      required: ['useCase', 'budget'],
    },
  },
  {
    name: 'cost_optimizer',
    description: 'Compare costs across multiple LLM models and provide optimization recommendations',
    inputSchema: {
      type: 'object',
      properties: {
        models: { type: 'array', items: { type: 'string' }, description: 'List of model IDs to compare' },
        inputTokens: { type: 'number', description: 'Expected input tokens (default: 1000)' },
        outputTokens: { type: 'number', description: 'Expected output tokens (default: 500)' },
      },
      required: ['models'],
    },
  },
];

async function handleMcpToolCall(toolName, args) {
  switch (toolName) {
    case 'budget_calculator': {
      const { totalBudget, models, outputTokens = 1000 } = args;
      const allocation = calculateBudgetAllocation(totalBudget, models, outputTokens);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              allocation,
              totalAllocated: parseFloat(allocation.reduce((sum, m) => sum + m.allocatedBudget, 0).toFixed(2)),
            }, null, 2),
          },
        ],
      };
    }

    case 'model_selector': {
      const { useCase, budget, count = 3 } = args;
      const result = selectOptimalModels(useCase, budget, count);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    }

    case 'cost_optimizer': {
      const { models, inputTokens = 1000, outputTokens = 500 } = args;
      const result = optimizeCosts(models, inputTokens, outputTokens);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    }

    default:
      throw new Error(`Unknown tool: ${toolName}`);
  }
}

app.post('/mcp', async (c) => {
  try {
    const body = await c.req.json();
    const { method, id, params } = body;

    switch (method) {
      case 'initialize':
        return c.json({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: { listChanged: false } },
            serverInfo: MCP_SERVER_INFO,
          },
        });

      case 'tools/list':
        return c.json({
          jsonrpc: '2.0',
          id,
          result: { tools: MCP_TOOLS },
        });

      case 'tools/call': {
        try {
          const result = await handleMcpToolCall(params.name, params.arguments || {});
          return c.json({ jsonrpc: '2.0', id, result });
        } catch (err) {
          return c.json({
            jsonrpc: '2.0',
            id,
            error: { code: -32603, message: err.message },
          });
        }
      }

      default:
        return c.json({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        });
    }
  } catch (err) {
    return c.json({
      jsonrpc: '2.0',
      error: { code: -32700, message: 'Parse error' },
    }, 400);
  }
});

export default app;
