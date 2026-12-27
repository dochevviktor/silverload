import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { FfmpegStatus } from '../../api';
import { useUi } from '../../store/ui';
import { installFakeBackend, type FakeBackend } from '../../test/fakeBackend';
import { SettingsDialog } from './SettingsDialog';
import { ShortcutsDialog } from './ShortcutsDialog';

let backend: FakeBackend;
const toggle = (name: string) => screen.getByRole('switch', { name });

const ffmpeg = (status: Partial<FfmpegStatus>): FfmpegStatus => ({
  available: true,
  source: 'bundled',
  version: '6.1.1',
  codecs: ['h264', 'vp9', 'vp8'],
  ...status,
});

beforeEach(() => {
  backend = installFakeBackend();
  useUi.setState({ version: '6.0.0', codecs: ['h264', 'vp9', 'vp8'], ffmpeg: ffmpeg({}) });
});

describe('SettingsDialog', () => {
  it('shows the settings as they are', () => {
    useUi.setState({ settings: { saveTabsOnExit: true, gifToVideo: false } });
    render(<SettingsDialog />);
    expect(toggle('Remember tabs')).toBeChecked();
    expect(toggle('Play GIFs as video')).not.toBeChecked();
    expect(screen.getByText('Silverload 6.0.0')).toBeInTheDocument();
  });

  it('saves a setting the moment it is switched', async () => {
    render(<SettingsDialog />);
    await userEvent.click(toggle('Remember tabs'));
    expect(toggle('Remember tabs')).toBeChecked();
    expect(backend.settings).toEqual({ saveTabsOnExit: true, gifToVideo: false });

    await userEvent.click(toggle('Play GIFs as video'));
    expect(backend.settings).toEqual({ saveTabsOnExit: true, gifToVideo: true });
  });

  it('switches back when saving fails', async () => {
    backend.failing.add('save_settings');
    render(<SettingsDialog />);
    await userEvent.click(toggle('Remember tabs'));
    expect(toggle('Remember tabs')).not.toBeChecked();
  });

  it('closes', async () => {
    useUi.setState({ dialog: 'settings' });
    render(<SettingsDialog />);
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(useUi.getState().dialog).toBeNull();
  });

  describe('says where FFmpeg comes from', () => {
    const description = () => toggle('Play GIFs as video').getAttribute('aria-describedby') ?? '';
    const text = () => document.getElementById(description())?.textContent;

    it('while still looking', () => {
      useUi.setState({ ffmpeg: null });
      render(<SettingsDialog />);
      expect(text()).toContain('Looking for FFmpeg…');
      expect(toggle('Play GIFs as video')).toBeEnabled();
    });

    it('when it is bundled', () => {
      render(<SettingsDialog />);
      expect(text()).toContain('Uses FFmpeg 6.1.1, bundled with Silverload.');
    });

    it('when it is the one of the system', () => {
      useUi.setState({ ffmpeg: ffmpeg({ source: 'system', version: '8.1.4' }) });
      render(<SettingsDialog />);
      expect(text()).toContain('Uses FFmpeg 8.1.4, installed on this system.');
    });

    it('when it was chosen by hand and has no version', () => {
      useUi.setState({ ffmpeg: ffmpeg({ source: 'custom', version: null }) });
      render(<SettingsDialog />);
      expect(text()).toContain('Uses FFmpeg, set by SILVERLOAD_FFMPEG.');
    });

    it('when there is none, in which case the setting cannot be switched on', () => {
      useUi.setState({ ffmpeg: ffmpeg({ available: false, source: null, version: null, codecs: [] }) });
      render(<SettingsDialog />);
      expect(text()).toContain('FFmpeg was not found');
      expect(toggle('Play GIFs as video')).toBeDisabled();
    });

    it('when there is none but the setting is on, so that it can be switched off', () => {
      useUi.setState({
        ffmpeg: ffmpeg({ available: false, source: null, version: null, codecs: [] }),
        settings: { saveTabsOnExit: false, gifToVideo: true },
      });
      render(<SettingsDialog />);
      expect(toggle('Play GIFs as video')).toBeEnabled();
    });

    it('when it has no video format in common with the webview', () => {
      useUi.setState({ ffmpeg: ffmpeg({ source: 'system', codecs: ['h264'] }), codecs: ['vp9'] });
      render(<SettingsDialog />);
      expect(text()).toContain('has no video format this system can play');
    });
  });
});

describe('ShortcutsDialog', () => {
  it('lists the shortcuts in groups', () => {
    render(<ShortcutsDialog />);
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual([
      'Files and tabs',
      'Folder',
      'View',
      'Application',
    ]);
    expect(screen.getByText('Open images').nextElementSibling).toHaveTextContent('CtrlO');
  });

  it('names the keys of a Mac on a Mac', () => {
    useUi.setState({ platform: 'macos' });
    render(<ShortcutsDialog />);
    expect(screen.getByText('Open images').nextElementSibling).toHaveTextContent('⌘O');
  });
});
