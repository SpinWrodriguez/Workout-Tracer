import { describe, expect, it, vi } from 'vitest';

/* Unconfigured relay, so the pasted-key path is the one the request goes through. */
vi.mock('../lib/supabaseSource', () => ({
  isSupabaseConfigured: () => false,
  getSupabase: async () => undefined,
}));

import { aiAnalyzeFood, missingNamed, toClaudeMessages, withTotals } from './api.js';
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
    const reply = {
      reply: 'Wonton soup', name: 'Wonton noodle soup', named_by_user: [], photo_index: 0, basis: 'cooked', confidence: 'estimated',
      items: [{ food: 'Wontons', amount: '6 pieces', k: 270, p: 18, c: 24, f: 9, covers: '' }, { food: 'Noodles', amount: '200 g cooked', k: 150, p: 6, c: 24, f: 3, covers: '' }],
    };
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { body: string }) => {
      body = JSON.parse(init.body);
      return new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(reply) }], usage: {} }), { status: 200 });
    }));
    try {
      const result = await aiAnalyzeFood(
        [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } }, { type: 'text', text: 'Analyze' }] }],
        [{ n: 'Arepa', per: '60 g', k: 220, p: 4, c: 28, f: 9 }],
      );
      expect(result).toEqual({ ...reply, k: 420, p: 24, c: 48, f: 12 });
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

  it('adds the items up itself, so the total always matches the breakdown', () => {
    const out = withTotals({ items: [{ k: 270.4, p: 18, c: 24, f: 9 }, { k: 90, p: 6, c: 10, f: 3 }] });
    expect(out).toMatchObject({ k: 360, p: 24, c: 34, f: 12 });
  });

  it('finds a food the user named that no item covers', () => {
    const result = {
      named_by_user: ['wonton noodle soup', '2 chicken and prawn dumplings'],
      items: [{ food: 'Wontons in broth', covers: 'Wonton noodle soup' }, { food: 'Bok choy', covers: '' }],
    };
    expect(missingNamed(result)).toEqual(['2 chicken and prawn dumplings']);
  });

  it('counts a food as there when an item names it, even with covers left empty', () => {
    // As it came back in the eval: the dumplings were an item, covers "".
    const result = {
      named_by_user: ['noodles', '2 chicken and prawn dumplings', 'ate 75%'],
      items: [
        { food: 'Egg noodles (hidden under broth)', covers: 'noodles' },
        { food: 'Chicken and prawn dumplings (extra)', covers: '' },
      ],
    };
    expect(missingNamed(result)).toEqual([]);
  });

  it('asks once more when a named food is missing, and uses the fixed answer', async () => {
    /* 2026-12-05: "Wonton noodle soup with extra 2 chicken and prawn
       dumplings" came back without the dumplings. */
    const store = new Map([['workout-model-key', 'sk-ant-test']]);
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: () => {}, removeItem: () => {} });
    const named = ['wonton noodle soup', '2 chicken and prawn dumplings'];
    const first = { reply: 'a', name: 'Wonton noodle soup', named_by_user: named, photo_index: 0, basis: 'cooked', confidence: 'estimated',
      items: [{ food: 'Soup', amount: '1 bowl', k: 510, p: 27, c: 66, f: 11, covers: 'wonton noodle soup' }] };
    const second = { ...first, name: 'Wonton noodle soup + 2 prawn dumplings',
      items: [...first.items, { food: 'Chicken & prawn dumplings', amount: '2 pieces', k: 90, p: 6, c: 10, f: 3, covers: '2 chicken and prawn dumplings' }] };
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body));
      const answer = bodies.length === 1 ? first : second;
      return new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(answer) }], usage: {} }), { status: 200 });
    }));
    try {
      const result = await aiAnalyzeFood([{ role: 'user', content: 'Wonton noodle soup with extra 2 chicken and prawn dumplings' }], []);
      expect(bodies).toHaveLength(2);
      const nudge = (bodies[1]!.messages as { content: string }[]).at(-1)!.content;
      expect(nudge).toContain('"2 chicken and prawn dumplings"');
      expect(nudge).toContain('if it is already an item, keep it');
      expect(result).toMatchObject({ name: 'Wonton noodle soup + 2 prawn dumplings', k: 600, p: 33 });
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
