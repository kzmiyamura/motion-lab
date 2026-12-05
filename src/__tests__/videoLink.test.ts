import { describe, expect, it } from 'vitest';
import { parseVideoParam, pinnedInOrder, pinnedSinceLabel, shareVideoLink, videoShareUrl, withoutVideoParam } from '../engine/videoLink';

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
