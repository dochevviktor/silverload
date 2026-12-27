import '@testing-library/jest-dom/vitest';
import { clearMocks } from '@tauri-apps/api/mocks';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { resetActionState } from '../store/actions';
import { useSession } from '../store/session';
import { useUi } from '../store/ui';

// jsdom has no layout, so it has none of the observers that report on it.
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// jsdom does not play media. Here every format "plays"; tests that care say otherwise.
HTMLMediaElement.prototype.play = () => Promise.resolve();
HTMLMediaElement.prototype.pause = () => undefined;
HTMLMediaElement.prototype.canPlayType = () => 'probably';

// Nor does it have object URLs.
let objectUrls = 0;
URL.createObjectURL = () => `blob:test/${++objectUrls}`;
URL.revokeObjectURL = () => undefined;

afterEach(() => {
  cleanup();
  clearMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  objectUrls = 0;
  useSession.setState(useSession.getInitialState(), true);
  useUi.setState(useUi.getInitialState(), true);
  resetActionState();
});
