import { CircleAlert, Copy, History, LoaderCircle, PanelRightClose, X, XCircle } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { capturePointer } from '../../lib/pointer';
import { clampDrag, dropIndex, shiftFor, type Slot } from '../../lib/reorder';
import * as actions from '../../store/actions';
import { useSession, type Tab } from '../../store/session';
import { Menu, type MenuEntry } from '../ui/Menu';
import styles from './TabStrip.module.css';

/** Pointer travel before a press on a tab counts as a drag. */
const DRAG_THRESHOLD = 4;
/** Space between two tabs, as set in the stylesheet. */
const TAB_GAP = 2;

interface Drag {
  id: string;
  from: number;
  startX: number;
  /** Where every tab was when the drag began. */
  slots: Slot[];
  dx: number;
  moving: boolean;
}

interface ContextMenu {
  tabId: string;
  x: number;
  y: number;
}

/** The row of tabs. Tabs can be dragged into a new order. */
export function TabStrip() {
  const tabs = useSession((state) => state.tabs);
  const activeId = useSession((state) => state.activeId);
  const hasClosedTabs = useSession((state) => state.closed.length > 0);

  const stripRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [menu, setMenu] = useState<ContextMenu | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  // Keep the active tab in view when there are more tabs than fit.
  useEffect(() => {
    const active = stripRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    active?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeId, tabs.length]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>, tab: Tab, index: number) => {
    if (event.button !== 0 || (event.target as Element).closest('[data-close]')) return;
    useSession.getState().activate(tab.id);

    const elements = Array.from(stripRef.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []);
    const slots = elements.map((element) => {
      const { left, width } = element.getBoundingClientRect();
      return { left, width };
    });
    capturePointer(event.currentTarget, event.pointerId);
    setDrag({ id: tab.id, from: index, startX: event.clientX, slots, dx: 0, moving: false });
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!drag) return;
    const travelled = event.clientX - drag.startX;
    const moving = drag.moving || Math.abs(travelled) > DRAG_THRESHOLD;
    if (moving) setDrag({ ...drag, moving, dx: clampDrag(drag.slots, drag.from, travelled) });
  };

  const endDrag = (commit: boolean) => {
    if (!drag) return;
    const to = dropIndex(drag.slots, drag.from, drag.dx);
    if (commit && drag.moving && to !== drag.from) useSession.getState().moveTab(drag.from, to);
    setDrag(null);
  };

  const dragStyle = (index: number): CSSProperties | undefined => {
    if (!drag?.moving) return undefined;
    if (index === drag.from) return { transform: `translateX(${drag.dx}px)`, zIndex: 2, transition: 'none' };
    const distance = (drag.slots[drag.from]?.width ?? 0) + TAB_GAP;
    const shift = shiftFor(index, drag.from, dropIndex(drag.slots, drag.from, drag.dx), distance);
    return { transform: `translateX(${shift}px)` };
  };

  const menuEntries = (tabId: string): MenuEntry[] => {
    const session = useSession.getState();
    const index = tabs.findIndex((tab) => tab.id === tabId);
    return [
      { label: 'Duplicate', icon: <Copy />, onSelect: () => actions.duplicateTab(tabId) },
      { label: 'Reopen closed tab', icon: <History />, disabled: !hasClosedTabs, onSelect: actions.reopenClosedTab },
      'separator',
      { label: 'Close', icon: <X />, onSelect: () => session.closeTab(tabId) },
      {
        label: 'Close other tabs',
        icon: <XCircle />,
        disabled: tabs.length < 2,
        onSelect: () => session.closeOthers(tabId),
      },
      {
        label: 'Close tabs to the right',
        icon: <PanelRightClose />,
        disabled: index === tabs.length - 1,
        onSelect: () => session.closeToRight(tabId),
      },
    ];
  };

  return (
    <div
      ref={stripRef}
      className={styles.strip}
      role="tablist"
      aria-label="Open images"
      data-dragging={drag?.moving || undefined}
      onWheel={(event) => {
        // A mouse wheel only scrolls up and down; here that means along the strip.
        if (event.deltaX === 0) event.currentTarget.scrollLeft += event.deltaY;
      }}>
      {tabs.map((tab, index) => {
        const active = tab.id === activeId;
        const busy = tab.status === 'loading' || tab.conversion !== undefined;
        return (
          <div
            key={tab.id}
            className={styles.tab}
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            title={tab.path ?? tab.title}
            style={dragStyle(index)}
            onPointerDown={(event) => onPointerDown(event, tab, index)}
            onPointerMove={onPointerMove}
            onPointerUp={() => endDrag(true)}
            onPointerCancel={() => endDrag(false)}
            onMouseDown={(event) => {
              // Stops the middle button from starting auto-scroll.
              if (event.button === 1) event.preventDefault();
            }}
            onAuxClick={(event) => {
              if (event.button === 1) useSession.getState().closeTab(tab.id);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') useSession.getState().activate(tab.id);
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              setMenu({ tabId: tab.id, x: event.clientX, y: event.clientY });
            }}>
            {busy && <LoaderCircle className={styles.spinner} aria-label="Loading" />}
            {tab.status === 'error' && <CircleAlert className={styles.error} aria-label="Could not be opened" />}
            <span className={styles.title}>{tab.title}</span>
            <button
              type="button"
              className={styles.close}
              data-close
              aria-label={`Close ${tab.title}`}
              tabIndex={active ? 0 : -1}
              onClick={() => useSession.getState().closeTab(tab.id)}>
              <X />
            </button>
          </div>
        );
      })}
      {menu && (
        <Menu label="Tab" entries={menuEntries(menu.tabId)} position={{ x: menu.x, y: menu.y }} onClose={closeMenu} />
      )}
    </div>
  );
}
