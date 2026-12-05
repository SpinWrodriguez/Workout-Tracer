import { describe, expect, it, vi } from 'vitest';

/* Unconfigured relay, so the pasted-key path is the one the request goes through. */
vi.mock('../lib/supabaseSource', () => ({
  isSupabaseConfigured: () => false,
  getSupabase: async () => undefined,
}));

import { aiAnalyzeFood, toClaudeMessages } from './api.js';
import { MODEL } from '../lib/askModel';

/*
 * The food photo estimate on Claude (2026-12-05): the OpenAI account ran out
 * of credit. The analyze sheet still keeps its chat in OpenAI's shape, so the
 * conversion and the request are what these pin.
 */
describe('the food estimate on Claude', () => {
  it('turns the sheet\'s photo messages into Claude image blocks', () => {
    const out = toClaudeMessages([
      { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } }, { type: 'text', text: 'Analyze' }] },
      { role: 'assistant', content: '{"k":350}' },
      { role: 'user', content: 'It has noodles' },
    ]);
    expect(out[0]).toEqual({
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } },
        { type: 'text', text: 'Analyze' },
      ],
    });
    expect(out[1]).toEqual({ role: 'assistant', content: '{"k":350}' });
    expect(out[2]).toEqual({ role: 'user', content: 'It has noodles' });
  });

  it('asks Claude with the rules, the library, the photo and a fixed reply shape, and returns the reply', async () => {
    const store = new Map([['workout-model-key', 'sk-ant-test']]);
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: () => {}, removeItem: () => {} });
    let body: Record<string, unknown> = {};
    const reply = { reply: 'Wonton soup', name: 'Wonton soup', k: 420, p: 24, c: 48, f: 12, photo_index: 0, basis: 'cooked', confidence: 'estimated' };
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { body: string }) => {
      body = JSON.parse(init.body);
      return new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(reply) }], usage: {} }), { status: 200 });
    }));
    try {
      const result = await aiAnalyzeFood(
        [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } }, { type: 'text', text: 'Analyze' }] }],
        [{ n: 'Arepa', per: '60 g', k: 220, p: 4, c: 28, f: 9 }],
      );
      expect(result).toEqual(reply);
      expect(body.model).toBe(MODEL);
      const output = body.output_config as { effort: string; format: { type: string; schema: { required: string[] } } };
      expect(output.effort).toBe('low');
      expect(output.format.type).toBe('json_schema');
      expect(output.format.schema.required).toContain('confidence');
      expect(JSON.stringify(body.system)).toContain('Arepa — per 60 g: 220 kcal');
      const first = (body.messages as { content: { type: string }[] }[])[0]!;
      expect(first.content[0]!.type).toBe('image');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('fails loudly rather than inventing numbers when Claude cannot be reached', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    try {
      await expect(aiAnalyzeFood([{ role: 'user', content: 'toast' }], [])).rejects.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
