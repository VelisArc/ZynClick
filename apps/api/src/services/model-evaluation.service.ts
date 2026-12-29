export interface EvaluationRequest {
    rows: Array<{ label: number; probability: number; baseline?: number | null; segment?: string | null }>;
    bins: number;
    threshold: number;
}

export async function evaluateModel(request: EvaluationRequest): Promise<unknown> {
    const key = process.env.AI_INTERNAL_API_KEY?.trim();
    if (!key || key.length < 32) throw new Error('AI evaluation is not configured');
    const base = process.env.AI_ENGINE_URL || 'http://127.0.0.1:8100';
    const response = await fetch(`${base.replace(/\/$/, '')}/api/ai/evaluate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ZynClick-Internal-Key': key },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error(response.status === 422 ? 'Invalid evaluation dataset' : 'AI evaluation service unavailable');
    return response.json();
}
