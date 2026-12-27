import { describe, expect, it } from 'vitest';
import { createTab, moveItem, newId, useSession } from './session';

const session = () => useSession.getState();
const titles = () => session().tabs.map((tab) => tab.title);

/** Opens one tab per name and returns their ids. */
function open(...names: string[]): string[] {
  return names.map((name) => session().addTab({ title: name, path: `/pics/${name}` }).id);
}

describe('createTab', () => {
  it('starts empty without a file and idle with one', () => {
    expect(createTab()).toMatchObject({ title: 'New tab', path: null, status: 'empty' });
    expect(createTab({ path: '/a.png' }).status).toBe('idle');
  });

  it('gives every tab its own id', () => {
    expect(new Set([newId(), newId(), newId()]).size).toBe(3);
  });
});

describe('moveItem', () => {
  it('moves an element without touching the original', () => {
    const items = ['a', 'b', 'c', 'd'];
    expect(moveItem(items, 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(moveItem(items, 3, 0)).toEqual(['d', 'a', 'b', 'c']);
    expect(items).toEqual(['a', 'b', 'c', 'd']);
  });

  it('ignores positions that do not exist', () => {
    expect(moveItem(['a', 'b'], 0, 5)).toEqual(['a', 'b']);
    expect(moveItem(['a', 'b'], -1, 0)).toEqual(['a', 'b']);
  });
});

describe('adding tabs', () => {
  it('appends and activates by default', () => {
    const [a, b] = open('a.png', 'b.png');
    expect(titles()).toEqual(['a.png', 'b.png']);
    expect(session().activeId).toBe(b);
    expect(a).not.toBe(b);
  });

  it('can add in the background and at a position', () => {
    const [a] = open('a.png');
    session().addTab({ title: 'b.png' }, { activate: false });
    session().addTab({ title: 'first.png' }, { activate: false, index: 0 });
    expect(titles()).toEqual(['first.png', 'a.png', 'b.png']);
    expect(session().activeId).toBe(a);
  });
});

describe('closing tabs', () => {
  it('moves on to the right neighbour when the active tab closes', () => {
    const [, b, c] = open('a.png', 'b.png', 'c.png');
    session().activate(b as string);
    session().closeTab(b as string);
    expect(titles()).toEqual(['a.png', 'c.png']);
    expect(session().activeId).toBe(c);
  });

  it('falls back to the new last tab when the last one closes', () => {
    const [, b, c] = open('a.png', 'b.png', 'c.png');
    session().closeTab(c as string);
    expect(session().activeId).toBe(b);
  });

  it('keeps the active tab when another one closes', () => {
    const [a, , c] = open('a.png', 'b.png', 'c.png');
    session().closeTab(a as string);
    expect(session().activeId).toBe(c);
  });

  it('leaves no active tab when the only one closes', () => {
    const [a] = open('a.png');
    session().closeTab(a as string);
    expect(session().tabs).toEqual([]);
    expect(session().activeId).toBeNull();
  });

  it('ignores ids it does not know', () => {
    open('a.png');
    session().closeTab('nope');
    expect(titles()).toEqual(['a.png']);
  });

  it('closes all others', () => {
    const [, b] = open('a.png', 'b.png', 'c.png');
    session().closeOthers(b as string);
    expect(titles()).toEqual(['b.png']);
    expect(session().activeId).toBe(b);
  });

  it('closes the tabs to the right', () => {
    const [a, b] = open('a.png', 'b.png', 'c.png', 'd.png');
    session().closeToRight(b as string);
    expect(titles()).toEqual(['a.png', 'b.png']);
    // The active tab was among the closed ones.
    expect(session().activeId).toBe(b);

    session().activate(a as string);
    session().closeToRight(a as string);
    expect(session().activeId).toBe(a);
  });
});

describe('reopening closed tabs', () => {
  it('remembers closed files, most recent first', () => {
    const [a, b] = open('a.png', 'b.png');
    session().closeTab(a as string);
    session().closeTab(b as string);
    expect(session().takeClosed()).toBe('/pics/b.png');
    expect(session().takeClosed()).toBe('/pics/a.png');
    expect(session().takeClosed()).toBeUndefined();
  });

  it('does not remember tabs that never had a file', () => {
    const empty = session().addTab();
    session().closeTab(empty.id);
    expect(session().closed).toEqual([]);
  });

  it('remembers everything closed in one go', () => {
    const [a] = open('a.png', 'b.png', 'c.png');
    session().closeOthers(a as string);
    expect(session().closed).toEqual(['/pics/b.png', '/pics/c.png']);
  });

  it('forgets the oldest once there are too many', () => {
    for (let index = 0; index < 30; index++) session().closeTab(open(`${index}.png`)[0] as string);
    expect(session().closed).toHaveLength(25);
    expect(session().closed[0]).toBe('/pics/5.png');
  });
});

describe('switching tabs', () => {
  it('cycles in both directions and wraps around', () => {
    const [a, b, c] = open('a.png', 'b.png', 'c.png');
    session().cycle(1);
    expect(session().activeId).toBe(a);
    session().cycle(-1);
    expect(session().activeId).toBe(c);
    session().cycle(-1);
    expect(session().activeId).toBe(b);
  });

  it('does nothing without tabs', () => {
    session().cycle(1);
    expect(session().activeId).toBeNull();
  });

  it('only activates tabs that exist', () => {
    const [a] = open('a.png');
    session().activate('nope');
    expect(session().activeId).toBe(a);
  });
});

describe('reordering and patching', () => {
  it('moves tabs and keeps the active one', () => {
    const [a] = open('a.png', 'b.png', 'c.png');
    session().activate(a as string);
    session().moveTab(0, 2);
    expect(titles()).toEqual(['b.png', 'c.png', 'a.png']);
    expect(session().activeId).toBe(a);
  });

  it('patches one tab and leaves the others untouched', () => {
    const [a] = open('a.png', 'b.png');
    const untouched = session().tabs[1];
    session().patchTab(a as string, { title: 'renamed.png' });
    expect(titles()).toEqual(['renamed.png', 'b.png']);
    expect(session().tabs[1]).toBe(untouched);
  });

  it('does not notify anyone when the tab is gone', () => {
    open('a.png');
    const before = session().tabs;
    session().patchTab('closed-long-ago', { title: 'ghost' });
    expect(session().tabs).toBe(before);
  });
});
