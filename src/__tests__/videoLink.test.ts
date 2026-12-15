import { describe, expect, it } from 'vitest';
import {
  isPersonalPinsStorageEvent, loadPersonalPins, parsePersonalPins, parseVideoParam, PERSONAL_PINS_KEY,
  personalPinnedInOrder, pinnedInOrder, pinnedSinceLabel, prunePersonalPins, savePersonalPins, shareVideoLink,
  togglePersonalPin, videoShareUrl, withoutVideoParam,
} from '../engine/videoLink';

describe('videoShareUrl / parseVideoParam', () => {
  it('?video=<id> を作り、読み戻せる', () => {
    const u = videoShareUrl('abc-123');
    expect(u).toBe('https://motion-lab-apa.pages.dev/?video=abc-123');
    expect(parseVideoParam(new URL(u).search)).toBe('abc-123');
  });
  it('無い・空は null', () => {
    expect(parseVideoParam('')).toBeNull();
    expect(parseVideoParam('?video=')).toBeNull();
    expect(parseVideoParam('?bpm=100')).toBeNull();
  });
});

describe('withoutVideoParam', () => {
  it('video だけ消して他は残す', () => {
    expect(withoutVideoParam('/', '?video=x', '')).toBe('/');
    expect(withoutVideoParam('/', '?bpm=100&video=x&vid=yt', '#a')).toBe('/?bpm=100&vid=yt#a');
  });
});

describe('pinnedInOrder', () => {
  it('付けた順（古い順）で、付いていないものは除く', () => {
    const vs = [
      { id: 'a', pinnedAt: '2026-12-05T03:00:00Z' },
      { id: 'b', pinnedAt: null },
      { id: 'c', pinnedAt: '2026-12-04T03:00:00Z' },
      { id: 'd' },
    ];
    expect(pinnedInOrder(vs).map(v => v.id)).toEqual(['c', 'a']);
  });
});

describe('pinnedSinceLabel', () => {
  it('M/D から。読めなければ空', () => {
    expect(pinnedSinceLabel('2026-12-05T12:00:00Z')).toBe('12/5 から');
    expect(pinnedSinceLabel(null)).toBe('');
    expect(pinnedSinceLabel('xx')).toBe('');
  });
});

describe('☆ 自分の練習（端末だけの pins）', () => {
  const at = (d: number) => `2026-12-0${d}T03:00:00Z`;

  it('parsePersonalPins: 壊れた値・形違い・日時が読めないものは捨てる', () => {
    expect(parsePersonalPins(null)).toEqual({});
    expect(parsePersonalPins('')).toEqual({});
    expect(parsePersonalPins('{not json')).toEqual({});
    expect(parsePersonalPins('[1,2]')).toEqual({});
    expect(parsePersonalPins('"x"')).toEqual({});
    expect(parsePersonalPins(JSON.stringify({ a: at(1), b: 5, c: 'xx', d: null }))).toEqual({ a: at(1) });
  });

  it('togglePersonalPin: 付ける→外す。元のオブジェクトは変えない', () => {
    const p0 = {};
    const p1 = togglePersonalPin(p0, 'a', at(1));
    expect(p1).toEqual({ a: at(1) });
    expect(p0).toEqual({});
    const p2 = togglePersonalPin(p1, 'b', at(2));
    expect(Object.keys(p2)).toEqual(['a', 'b']);
    const p3 = togglePersonalPin(p2, 'a', at(3));
    expect(p3).toEqual({ b: at(2) });
    expect(p2).toEqual({ a: at(1), b: at(2) });
  });

  it('personalPinnedInOrder: 付けた順。一覧に無い id は出さない。同時刻は一覧の順', () => {
    const vs = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
    const pins = { c: at(1), a: at(3), gone: at(2), b: at(3) };
    expect(personalPinnedInOrder(vs, pins).map(v => v.id)).toEqual(['c', 'a', 'b']);
    expect(personalPinnedInOrder(vs, {})).toEqual([]);
  });

  it('⭐（DB）と ☆（端末）は独立。両方付いた動画は両方の段に出る', () => {
    const vs = [{ id: 'a', pinnedAt: at(1) }, { id: 'b', pinnedAt: null }];
    const pins = { a: at(2), b: at(3) };
    expect(pinnedInOrder(vs).map(v => v.id)).toEqual(['a']);
    expect(personalPinnedInOrder(vs, pins).map(v => v.id)).toEqual(['a', 'b']);
  });

  it('prunePersonalPins: 削除済みの id を掃除。変わらなければ同じオブジェクト。一覧が空なら掃除しない', () => {
    const pins = { a: at(1), gone: at(2) };
    expect(prunePersonalPins(pins, [{ id: 'a' }, { id: 'b' }])).toEqual({ a: at(1) });
    const same = { a: at(1) };
    expect(prunePersonalPins(same, [{ id: 'a' }])).toBe(same);
    expect(prunePersonalPins(pins, [])).toBe(pins);
  });

  it('isPersonalPinsStorageEvent: 自分のキーと clear()（key=null）だけ', () => {
    expect(isPersonalPinsStorageEvent(PERSONAL_PINS_KEY)).toBe(true);
    expect(isPersonalPinsStorageEvent(null)).toBe(true);
    expect(isPersonalPinsStorageEvent('other')).toBe(false);
  });

  it('save / load: 往復できる。ストレージが投げても例外にしない', () => {
    const store: Record<string, string> = {};
    const mem = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } };
    expect(savePersonalPins({ a: at(1) }, mem)).toBe(true);
    expect(PERSONAL_PINS_KEY in store).toBe(true);
    expect(loadPersonalPins(mem)).toEqual({ a: at(1) });
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('quota'); } };
    expect(savePersonalPins({ a: at(1) }, broken)).toBe(false);
    expect(loadPersonalPins(broken)).toEqual({});
  });
});

describe('shareVideoLink', () => {
  it('share があれば共有', async () => {
    let got = '';
    expect(await shareVideoLink('u', 't', { share: async d => { got = d.url; } })).toBe('shared');
    expect(got).toBe('u');
  });
  it('share が使えなければコピー', async () => {
    let got = '';
    expect(await shareVideoLink('u', 't', { writeText: async t => { got = t; } })).toBe('copied');
    expect(got).toBe('u');
  });
  it('共有シートを閉じたらコピーせず cancelled', async () => {
    let copied = false;
    const abort = Object.assign(new Error('x'), { name: 'AbortError' });
    expect(await shareVideoLink('u', 't', { share: async () => { throw abort; }, writeText: async () => { copied = true; } })).toBe('cancelled');
    expect(copied).toBe(false);
  });
  it('share が他の理由で失敗したらコピーにフォールバック、どちらも駄目なら failed', async () => {
    expect(await shareVideoLink('u', 't', { share: async () => { throw new Error('denied'); }, writeText: async () => {} })).toBe('copied');
    expect(await shareVideoLink('u', 't', {})).toBe('failed');
  });
});
